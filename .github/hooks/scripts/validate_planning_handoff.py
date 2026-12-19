#!/usr/bin/env python3
"""Minimal Stop hook for design and planning writes."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

TARGETS = {
    "talk-feature": {
        "artifacts": ("docs/design-docs/design.md", "AGENTS.md", "docs/review-pr-lifecycle.md"),
        "no_write": "<!-- talk-feature:no-write -->",
    },
    "plan-feature": {
        "artifacts": ("docs/exec-plans/active/plan.md",),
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


def _final_message(payload: dict[str, Any], events: list[dict[str, Any]]) -> str:
    for key in ("last_assistant_message", "response"):
        if isinstance(payload.get(key), str):
            return payload[key]
    for event in reversed(events):
        if event.get("type") == "assistant.message" and isinstance(
            data := event.get("data"), dict
        ) and isinstance(data.get("content"), str):
            return data["content"]
    return ""


def _wrote_expected(events: list[dict[str, Any]], artifacts: tuple[str, ...]) -> bool:
    targets = {artifact.replace("\\", "/") for artifact in artifacts}
    attempt = events
    for i in range(len(events) - 1, -1, -1):
        if events[i].get("type") == "user.message":
            attempt = events[i:]
            break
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
                    and not path.startswith(("/", "\\"))
                    and not any(part in {".", ".."} for part in path.replace("\\", "/").split("/"))
                    and path.replace("\\", "/") in targets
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
    message = _final_message(payload, events)
    raw_lines = [line.rstrip("\r") for line in message.splitlines()]
    while raw_lines and not raw_lines[-1]:
        raw_lines.pop()
    if raw_lines and raw_lines[-1] == TARGETS[target]["no_write"]:
        return {}
    if _wrote_expected(events, TARGETS[target]["artifacts"]):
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
