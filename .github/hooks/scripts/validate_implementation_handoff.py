#!/usr/bin/env python3
"""Copilot Stop / SubagentStop hook validator for the code-feature custom agent."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

TARGET_AGENTS = frozenset({"code-feature"})
VALID_STATUSES = frozenset({"completed", "blocked", "needs_approved_plan"})
MAX_CONSECUTIVE_BLOCKS = 2
GH_TIMEOUT_SECONDS = 8
POLICY_HINT = (
    "Post the review rounds to the PR as LIFECYCLE (docs/review-pr-lifecycle.md) specifies."
)
_HANDOFF_JSON_RE = re.compile(
    r"(?:^|\r?\n)```implementation-handoff-json[ \t]*\r?\n(.*?)\r?\n```[ \t]*(?=\r?\n|\Z)",
    re.DOTALL,
)
_ITEM_ID_RE = re.compile(r"^[MT]-\d{2}$")
_PROGRESS_LOG_RE = re.compile(r"^(#{1,3})\s+Progress\s+log\b[^\r\n]*$", re.I | re.M)
_SCHEMA_HINT = (
    'Expected trailing fenced block:\n```implementation-handoff-json\n{"agent": "code-feature", '
    '"status": "completed" | "blocked" | "needs_approved_plan", '
    '"plan": "<abs path under docs/exec-plans/active/>" | null, '
    '"items": ["M-01"], "changed_files": ["<abs path>"], '
    '"verified_commands": ["<cmd>"], "blockers": []}\n```'
)


def _clean(raw: str) -> str:
    s = raw.strip()
    return (
        ("\\\\" + s[8:])
        if s.startswith("\\\\?\\UNC\\")
        else (s[4:] if s.startswith("\\\\?\\") else s)
    )


def _norm(path: Path) -> str:
    return os.path.normcase(_clean(str(path.resolve())))


def _is_abs(raw: str) -> bool:
    s = _clean(raw).replace("\\", "/")
    return bool(s) and (
        bool(re.match(r"^[A-Za-z]:/", s) or s.startswith("//"))
        if os.name == "nt"
        else s.startswith("/")
    )


def _is_under(path: Path, bases: tuple[Path, ...], *, strict: bool = True) -> bool:
    candidate = Path(_norm(path))
    base_norms = tuple(Path(_norm(b)) for b in bases)
    return any(
        (candidate != b if strict else True) and candidate.is_relative_to(b) for b in base_norms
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


def _load_turn_events(path_val: Any) -> list[dict[str, Any]]:
    if not isinstance(path_val, str) or not (p := Path(_clean(path_val))).is_file():
        return []
    events: list[dict[str, Any]] = []
    for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            if isinstance(obj := json.loads(line), dict):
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
        elif (
            ev.get("type") == "assistant.message"
            and isinstance(d := ev.get("data"), dict)
            and not (d.get("parentToolCallId") or d.get("agentId"))
        ):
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


def _extract_progress_log(plan_text: str) -> str | None:
    m = _PROGRESS_LOG_RE.search(plan_text)
    if not m:
        return None
    tail = plan_text[m.end() :]
    nxt = re.search(rf"^#{{1,{len(m.group(1))}}}\s+", tail, re.M)
    return tail[: nxt.start()] if nxt else tail


def _has_done_entry(progress_log: str, item_id: str) -> bool:
    matches = list(
        re.finditer(
            rf"(?m)^[ \t]*[-*+][ \t]+`?\d{{4}}-\d{{2}}-\d{{2}}`?[ \t]+"
            rf"[`*_]*{re.escape(item_id)}\b[`*_ \t:|-]+\b(DONE|BLOCKED)\b",
            progress_log,
        )
    )
    return bool(matches) and matches[-1].group(1) == "DONE"


def _git_dir(root: Path) -> tuple[Path, Path] | None:
    """Find the worktree folder and its Git directory without running a subprocess."""
    for folder in (root, *root.parents):
        if (dot_git := folder / ".git").is_file():
            gitdir = dot_git.read_text(encoding="utf-8").strip()
            if not gitdir.startswith("gitdir:"):
                return None
            dot_git = (folder / gitdir[len("gitdir:"):].strip()).resolve()
        if dot_git.is_dir():
            return folder, dot_git
    return None


def _unsafe_dirs(root: Path) -> tuple[Path, ...]:
    """The working directories and the enclosing worktree, none of which may supply gh."""
    found = _git_dir(root)
    return (root, Path.cwd(), *((found[0],) if found else ()))


def _safe_path(root: Path) -> list[str]:
    """Absolute PATH entries outside the repository and working directory."""
    unsafe = _unsafe_dirs(root)
    safe = []
    for entry in os.environ.get("PATH", "").split(os.pathsep):
        if not (raw := _clean(entry.strip().strip('"'))) or not _is_abs(raw):
            continue
        if not _is_under(Path(raw), unsafe, strict=False):
            safe.append(raw)
    return safe


def _find_gh(root: Path) -> str | None:
    """Resolve gh from safe PATH entries only, never the repository or working directory."""
    unsafe = _unsafe_dirs(root)
    name = "gh.exe" if os.name == "nt" else "gh"
    for folder in _safe_path(root):
        if not ((candidate := Path(folder) / name).is_file() and os.access(candidate, os.X_OK)):
            continue
        # Reject a trusted-looking link whose real target lives in the repository, but run the
        # PATH entry itself so launchers selected by argv[0] (such as snap) keep working.
        if not _is_under(candidate.resolve(), unsafe, strict=False):
            return str(candidate)
    return None


def _current_branch(root: Path) -> str | None:
    """Read the checked-out branch from Git metadata without running a subprocess."""
    if not (found := _git_dir(root)):
        return None
    head = (found[1] / "HEAD").read_text(encoding="utf-8").strip()
    prefix = "ref: refs/heads/"
    branch = head[len(prefix):] if head.startswith(prefix) else ""
    # Only a plain Git branch name reaches gh: never an option, URL or forbidden ref character.
    if (
        not branch or branch.startswith("-") or ".." in branch or "@{" in branch
        or any(c.isspace() or ord(c) < 32 or c in ":?*[\\~^\x7f" for c in branch)
    ):
        return None
    return branch


def _current_head(root: Path) -> str | None:
    """Resolve the checked-out commit from Git metadata without running a subprocess."""
    if not (found := _git_dir(root)):
        return None
    worktree_dir, git_dir = found
    head = (git_dir / "HEAD").read_text(encoding="utf-8").strip()
    if not head.startswith("ref: "):
        return head if re.fullmatch(r"[0-9a-fA-F]{40,64}", head) else None
    ref = head[5:]
    common_dir = git_dir
    if (commondir := git_dir / "commondir").is_file():
        common_dir = (git_dir / commondir.read_text(encoding="utf-8").strip()).resolve()
    if (ref_file := common_dir / ref).is_file():
        oid = ref_file.read_text(encoding="utf-8").strip()
        return oid if re.fullmatch(r"[0-9a-fA-F]{40,64}", oid) else None
    if (packed := common_dir / "packed-refs").is_file():
        for line in packed.read_text(encoding="utf-8").splitlines():
            if not line.startswith(("#", "^")) and line.endswith(f" {ref}"):
                oid = line.split(maxsplit=1)[0]
                return oid if re.fullmatch(r"[0-9a-fA-F]{40,64}", oid) else None
    return None


def _check_posted_review(root: Path) -> str | None:
    """Fail closed unless the branch's open PR has a COMMENT review for its head."""
    if not (gh := _find_gh(root)):
        return f"Cannot verify posted PR reviews: gh is not installed. {POLICY_HINT}"
    try:
        if not (branch := _current_branch(root)):
            return f"Cannot verify posted PR reviews: no checked-out branch. {POLICY_HINT}"
        if not (local_head := _current_head(root)):
            return f"Cannot verify posted PR reviews: no checked-out commit. {POLICY_HINT}"
        pr = json.loads(subprocess.run(
            [gh, "pr", "view", "--json", "number,state,headRefName,headRefOid,reviews",
             "--", branch],
            cwd=root,
            # gh runs git through PATH, so it gets the same repository-free PATH. GH_REPO and
            # GH_HOST are dropped so the lookup always targets this worktree's own repository.
            env={**{k: v for k, v in os.environ.items() if k not in {"GH_REPO", "GH_HOST"}},
                 "PATH": os.pathsep.join(_safe_path(root)),
                 "GH_PROMPT_DISABLED": "1", "GIT_TERMINAL_PROMPT": "0"},
            stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8", errors="replace",
            timeout=GH_TIMEOUT_SECONDS, check=True,
        ).stdout)
    except FileNotFoundError:
        return f"Cannot verify posted PR reviews: gh is not installed. {POLICY_HINT}"
    except subprocess.TimeoutExpired:
        return f"Cannot verify posted PR reviews: gh timed out. {POLICY_HINT}"
    except subprocess.CalledProcessError as exc:
        detail = " ".join(str(exc.stderr or "").split())[:200] or f"exit {exc.returncode}"
        return f"Cannot find a PR for this branch with gh ({detail}). {POLICY_HINT}"
    except (OSError, ValueError, TypeError) as exc:
        return f"Cannot verify posted PR reviews: {exc}. {POLICY_HINT}"
    if not isinstance(pr, dict) or pr.get("state") != "OPEN":
        return f"No open PR for this branch. {POLICY_HINT}"
    if pr.get("headRefName") != branch:
        return f"PR #{pr.get('number')} is not from branch {branch}. {POLICY_HINT}"
    head_oid = pr.get("headRefOid")
    if head_oid != local_head:
        return (
            f"PR #{pr.get('number')} head {head_oid or 'unknown'} does not match local "
            f"HEAD {local_head}. {POLICY_HINT}"
        )
    reviews = pr.get("reviews")
    if not isinstance(reviews, list) or not any(
        isinstance(r, dict)
        and r.get("state") == "COMMENTED"
        and isinstance(commit := r.get("commit"), dict)
        and isinstance(head_oid, str)
        and commit.get("oid") == head_oid
        and head_oid
        for r in reviews
    ):
        return (
            f"PR #{pr.get('number')} has no posted COMMENT review for its current head. "
            f"{POLICY_HINT}"
        )
    return None


