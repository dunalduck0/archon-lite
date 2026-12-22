#!/usr/bin/env python3
"""Minimal code-feature Stop hook: completed work needs a posted PR review."""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

TARGET_AGENT = "code-feature"
GH_TIMEOUT_SECONDS = 8
POLICY_HINT = (
    "Post the review rounds to the PR as LIFECYCLE "
    "(docs/review-pr-lifecycle.md) specifies."
)


def _events(path_value: Any) -> list[dict[str, Any]]:
    if not isinstance(path_value, str) or not (path := Path(path_value)).is_file():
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


def _message(payload: dict[str, Any]) -> str:
    for key in ("last_assistant_message", "response"):
        if isinstance(payload.get(key), str):
            return payload[key]
    events = _events(payload.get("transcriptPath") or payload.get("transcript_path"))
    for event in reversed(events):
        if event.get("type") == "assistant.message" and isinstance(
            data := event.get("data"), dict
        ) and isinstance(data.get("content"), str):
            return data["content"]
    return ""


def _handoff_status(message: str) -> str | None:
    match = re.search(
        r"```implementation-handoff-json\s+(\{.*?\})\s+```",
        message,
        flags=re.DOTALL,
    )
    if match is None:
        return None
    try:
        handoff = json.loads(match.group(1))
    except json.JSONDecodeError:
        return None
    if (
        isinstance(handoff, dict)
        and isinstance(status := handoff.get("status"), str)
    ):
        return status
    return None


def _posted_comment_review(cwd: Path) -> str | None:
    try:
        result = subprocess.run(
            ["gh", "pr", "view", "--json", "number,state,headRefOid,reviews"],
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=GH_TIMEOUT_SECONDS,
            check=True,
        )
        pr = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError) as exc:
        return f"Cannot verify posted PR reviews with gh ({exc}). {POLICY_HINT}"
    if not isinstance(pr, dict) or pr.get("state") != "OPEN":
        return f"No open PR for this branch. {POLICY_HINT}"
    head = pr.get("headRefOid")
    if not isinstance(head, str) or not head:
        return f"PR #{pr.get('number')} has no verifiable head SHA. {POLICY_HINT}"
    reviews = pr.get("reviews")
    if not isinstance(reviews, list) or not any(
        isinstance(review, dict)
        and review.get("state") == "COMMENTED"
        and isinstance(commit := review.get("commit"), dict)
        and commit.get("oid") == head
        for review in reviews
    ):
        return (
            f"PR #{pr.get('number')} has no posted COMMENT review for head {head}. "
            f"{POLICY_HINT}"
        )
    return None


def evaluate_hook(payload: dict[str, Any], agent: str | None = None) -> dict[str, str]:
    target = agent or next(
        (
            payload[key].strip()
            for key in ("agent_name", "agentName", "agent_type", "agentType")
            if isinstance(payload.get(key), str)
        ),
        None,
    )
    if target != TARGET_AGENT:
        return {}
    cwd = Path(str(payload.get("cwd") or ".")).resolve()
    if _handoff_status(_message(payload)) in {"blocked", "needs_approved_plan"}:
        return {}
    issue = _posted_comment_review(cwd)
    return {"decision": "block", "reason": issue} if issue else {}


def main() -> int:
    cli_agent = next(
        (sys.argv[i + 1] for i, arg in enumerate(sys.argv[:-1]) if arg == "--agent"),
        None,
    )
    payload = json.loads(sys.stdin.buffer.read().decode("utf-8", errors="replace") or "{}")
    result = evaluate_hook(payload, cli_agent) if isinstance(payload, dict) else {}
    sys.stdout.write(json.dumps(result) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
