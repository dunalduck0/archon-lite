#!/usr/bin/env python3
"""Copilot Stop / SubagentStop hook validator for design and planning handoffs."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

TARGET_AGENTS = frozenset({"talk-feature", "plan-feature"})
DESIGN_MARKER = "<!-- talk-feature:design-written -->"
NO_WRITE_MARKER = "<!-- talk-feature:no-write -->"
LIFECYCLE = "docs/review-pr-lifecycle.md"
REQUIRED_LIFECYCLE_HEADINGS = (
    "Create the draft before PR review",
    "Independent local review",
    "Count rounds per PR head",
    "Ready and native review",
    "Merge and outcome",
)
_APPROVAL_REVISION_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
ARTIFACT_KEY_MAP = {
    "agents": "AGENTS.md",
    "design": "docs/design-docs/design.md",
    "plan": "docs/exec-plans/active/plan.md",
}
TIMELESS_SPECS = (
    "AGENTS.md",
    "docs/design-docs/design.md",
)
WRITE_TOOLS = frozenset(
    {
        "create",
        "edit",
        "write",
        "write_file",
        "apply_patch",
        "str_replace_editor",
        "create_file",
        "edit_file",
        "delete_file",
    }
)
EVAL_DEADLINE_SECONDS = 10
PLAN_NO_WRITE_MARKER = "<!-- plan-feature:no-write -->"
_FENCE_OPEN_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})([^\r\n]*)$")
_FENCE_CLOSE_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})[ \t]*$")
_STATUS_HEADER_RE = re.compile(
    r"(?:^[ \t]*(?:(?:[-*+]|>)[ \t]+)?|[ \t]{2,}|[|][ \t]*)[*_]*(?:Enforcement\s+)?Status[*_]*\s*:",
    re.I | re.M,
)
_MILESTONE_ID_RE = re.compile(r"(?<![A-Za-z0-9_-])[MT]-\d{2}(?![A-Za-z0-9_-])")
_HANDOFF_JSON_RE = re.compile(
    r"(?:^|\r?\n)```planning-handoff-json[ \t]*\r?\n(.*?)\r?\n```[ \t]*(?=\r?\n|\Z)", re.DOTALL
)
_CONTRACT_RE = re.compile(r"^C-\d{2}$")
_LEGACY_INVARIANT_RE = re.compile(r"^A-\d{2}$")
_INVARIANT_RE = re.compile(r"^INV-\d+$")
_TABLE_RULE_RE = re.compile(r"^(?:\|[ \t]*)?:?-+:?(?:[ \t]*\|[ \t]*:?-+:?)+(?:[ \t]*\|)?$")
_LEGACY_HEADERS = ("contract id", "component", "owning file", "callers")
REQUIRED_LIFECYCLE_CONTROLS = (
    ("Create the draft before PR review", ("gh pr create --draft",)),
    ("Independent local review", ("review-code-quality", "review-code-security", "COMMENT")),
    ("Count rounds per PR head", ("Every new commit pushed",)),
    ("Ready and native review", ("copilot-pull-request-reviewer",)),
    ("Merge and outcome", ("gh pr merge --squash",)),
)
_SCHEMA_HINT = (
    "Expected trailing fenced block:\n```planning-handoff-json\n"
    '{"agent": "plan-feature", "status": "designed_not_enforced", '
    '"artifacts": {"agents": "<abs>", "design": "<abs>", '
    '"plan": "<abs>", "feature_plans": []}, '
    '"design_approval": {"revision": "sha256:<digest>", "source": "user-approved"}, '
    '"contracts": ["C-01"], "invariants": ["A-01"], "milestones": ["M-01", "T-01"]}\n```\n'
    "For a design without C-XX/A-XX IDs, list exact plain-text names from its Component table in "
    '"contracts" and its INV-N IDs in "invariants".'
)


def _clean(raw: str) -> str:
    s = raw.strip()
    return (
        ("\\\\" + s[8:])
        if s.startswith("\\\\?\\UNC\\")
        else (s[4:] if s.startswith("\\\\?\\") else s)
    )


def _norm(path: Path) -> str:
    return os.path.normcase(str(path.resolve()))


def _is_abs(raw: str) -> bool:
    s = _clean(raw).replace("\\", "/")
    return bool(s) and (
        bool(re.match(r"^[A-Za-z]:/", s) or s.startswith("//"))
        if os.name == "nt"
        else s.startswith("/")
    )


def _stop_decision(ev: dict[str, Any]) -> str | None:
    d = ev.get("data")
    if (
        ev.get("type") != "hook.end"
        or not isinstance(d, dict)
        or str(d.get("hookType") or d.get("hook_type") or "").lower()
        not in {"stop", "agentstop", "subagentstop"}
    ):
        return None
    out = d.get("output")
    if isinstance(out, str):
        try:
            out = json.loads(out)
        except json.JSONDecodeError:
            out = None
    return out["decision"] if isinstance(out, dict) and isinstance(out.get("decision"), str) else ""


def _load_turn_events(path_val: Any, *, author_id: str) -> list[dict[str, Any]]:
    if not isinstance(path_val, str) or not (p := Path(_clean(path_val))).is_file():
        return []
    events: list[dict[str, Any]] = []
    for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            if isinstance(obj := json.loads(line), dict):
                # A delegated author and each reviewer have their own user.message.
                data = obj.get("data")
                if not isinstance(data, dict):
                    continue
                event_id = obj.get("agentId") or data.get("agentId") or ""
                if event_id != author_id or (not event_id and data.get("parentToolCallId")):
                    continue
                events.append(obj)
        except json.JSONDecodeError:
            pass
    for i in range(len(events) - 1, -1, -1):
        if events[i].get("type") != "user.message":
            continue
        prior = None
        for prev in reversed(events[:i]):
            if (
                prev.get("type") in {"user.message", "assistant.message"}
                or (prior := _stop_decision(prev)) is not None
            ):
                break
        if prior != "block":
            return events[i:]
    return events


def _extract_final_message(turn: list[dict[str, Any]]) -> str:
    attempt = next(
        (turn[i:] for i in range(len(turn) - 1, -1, -1) if turn[i].get("type") == "user.message"),
        turn,
    )
    last_tool, entries = -1, []
    for i, ev in enumerate(attempt):
        if ev.get("type") in {"tool.execution_start", "tool.execution_complete"}:
            last_tool = i
        elif ev.get("type") == "assistant.message" and isinstance(d := ev.get("data"), dict):
            c = d.get("content")
            text = (
                c
                if isinstance(c, str)
                else "\n".join(
                    x if isinstance(x, str) else x["text"]
                    for x in (c if isinstance(c, list) else [])
                    if isinstance(x, str)
                    or (isinstance(x, dict) and isinstance(x.get("text"), str))
                )
            )
            phase = (
                d["phase"].strip().lower()
                if isinstance(d.get("phase"), str) and d["phase"].strip()
                else None
            )
            entries.append((i, text, phase, bool(d.get("toolRequests"))))
    if not entries:
        return ""
    finals = [e for e in entries if e[2] == "final_answer"]
    i, text, phase, has_tools = finals[-1] if finals else entries[-1]
    return (
        ""
        if i < last_tool or (not finals and (has_tools or (phase and phase != "final_answer")))
        else text.strip()
    )


def _strip_code_fences(text: str) -> str:
    """Strip properly closed CommonMark backtick or tilde fenced code blocks."""
    lines = text.splitlines(keepends=True)
    out: list[str] = []
    i, n = 0, len(lines)
    while i < n:
        if m := _FENCE_OPEN_RE.match(lines[i].rstrip("\r\n")):
            fence, info = m.group(1), m.group(2)
            if not (fence[0] == "`" and "`" in info):
                close_idx = next(
                    (
                        j
                        for j in range(i + 1, n)
                        if (cm := _FENCE_CLOSE_RE.match(lines[j].rstrip("\r\n")))
                        and cm.group(1)[0] == fence[0]
                        and len(cm.group(1)) >= len(fence)
                    ),
                    None,
                )
                if close_idx is not None:
                    i = close_idx + 1
                    continue
        out.append(lines[i])
        i += 1
    return "".join(out)


def _plain(cell: str) -> str:
    parts = re.sub(r"\[([^\[\]\n]*)\]\([^()\n]*\)", r"\1", cell).split("`")
    # Odd segments are inline code; keep their characters literal.
    cell = " ".join("".join(p if i % 2 else p.replace("*", "") for i, p in enumerate(parts)).split())
    return cell if len(parts) > 1 else re.sub(r"^(__?)(.+)\1$", r"\2", cell)


def _tables(text: str) -> list[tuple[list[str], list[list[str]]]]:
    def cells(line: str) -> list[str]:
        s = line.strip()
        return [c.strip() for c in s[s.startswith("|"): len(s) - s.endswith("|")].split("|")]

    lines, tables, i = _strip_code_fences(text).splitlines(), [], 0
    while i < len(lines) - 1:
        if (
            "|" in lines[i]
            and not _TABLE_RULE_RE.match(lines[i].strip())
            and _TABLE_RULE_RE.match(lines[i + 1].strip())
        ):
            rows, j = [], i + 2
            while j < len(lines) and "|" in lines[j] and not _TABLE_RULE_RE.match(lines[j].strip()):
                rows.append(cells(lines[j]))
                j += 1
            tables.append(([_plain(c).lower() for c in cells(lines[i])], rows))
            i = j
        else:
            i += 1
    return tables


def _declared(prose: str, id_pattern: str) -> set[str]:
    """IDs that open a line, list item, heading or table row, not passing mentions."""
    return set(re.findall(
        rf"^[ \t]*(?:[-*+][ \t]+|\d+\.[ \t]+|#{{1,6}}[ \t]+(?:[Ii]nvariant[ \t]+)?|\|[ \t]*)?[*_`]*({id_pattern})(?![\w-])",
        "\n".join(_plain(line) for line in prose.splitlines()), re.M,
    ))


def _design_refs(text: str) -> tuple[str | None, set[str], set[str]]:
    """Return the design format with its contract references and declared invariant IDs."""
    text = re.sub(r"<!--.*?(?:-->|\Z)", lambda m: "\n" * m[0].count("\n"), text, flags=re.S)
    prose, tables = _strip_code_fences(text), _tables(text)
    for header, rows in tables:
        if all(any(h in c for c in header) for h in _LEGACY_HEADERS):
            col = next(i for i, c in enumerate(header) if "contract id" in c)
            contracts = {
                _plain(r[col]) for r in rows
                if col < len(r) and re.fullmatch(r"C-\d{2}", _plain(r[col]))
            }
            return "legacy", contracts, _declared(prose, r"A-\d{2}")
    for header, rows in tables:
        if len(header) >= 2 and header[0] == "component":
            names = {_plain(r[0]).casefold() for r in rows if r and _plain(r[0])}
            return "behavioral", names, _declared(prose, r"INV-\d+")
    return None, set(), set()


def _design_issue(text: str) -> str | None:
    fmt, contracts, invariants = _design_refs(text)
    if fmt is None:
        return (
            "docs/design-docs/design.md is missing component contracts: add the unified "
            "Components and contracts table (Contract ID, Component, Owning file, Callers) or a "
            "Component responsibilities table with INV-N system invariants."
        )
    if fmt == "behavioral" and not (contracts and invariants):
        return (
            "docs/design-docs/design.md needs at least one Component table row and one "
            "INV-N system invariant."
        )
    return None


def _lifecycle_issue(text: str) -> str | None:
    if not text.strip():
        return f"Missing or empty required {LIFECYCLE}; ask talk-feature to create it."
    headings = {
        " ".join(match.group(1).split()).casefold()
        for match in re.finditer(r"^#{1,6}\s+(.+?)\s*$", text, re.M)
    }
    missing = [
        heading
        for heading in REQUIRED_LIFECYCLE_HEADINGS
        if heading.casefold() not in headings
    ]
    if missing:
        return f"{LIFECYCLE} is missing required lifecycle sections: {', '.join(missing)}."
    missing_controls = []
    for section, markers in REQUIRED_LIFECYCLE_CONTROLS:
        match = re.search(
            rf"^(#{{1,6}})\s+{re.escape(section)}\s*$([\s\S]*?)(?=^\1\s+|\Z)",
            text,
            re.I | re.M,
        )
        body = match.group(2) if match else ""
        missing_controls.extend(
            f"{section}: {marker}" for marker in markers if marker.casefold() not in body.casefold()
        )
    if missing_controls:
        return (
            f"{LIFECYCLE} is missing required lifecycle controls: "
            f"{', '.join(missing_controls)}."
        )
    return None


def validate_planning_artifacts(root: Path) -> list[str]:
    issues, contents = [], {}
    for rel in ARTIFACT_KEY_MAP.values():
        p = root / rel
        if not p.is_file():
            issues.append(f"Missing required planning artifact: {rel}")
            continue
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            issues.append(f"Cannot read planning artifact {rel}: {exc}")
            continue
        if not text.strip():
            issues.append(f"Empty planning artifact: {rel}")
        else:
            contents[rel] = text

    try:
        policy = (root / LIFECYCLE).read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        policy = ""
    if issue := _lifecycle_issue(policy):
        issues.append(issue)
    if (agents := contents.get(ARTIFACT_KEY_MAP["agents"])) and not _links_lifecycle(agents):
        issues.append(f"Link AGENTS.md to {LIFECYCLE}.")

    def has_tbl(t: str, hdrs: tuple[str, ...]) -> bool:
        lns = t.splitlines()
        return any(
            "|" in ln
            and all(h in ln.lower() for h in hdrs)
            and "|" in lns[i + 1]
            and "---" in lns[i + 1]
            for i, ln in enumerate(lns[:-1])
        )

    checks = (
        (
            "docs/design-docs/design.md",
            lambda t: bool(re.search(r"```mermaid\b", t, re.I)),
            "docs/design-docs/design.md is missing a Mermaid diagram block (```mermaid).",
        ),
        (
            "docs/exec-plans/active/plan.md",
            lambda t: bool(re.search(r"^#{1,3}\s+Milestones\b", t, re.I | re.M)),
            "docs/exec-plans/active/plan.md is missing a '## Milestones' section.",
        ),
        (
            "docs/exec-plans/active/plan.md",
            lambda t: bool(re.search(r"^#{1,3}\s+Progress\s+log\b", t, re.I | re.M)),
            "docs/exec-plans/active/plan.md is missing a '## Progress log' section.",
        ),
        (
            "docs/exec-plans/active/plan.md",
            lambda t: bool(re.search(r"^#{1,3}\s+Test\s+approach\b", t, re.I | re.M)),
            "docs/exec-plans/active/plan.md is missing a '## Test approach' section.",
        ),
    )
    issues.extend(msg for rel, pred, msg in checks if rel in contents and not pred(contents[rel]))
    if plan := contents.get(ARTIFACT_KEY_MAP["plan"]):
        _, _, invs = _design_refs(contents.get(ARTIFACT_KEY_MAP["design"], ""))
        issues.extend(_plan_acceptance_issues(
            ARTIFACT_KEY_MAP["plan"], plan,
            _design_scenario_ids(contents.get(ARTIFACT_KEY_MAP["design"], "")),
            invs,
        ))
    if (design := contents.get(ARTIFACT_KEY_MAP["design"])) and (issue := _design_issue(design)):
        issues.append(issue)
    for rel in TIMELESS_SPECS:
        if rel not in contents:
            continue
        prose = _strip_code_fences(contents[rel])
        if _STATUS_HEADER_RE.search(prose):
            issues.append(
                f"{rel} must stay timeless and must not contain 'Status:' or "
                "'Enforcement status:' lines; track status only in docs/exec-plans/active/plan.md."
            )
        if m := _MILESTONE_ID_RE.search(prose):
            issues.append(
                f"{rel} must stay timeless and must not contain milestone or task IDs "
                f"(found '{m.group(0)}'); track milestones only in docs/exec-plans/active/plan.md."
            )
    return issues


def _design_scenario_ids(text: str) -> set[str]:
    match = re.search(
        r"^#{1,6}\s+(?:6\.\s*)?User scenarios(?:\s+\(acceptance criteria\))?\s*$"
        r"([\s\S]*?)(?=^#{1,6}\s+|\Z)",
        text,
        re.I | re.M,
    )
    return set(re.findall(r"\bS-\d+\b", match.group(1) if match else "", re.I))


def _plan_acceptance_issues(
    rel: str,
    text: str,
    known_scenarios: set[str],
    known_invariants: set[str],
) -> list[str]:
    rows = [
        line for line in text.splitlines()
        if re.match(r"^\|\s*[MT]-\d{2}\s*\|", line)
    ]
    if not rows:
        return [f"{rel} is missing executable milestone rows."]
    bad = []
    for row in rows:
        item = row.split("|", 3)[1].strip()
        scenarios = set(re.findall(r"\bS-\d+\b", row, re.I))
        invariants = set(re.findall(r"\b(?:A-\d{2}|INV-\d+)\b", row, re.I))
        if not all(token in row for token in (
            "Acceptance:", "focused command:", "cumulative command:"
        )) or not scenarios or not invariants or scenarios - known_scenarios or (
            invariants - known_invariants
        ) or not re.search(r"focused command: `[^`]+` in [^;|]+", row) or not re.search(
            r"cumulative command: `[^`]+` in [^|]+", row
        ):
            bad.append(item)
    return [
        f"{rel} milestone rows lack scenario and invariant acceptance, focused "
        f"command/run place and cumulative command: {', '.join(bad)}."
    ] if bad else []


def _linked_feature_plans(root: Path, text: str) -> set[str]:
    active = root / "docs/exec-plans/active"
    links = set()
    definitions = {
        " ".join(match.group(1).casefold().split()): match.group(2).strip().lstrip("<").split(
            ">", 1
        )[0].split(maxsplit=1)[0]
        for match in re.finditer(r"^ {0,3}\[([^]\n]+)\]:[ \t]*(.+)$", text, re.M)
    }
    targets = [
        match.group(1)
        for match in re.finditer(
            r"\]\((?:\./)?(plan-[^)#\s]+\.md)(?:#[^)]+)?\)", text, re.I
        )
    ]
    for match in re.finditer(r"\[([^\[\]\n]+)\](?:\[([^\[\]\n]*)\])", text):
        key = " ".join((match.group(2) or match.group(1)).casefold().split())
        if target := definitions.get(key):
            targets.append(target.removeprefix("./").split("#", 1)[0])
    for target in targets:
        if not re.fullmatch(r"plan-[^/\\]+\.md", target, re.I):
            continue
        candidate = (active / target).resolve()
        if candidate.is_relative_to(active.resolve()):
            links.add(_norm(candidate))
    return links


def validate_handoff_message(
    final_msg: str, raw_cwd: str, root: Path, turn: list[dict[str, Any]]
) -> list[str]:
    if not final_msg.strip():
        return [
            "Silent/empty final assistant response detected; end with ```planning-handoff-json."
        ]
    trimmed = final_msg.rstrip()
    if not (matches := list(_HANDOFF_JSON_RE.finditer(trimmed))):
        return ["Final assistant message must end with a fenced ```planning-handoff-json block."]
    if matches[-1].end() != len(trimmed):
        return [
            "The fenced ```planning-handoff-json block must be at the very end (no trailing text)."
        ]
    try:
        parsed = json.loads(matches[-1].group(1).strip())
    except json.JSONDecodeError as exc:
        return [
            f"Malformed JSON inside ```planning-handoff-json block: "
            f"{exc.msg} (line {exc.lineno}, col {exc.colno})."
        ]
    if not isinstance(parsed, dict):
        return ["`planning-handoff-json` root value must be a JSON object."]

    issues: list[str] = []
    if parsed.get("agent") != "plan-feature":
        issues.append(
            f"`planning-handoff-json.agent` must equal 'plan-feature', got {parsed.get('agent')!r}."
        )
    if parsed.get("status") != "designed_not_enforced":
        issues.append(
            "`planning-handoff-json.status` must equal 'designed_not_enforced', "
            f"got {parsed.get('status')!r}."
        )

    approval = parsed.get("design_approval")
    try:
        design_bytes = (root / ARTIFACT_KEY_MAP["design"]).read_bytes()
    except OSError:
        design_bytes = b""
    design_revision = f"sha256:{hashlib.sha256(design_bytes).hexdigest()}"
    if not isinstance(approval, dict):
        issues.append("`planning-handoff-json.design_approval` must be a JSON object.")
    elif not isinstance(approval.get("revision"), str) or not _APPROVAL_REVISION_RE.fullmatch(
        approval["revision"]
    ):
        issues.append(
            "`planning-handoff-json.design_approval.revision` must be a sha256 design digest."
        )
    elif approval["revision"] != design_revision:
        issues.append(
            "`planning-handoff-json.design_approval.revision` does not match the saved DESIGN."
        )
    if not isinstance(approval, dict) or approval.get("source") != "user-approved":
        issues.append(
            "`planning-handoff-json.design_approval.source` must equal 'user-approved'."
        )
    user_messages = [
        str(event.get("data", {}).get("content") or "")
        for event in turn
        if event.get("type") == "user.message" and isinstance(event.get("data"), dict)
    ]
    if not any(f"design-approved:{design_revision}" in message for message in user_messages):
        issues.append(
            "The active planner transcript must contain "
            f"`design-approved:{design_revision}` in a user message."
        )

    if not isinstance(artifacts := parsed.get("artifacts"), dict):
        issues.append("`planning-handoff-json.artifacts` must be a JSON object.")
    else:
        raw_root = Path(_clean(raw_cwd))
        for key, rel in ARTIFACT_KEY_MAP.items():
            val, exp = artifacts.get(key), (root / rel).resolve()
            if not isinstance(val, str) or not val.strip():
                issues.append(
                    f"`planning-handoff-json.artifacts.{key}` is missing; expected '{exp}'."
                )
            elif not _is_abs(val):
                issues.append(
                    f"`planning-handoff-json.artifacts.{key}` must be a full absolute path "
                    f"(got {val!r})."
                )
            elif _norm(Path(_clean(val).replace("\\", "/"))) not in {
                _norm(exp),
                _norm(raw_root / rel),
            }:
                issues.append(
                    f"`planning-handoff-json.artifacts.{key}` resolved to '{val}', "
                    f"expected '{exp}'."
                )
        fps = artifacts.get("feature_plans")
        if not isinstance(fps, list):
            issues.append(
                "`planning-handoff-json.artifacts.feature_plans` is required and must be "
                "a list of full absolute paths."
            )
        else:
            active = Path(_norm((root / "docs/exec-plans/active").resolve()))
            listed = set()
            for i, fp in enumerate(fps):
                if not isinstance(fp, str) or not fp.strip() or not _is_abs(fp):
                    issues.append(
                        f"`planning-handoff-json.artifacts.feature_plans[{i}]` "
                        "must be a full absolute path."
                    )
                elif (
                    fp_norm := Path(
                        _norm(fp_path := Path(_clean(fp).replace("\\", "/")).resolve())
                    )
                ) == active or not fp_norm.is_relative_to(active):
                    issues.append(
                        f"`planning-handoff-json.artifacts.feature_plans[{i}]` "
                        f"must reside under '{active}'."
                    )
                elif not fp_path.is_file():
                    issues.append(
                        f"`planning-handoff-json.artifacts.feature_plans[{i}]` "
                        f"('{fp}') does not exist."
                    )
                else:
                    listed.add(_norm(fp_path))
                    try:
                        _, _, invs = _design_refs(design := (root /
                            ARTIFACT_KEY_MAP["design"]).read_text(
                                encoding="utf-8-sig", errors="replace"
                            ))
                        issues.extend(_plan_acceptance_issues(
                            str(fp_path.relative_to(root)), fp_path.read_text(
                                encoding="utf-8", errors="replace"
                            ), _design_scenario_ids(design), invs
                        ))
                    except OSError as exc:
                        issues.append(
                            f"`planning-handoff-json.artifacts.feature_plans[{i}]` "
                            f"cannot be read: {exc}."
                        )
            try:
                linked = _linked_feature_plans(
                    root, (root / ARTIFACT_KEY_MAP["plan"]).read_text(
                        encoding="utf-8", errors="replace"
                    )
                )
            except OSError:
                linked = set()
            if linked != listed:
                issues.append(
                    "`planning-handoff-json.artifacts.feature_plans` must exactly match "
                    "the linked plan-<slug>.md files in the entry point."
                )

    try:
        design = (root / ARTIFACT_KEY_MAP["design"]).read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        design = ""
    fmt, contracts, invariants = _design_refs(design)
    behavioral = fmt == "behavioral"
    fields = (
        ("contracts", None if behavioral else _CONTRACT_RE,
         "component name" if behavioral else "C-XX", contracts),
        ("invariants", _INVARIANT_RE if behavioral else _LEGACY_INVARIANT_RE,
         "INV-N" if behavioral else "A-XX", invariants),
        ("milestones", re.compile(r"^[MT]-\d{2}$"), "M-XX or T-XX", None),
    )
    for field, pat, label, known in fields:
        if not isinstance(val := parsed.get(field), list) or not val:
            issues.append(
                f"`planning-handoff-json.{field}` must be a non-empty list of {label} strings."
            )
        elif bad := [
            repr(x) for x in val
            if not isinstance(x, str) or not x.strip() or (pat and not pat.match(x))
        ]:
            issues.append(
                f"`planning-handoff-json.{field}` has invalid {label} entries: {', '.join(bad)}."
            )
        elif known is not None and (
            missing := [repr(x) for x in val
                        if (" ".join(x.split()).casefold() if pat is None else x) not in known]
        ):
            issues.append(
                f"`planning-handoff-json.{field}` entries not found in "
                f"docs/design-docs/design.md: {', '.join(missing)}."
            )
    return issues


def _links_lifecycle(text: str) -> bool:
    """Recognize inline and reference links in the map, not examples or images."""
    prose = re.sub(r"<!--.*?(?:-->|\Z)|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)", " ",
                   _strip_code_fences(text), flags=re.S)
    target = rf"(?:\./)?{re.escape(LIFECYCLE)}(?:#[^>\s)]+)?"
    dest = rf'(?:<{target}>|{target})(?:\s+(?:"[^"]*"|\'[^\']*\'|\([^)]*\)))?'
    label = r"(?<![!\\])\[([^\[\]\n]+)\]"
    if re.search(rf"{label}\(\s*{dest}\s*\)", prose):
        return True

    def key(label: str) -> str:
        return " ".join(label.casefold().split())

    definitions = {}
    for match in re.finditer(r"^ {0,3}\[([^]\n]+)\]:[ \t]*(.+)$", prose, re.M):
        definitions.setdefault(key(match[1]), match[2].strip())
    return any(
        re.fullmatch(dest, definitions.get(key(link[2] or link[1]), ""))
        for link in re.finditer(rf"{label}(?:\[([^]\n]*)\]|(?![:(\[]))", prose)
    )


def _check_design(
    root: Path, turn: list[dict[str, Any]], final_msg: str, prompt: str
) -> dict[str, str]:
    files = (ARTIFACT_KEY_MAP["design"], ARTIFACT_KEY_MAP["agents"], LIFECYCLE)
    targets = {_norm(root / rel): rel for rel in files}
    # Only credit edits anchored to the original request, including its Stop retries.
    if not turn or turn[0].get("type") != "user.message":
        turn = []
    elif isinstance(request := turn[0].get("data"), dict):
        prompt = str(request.get("content") or prompt)
    written = {
        targets[target]
        for event in turn
        if event.get("type") == "tool.execution_complete"
        and isinstance(data := event.get("data"), dict)
        and data.get("success") is True
        for edit in data.get("fileEdits") or []
        if isinstance(edit, dict)
        and edit.get("kind") in {"create", "edit"}
        and isinstance(path := edit.get("path"), str)
        and (target := _norm(root / _clean(path).replace("\\", "/"))) in targets
    }
    last = final_msg.rstrip().rpartition("\n")[2]
    requested = prompt.lstrip().startswith("write-design:")
    if not written and last != DESIGN_MARKER and (not requested or last == NO_WRITE_MARKER):
        return {}
    if not written:
        return {
            "decision": "block",
            "reason": (
                "No successful design, map or lifecycle edit recorded in this turn. "
                f"If blocked or already current, explain why and end with {NO_WRITE_MARKER}."
            ),
        }

    try:
        for rel in files:
            path = root / rel
            if not path.is_file() or not (text := path.read_text(encoding="utf-8-sig")).strip():
                return {"decision": "block", "reason": f"Missing or empty {rel}."}
            if rel == ARTIFACT_KEY_MAP["agents"] and not _links_lifecycle(text):
                return {
                    "decision": "block",
                    "reason": f"Link AGENTS.md to [Review and PR lifecycle]({LIFECYCLE}).",
                }
        if issue := _lifecycle_issue((root / LIFECYCLE).read_text(
            encoding="utf-8-sig", errors="replace"
        )):
            return {"decision": "block", "reason": issue}
    except (OSError, UnicodeError) as exc:
        return {"decision": "block", "reason": f"Cannot read design handoff: {exc}"}
    if last == DESIGN_MARKER:
        return {}
    return {
        "decision": "block",
        "reason": (
            f"Check the design, map and lifecycle, then end with {DESIGN_MARKER} "
            "on its own line. Do not edit again just to retry."
        ),
    }


def _hook_context(
    payload: dict[str, Any], agent: str | None
) -> tuple[str, list[dict[str, Any]]] | None:
    """Return the checked author and its turn, or None when the stop needs no check."""
    if isinstance(agent, str) and agent.strip():
        target = agent.strip() if agent.strip() in TARGET_AGENTS else None
    else:
        target = next(
            (
                v.strip()
                for k in ("agent_name", "agentName", "agent_type", "agentType")
                if isinstance(v := payload.get(k), str) and v.strip() in TARGET_AGENTS
            ),
            None,
        )
    if target is None:
        return None
    turn = _load_turn_events(
        payload.get("transcriptPath") or payload.get("transcript_path"),
        author_id=payload.get("agent_id") or payload.get("agentId") or "",
    )
    return target, turn


def evaluate_hook(payload: dict[str, Any], *, agent: str | None = None) -> dict[str, Any]:
    """Evaluate a Stop / SubagentStop hook payload and return `{}` or a block decision."""
    ctx = _hook_context(payload, agent)
    return {} if ctx is None else _evaluate_context(payload, *ctx)


def _evaluate_context(
    payload: dict[str, Any], target: str, turn: list[dict[str, Any]]
) -> dict[str, Any]:
    direct = next(
        (
            payload[k].strip()
            for k in ("last_assistant_message", "response")
            if isinstance(payload.get(k), str)
        ),
        None,
    )
    final_msg = direct if direct is not None else _extract_final_message(turn)
    raw_cwd = str(payload.get("cwd") or os.getcwd())
    root = Path(_clean(raw_cwd)).resolve()
    if target == "talk-feature":
        return _check_design(root, turn, final_msg, str(payload.get("prompt") or ""))
    if direct is None and not turn:
        return {
            "decision": "block",
            "reason": "Planning handoff cannot be verified: no direct response or transcript.",
        }

    modified = any(
        isinstance(d := ev.get("data"), dict)
        and (
            (ev.get("type") == "tool.execution_complete" and d.get("fileEdits"))
            or (
                ev.get("type") == "tool.execution_start"
                and str(d.get("toolName") or d.get("name") or "").lower() in WRITE_TOOLS
            )
            or (
                ev.get("type") == "assistant.message"
                and any(
                    isinstance(r, dict)
                    and str(r.get("name") or r.get("toolName") or "").lower() in WRITE_TOOLS
                    for r in (d.get("toolRequests") or [])
                )
            )
        )
        for ev in turn
    )
    if turn and turn[0].get("type") == "user.message" and not modified:
        explanation, _, last = final_msg.rstrip().rpartition("\n")
        if (
            last == PLAN_NO_WRITE_MARKER
            and explanation.strip()
            and "```planning-handoff-json" not in explanation
        ):
            return {}
    artifact_issues, handoff_issues = (
        validate_planning_artifacts(root),
        validate_handoff_message(final_msg, raw_cwd, root, turn),
    )
    if not (all_issues := artifact_issues + handoff_issues):
        return {}
    reason = (
        f"Planning end-hook verification failed for {target}. Fix before completing:\n"
        + "\n".join(f"- {i}" for i in all_issues)
    )
    return {
        "decision": "block",
        "reason": f"{reason}\n\n{_SCHEMA_HINT}" if handoff_issues else reason,
    }


def _json_object(text: str) -> dict[str, Any] | None:
    try:
        value = json.loads(text)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def _evaluate_isolated(payload: dict[str, Any], agent: str | None) -> dict[str, Any]:
    """Run the checks in a child with a deadline so a slow or crashing check blocks the stop.

    The child reports its retry bookkeeping before checking, so the parent does no unbounded
    work. Without that report the retry limit is unknown, and the stop is allowed.
    """
    cmd = [sys.executable, "-B", str(Path(__file__).resolve()), "--evaluate"]
    try:
        proc = subprocess.run(
            cmd + (["--agent", agent] if agent else []), input=json.dumps(payload),
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=EVAL_DEADLINE_SECONDS,
        )
        out, failure = proc.stdout, "" if proc.returncode == 0 else "did not complete"
    except subprocess.TimeoutExpired as exc:
        out, failure = exc.stdout, f"did not finish within {EVAL_DEADLINE_SECONDS} seconds"
    except (OSError, ValueError):
        out, failure = "", "did not complete"
    if isinstance(out, bytes):
        out = out.decode("utf-8", errors="replace")
    lines = [_json_object(x) for x in (out or "").splitlines()[:2]]
    checked = lines[0].get("checked") if lines and lines[0] is not None else None
    if not failure and len(lines) == 2 and isinstance(lines[1], dict):
        return lines[1]
    if checked is not True:
        return {
            "decision": "block",
            "reason": (
                "Planning handoff validation could not establish whether the Stop belongs "
                "to a checked author; retry or report the tool failure."
            ),
        }
    return {
        "decision": "block",
        "reason": (
            f"Handoff verification {failure or 'did not complete'}, so this handoff is unchecked. "
            "Check that the saved documents are concise and well formed, then retry. Report a "
            "repeated failure as a tool failure, not a design blocker."
        ),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--agent", default=None)
    parser.add_argument("--evaluate", action="store_true")
    try:
        args = parser.parse_known_args(argv)[0]
        raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        payload = json.loads(raw) if raw.strip() else {}
    except (Exception, SystemExit):
        if "--evaluate" in (sys.argv[1:] if argv is None else argv):
            return 1
        args, payload = None, None
    if not isinstance(payload, dict):
        result = {
            "decision": "block",
            "reason": "Planning handoff payload is malformed; retry with a JSON object.",
        } if args and (args.agent in TARGET_AGENTS) else {}
    elif args.evaluate:
        ctx = _hook_context(payload, args.agent)
        sys.stdout.write(json.dumps({"checked": ctx is not None}) + "\n")
        sys.stdout.flush()
        result = {} if ctx is None else _evaluate_context(payload, *ctx)
    else:
        result = _evaluate_isolated(payload, args.agent)
    sys.stdout.write(json.dumps(result) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