def validate_handoff_message(final_msg: str, raw_cwd: str, root: Path, agent: str) -> list[str]:
    if not final_msg.strip():
        return [
            "Silent/empty final assistant response detected; "
            "end with ```implementation-handoff-json."
        ]
    trimmed = final_msg.rstrip()
    if not (matches := list(_HANDOFF_JSON_RE.finditer(trimmed))):
        return [
            "Final assistant message must end with a fenced ```implementation-handoff-json block."
        ]
    if matches[-1].end() != len(trimmed):
        return [
            "The fenced ```implementation-handoff-json block must be at the very end "
            "(no trailing text)."
        ]
    try:
        parsed = json.loads(matches[-1].group(1).strip())
    except json.JSONDecodeError as exc:
        return [
            "Malformed JSON inside ```implementation-handoff-json block: "
            f"{exc.msg} (line {exc.lineno}, col {exc.colno})."
        ]
    if not isinstance(parsed, dict):
        return ["`implementation-handoff-json` root value must be a JSON object."]

    issues: list[str] = []
    if parsed.get("agent") != agent:
        issues.append(
            f"`implementation-handoff-json.agent` must equal '{agent}', "
            f"got {parsed.get('agent')!r}."
        )
    status = parsed.get("status")
    if not isinstance(status, str) or status not in VALID_STATUSES:
        issues.append(
            "`implementation-handoff-json.status` must be one of "
            f"{sorted(VALID_STATUSES)}, got {status!r}."
        )

    raw_root = Path(_clean(raw_cwd))
    repo_bases = (root, raw_root)
    active_dir = (root / "docs/exec-plans/active").resolve()
    active_bases = (root / "docs/exec-plans/active", raw_root / "docs/exec-plans/active")

    plan_val, plan_path = parsed.get("plan"), None
    if status == "completed":
        if not isinstance(plan_val, str) or not plan_val.strip():
            issues.append(
                "`implementation-handoff-json.plan` is required when status is 'completed'."
            )
        elif not _is_abs(plan_val):
            issues.append(
                "`implementation-handoff-json.plan` must be a full absolute path "
                f"(got {plan_val!r})."
            )
        else:
            p = Path(_clean(plan_val).replace("\\", "/"))
            if not _is_under(p, active_bases, strict=True):
                issues.append(
                    f"`implementation-handoff-json.plan` must reside under '{active_dir}'."
                )
            elif not p.is_file():
                issues.append(f"`implementation-handoff-json.plan` ('{plan_val}') does not exist.")
            else:
                plan_path = p
    elif plan_val is not None:
        if not isinstance(plan_val, str) or not plan_val.strip() or not _is_abs(plan_val):
            issues.append(
                "`implementation-handoff-json.plan` must be a full absolute path or null "
                f"(got {plan_val!r})."
            )
        else:
            p = Path(_clean(plan_val).replace("\\", "/"))
            if not _is_under(p, active_bases, strict=True):
                issues.append(
                    f"`implementation-handoff-json.plan` must reside under '{active_dir}'."
                )
            elif status == "blocked" and not p.is_file():
                issues.append(f"`implementation-handoff-json.plan` ('{plan_val}') does not exist.")

    items_val, valid_items = parsed.get("items"), []
    if not isinstance(items_val, list):
        issues.append("`implementation-handoff-json.items` must be a list of M-XX or T-XX strings.")
    else:
        if status == "completed" and not items_val:
            issues.append(
                "`implementation-handoff-json.items` must be non-empty when status is 'completed'."
            )
        bad_items = [
            repr(x) for x in items_val if not isinstance(x, str) or not _ITEM_ID_RE.match(x)
        ]
        if bad_items:
            issues.append(
                "`implementation-handoff-json.items` has invalid M-XX/T-XX entries: "
                f"{', '.join(bad_items)}."
            )
        else:
            valid_items = list(items_val)

    if status == "completed" and plan_path is not None and valid_items:
        progress_log = _extract_progress_log(
            plan_path.read_text(encoding="utf-8", errors="replace")
        )
        if progress_log is None:
            issues.append(f"Active plan '{plan_path}' is missing a '## Progress log' section.")
        else:
            for item in valid_items:
                if not _has_done_entry(progress_log, item):
                    issues.append(
                        f"Active plan '{plan_path}' Progress log is missing an un-superseded "
                        f"'{item} DONE' entry."
                    )

    changed_val = parsed.get("changed_files")
    if not isinstance(changed_val, list):
        issues.append(
            "`implementation-handoff-json.changed_files` must be a list of full absolute "
            "file paths."
        )
    else:
        if status == "completed" and not changed_val:
            issues.append(
                "`implementation-handoff-json.changed_files` must be non-empty when status "
                "is 'completed'."
            )
        for i, cf in enumerate(changed_val):
            if not isinstance(cf, str) or not cf.strip() or not _is_abs(cf):
                issues.append(
                    f"`implementation-handoff-json.changed_files[{i}]` must be a full absolute "
                    f"path (got {cf!r})."
                )
            else:
                cf_path = Path(_clean(cf).replace("\\", "/"))
                if not _is_under(cf_path, repo_bases, strict=True):
                    issues.append(
                        f"`implementation-handoff-json.changed_files[{i}]` must reside "
                        f"under '{root}'."
                    )
                elif not cf_path.is_file():
                    issues.append(
                        f"`implementation-handoff-json.changed_files[{i}]` ('{cf}') does not exist."
                    )

    cmds_val = parsed.get("verified_commands")
    if not isinstance(cmds_val, list) or any(
        not isinstance(c, str) or not c.strip() for c in cmds_val
    ):
        issues.append(
            "`implementation-handoff-json.verified_commands` must be a list of non-empty "
            "command strings."
        )
    elif status == "completed" and not cmds_val:
        issues.append(
            "`implementation-handoff-json.verified_commands` must be non-empty when status "
            "is 'completed'."
        )

    blockers_val = parsed.get("blockers")
    if not isinstance(blockers_val, list) or any(
        not isinstance(b, str) or not b.strip() for b in blockers_val
    ):
        issues.append("`implementation-handoff-json.blockers` must be a list of non-empty strings.")
    elif status in ("blocked", "needs_approved_plan") and not blockers_val:
        issues.append(
            f"`implementation-handoff-json.blockers` must be non-empty when status is '{status}'."
        )

    if status == "completed":
        if review_issue := _check_posted_review(root):
            issues.append(review_issue)

    return issues


