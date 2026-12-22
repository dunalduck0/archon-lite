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
            "docs/design-docs/ui.md",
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


def _final_message(
    payload: dict[str, Any],
    events: list[dict[str, Any]],
    target: str,
) -> str:
    for key in ("last_assistant_message", "response"):
        if isinstance(payload.get(key), str):
            return payload[key]
    for event in reversed(events):
        event_target = _event_target(event)
        if event_target is not None and event_target != target:
            continue
        if event.get("type") == "assistant.message" and isinstance(
            data := event.get("data"), dict
        ) and isinstance(data.get("content"), str):
            return data["content"]
    return ""


def _attempt(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    for i in range(len(events) - 1, -1, -1):
        if events[i].get("type") == "user.message":
            return events[i:]
    return events


def _event_target(event: dict[str, Any]) -> str | None:
    data = event.get("data")
    if not isinstance(data, dict):
        return None
    for source in (event, data):
        for key in ("agent_name", "agentName", "agent_type", "agentType"):
            value = source.get(key)
            if isinstance(value, str):
                return value
    return None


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
    target: str,
    events: list[dict[str, Any]],
    artifacts: tuple[str, ...],
) -> bool:
    attempt = _attempt(events)
    for event in attempt:
        data = event.get("data")
        if not isinstance(data, dict):
            continue
        event_target = _event_target(event)
        if event_target is not None and event_target != target:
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


def _edited_any(target: str, events: list[dict[str, Any]]) -> bool:
    for event in _attempt(events):
        data = event.get("data")
        if not isinstance(data, dict):
            continue
        event_target = _event_target(event)
        if event_target is not None and event_target != target:
            continue
        if (
            event.get("type") == "tool.execution_complete"
            and data.get("success") is True
            and data.get("fileEdits")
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
    message = _final_message(payload, events, target)
    raw_lines = [line.rstrip("\r") for line in message.splitlines()]
    while raw_lines and not raw_lines[-1]:
        raw_lines.pop()
    root = Path(_clean(str(payload.get("cwd") or "."))).resolve()
    if raw_lines and raw_lines[-1] == TARGETS[target]["no_write"]:
        if not _edited_any(target, events):
            return {}
        return {
            "decision": "block",
            "reason": f"{target} edited files but declared no write.",
        }
    if _wrote_expected(root, target, events, TARGETS[target]["artifacts"]):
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
