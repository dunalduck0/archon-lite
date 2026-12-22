#!/usr/bin/env python3
"""Minimal Stop hook for design and planning writes."""

from __future__ import annotations

import json
import sys
from fnmatch import fnmatch
from pathlib import Path
from typing import Any

TARGETS = {
    "talk-feature": {
        "artifacts": (
            "docs/design-docs/design.md",
            "docs/design-docs/*.md",
            "AGENTS.md",
            "docs/review-pr-lifecycle.md",
        ),
        "no_write": "<!-- talk-feature:no-write -->",
    },
    "plan-feature": {
        "artifacts": (
            "docs/exec-plans/active/plan.md",
            "docs/exec-plans/active/plan-*.md",
        ),
        "no_write": "<!-- plan-feature:no-write -->",
    },
}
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


def _clean(raw: str) -> str:
    return raw.strip().removeprefix("\\\\?\\").removeprefix("\\\\?\\UNC\\")


def _events(path_value: Any) -> list[dict[str, Any]]:
    if not isinstance(path_value, str):
        return []
    path = Path(_clean(path_value))
    if not path.is_file():
        return []
    events = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(event, dict):
            events.append(event)
    return events


def _text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts = []
        for part in value:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict):
                text = part.get("text") or part.get("content")
                if isinstance(text, str):
                    parts.append(text)
        return "".join(parts)
    return ""


def _final_message(
    payload: dict[str, Any],
    events: list[dict[str, Any]],
) -> str:
    for key in ("last_assistant_message", "response"):
        if content := _text(payload.get(key)):
            return content
    for event in reversed(events):
        if event.get("type") == "assistant.message" and isinstance(
            data := event.get("data"), dict
        ) and (content := _text(data.get("content"))):
            return content
    return ""


def _attempt(
    events: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    for i in range(len(events) - 1, -1, -1):
        if events[i].get("type") == "user.message":
            return events[i:]
    return events


def _event_identities(event: dict[str, Any]) -> set[str]:
    identities: set[str] = set()
    data = event.get("data")
    for source in (event, data if isinstance(data, dict) else {}):
        for key in (
            "agent_name",
            "agentName",
            "agent_type",
            "agentType",
            "agent_id",
            "agentId",
        ):
            value = source.get(key)
            if isinstance(value, str):
                identities.add(value)
    return identities


def _expected_identities(payload: dict[str, Any], target: str) -> set[str]:
    identities = {target}
    for key in (
        "agent_name",
        "agentName",
        "agent_type",
        "agentType",
        "agent_id",
        "agentId",
    ):
        value = payload.get(key)
        if isinstance(value, str):
            identities.add(value)
    return identities


def _invocation_id(payload: dict[str, Any]) -> str | None:
    for key in ("agent_id", "agentId"):
        value = payload.get(key)
        if isinstance(value, str) and value:
            return value
    return None


def _scoped_events(
    payload: dict[str, Any],
    target: str,
    events: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    invocation_id = _invocation_id(payload)
    expected = _expected_identities(payload, target)
    scoped = []
    for event in events:
        identities = _event_identities(event)
        if invocation_id is not None:
            if invocation_id in identities or (
                event.get("type") == "user.message" and not identities
            ):
                scoped.append(event)
        elif not identities or identities & expected:
            scoped.append(event)
    return scoped


def _path_matches(root: Path, path_value: str, artifacts: tuple[str, ...]) -> bool:
    path = Path(_clean(path_value))
    candidate = (path if path.is_absolute() else root / path).resolve()
    for artifact in artifacts:
        if "*" in artifact:
            pattern = Path(artifact)
            if (
                candidate.parent == (root / pattern.parent).resolve()
                and fnmatch(candidate.name, pattern.name)
            ):
                return True
        elif candidate == (root / artifact).resolve():
            return True
    return False


def _wrote_expected(
    root: Path,
    events: list[dict[str, Any]],
    artifacts: tuple[str, ...],
) -> bool:
    attempt = _attempt(events)
    for event in attempt:
        data = event.get("data")
        if not isinstance(data, dict):
            continue
        edits = data.get("fileEdits") or []
        if event.get("type") == "tool.execution_complete":
            for edit in edits:
                if (
                    isinstance(edit, dict)
                    and data.get("success") is True
                    and edit.get("kind") in {"create", "edit"}
                    and isinstance(path := edit.get("path"), str)
                    and _path_matches(root, path, artifacts)
                ):
                    return True
    return False


def _edited_any(
    events: list[dict[str, Any]],
) -> bool:
    for event in _attempt(events):
        data = event.get("data")
        if not isinstance(data, dict):
            continue
        if (
            event.get("type") == "tool.execution_complete"
            and data.get("success") is True
            and data.get("fileEdits")
        ):
            return True
    return False


def _ran_ambiguous_execute(events: list[dict[str, Any]]) -> bool:
    for event in _attempt(events):
        data = event.get("data")
        if not isinstance(data, dict) or data.get("success") is not True:
            continue
        tool_name = next(
            (
                value
                for key in ("tool_name", "toolName", "name")
                if isinstance(value := data.get(key), str)
            ),
            "",
        ).lower()
        if (
            any(token in tool_name for token in ("execute", "shell", "powershell", "bash"))
            and not data.get("fileEdits")
        ):
            return True
    return False


def evaluate_hook(payload: dict[str, Any], agent: str | None = None) -> dict[str, str]:
    target = agent or next(
        (
            payload[key].strip()
            for key in ("agent_name", "agentName", "agent_type", "agentType")
            if isinstance(payload.get(key), str) and payload[key].strip() in TARGETS
        ),
        None,
    )
    if target not in TARGETS:
        return {}
    events = _events(payload.get("transcriptPath") or payload.get("transcript_path"))
    scoped_events = _scoped_events(payload, target, events)
    message = _final_message(payload, scoped_events)
    raw_lines = [line.rstrip("\r") for line in message.splitlines()]
    while raw_lines and not raw_lines[-1]:
        raw_lines.pop()
    root = Path(_clean(str(payload.get("cwd") or "."))).resolve()
    if raw_lines and raw_lines[-1] == TARGETS[target]["no_write"]:
        if (
            not _edited_any(scoped_events)
            and not _ran_ambiguous_execute(scoped_events)
        ):
            return {}
        return {
            "decision": "block",
            "reason": f"{target} edited files but declared no write.",
        }
    if _wrote_expected(
        root,
        scoped_events,
        TARGETS[target]["artifacts"],
    ):
        return {}
    return {
        "decision": "block",
        "reason": (
            f"{target} neither wrote an expected artifact nor declared no write with "
            f"{TARGETS[target]['no_write']}."
        ),
    }


def main() -> int:
    payload = json.loads(sys.stdin.buffer.read().decode("utf-8", errors="replace") or "{}")
    cli_agent = next(
        (sys.argv[i + 1] for i, arg in enumerate(sys.argv[:-1]) if arg == "--agent"),
        None,
    )
    result = evaluate_hook(payload, cli_agent) if isinstance(payload, dict) else {}
    sys.stdout.write(json.dumps(result) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