def evaluate_hook(payload: dict[str, Any], *, agent: str | None = None) -> dict[str, Any]:
    """Evaluate a Stop / SubagentStop hook payload and return `{}` or a block decision."""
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
        return {}

    unreadable = False
    transcript = payload.get("transcriptPath") or payload.get("transcript_path")
    try:
        turn = _load_turn_events(transcript)
        # An absent or missing transcript is as unreadable as one that raises.
        unreadable = not isinstance(transcript, str) or not Path(_clean(transcript)).is_file()
    except Exception:
        # An unreadable transcript only loses the retry count; it must not skip validation.
        turn, unreadable = [], True
    direct = next(
        (
            payload[k].strip()
            for k in ("last_assistant_message", "response")
            if isinstance(payload.get(k), str)
        ),
        None,
    )
    blocks = 0
    for ev in reversed(turn):
        if (d := _stop_decision(ev)) is not None:
            if d != "block":
                break
            blocks += 1
    # A retry without a countable turn or reply has nothing useful to check. A supplied
    # reply still passes through validation, even after the retry cap.
    if not turn and direct is None and payload.get("stop_hook_active") is True:
        return {}

    # A crash after the retry count is known blocks instead of silently allowing the stop.
    try:
        if (
            final_msg := direct
            if direct is not None
            else (_extract_final_message(turn) if turn else None)
        ) is None:
            if not unreadable:
                return {}
            issues = ["Cannot read the transcript to find the handoff; retry."]
        else:
            raw_cwd = str(payload.get("cwd") or os.getcwd())
            root = Path(_clean(raw_cwd)).resolve()
            issues = validate_handoff_message(final_msg, raw_cwd, root, target)
    except Exception as exc:
        issues = [f"Handoff check failed unexpectedly ({type(exc).__name__}: {exc}); retry."]
    if not issues:
        return {}
    reason = (
        f"Implementation end-hook verification failed for {target}. Fix before completing:\n"
        + "\n".join(f"- {i}" for i in issues)
    )
    return {"decision": "block", "reason": f"{reason}\n\n{_SCHEMA_HINT}"}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--agent", default=None)
    try:
        cli_agent = parser.parse_known_args(argv)[0].agent
        raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        payload = json.loads(raw) if raw.strip() else {}
        result = evaluate_hook(payload, agent=cli_agent) if isinstance(payload, dict) else {}
    except (Exception, SystemExit):
        result = {}
    sys.stdout.write(json.dumps(result) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
