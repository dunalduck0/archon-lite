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


def _current_events(
    payload: dict[str, Any],
    events: list[dict[str, Any]],
    target: str,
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


def _message(
    payload: dict[str, Any],
    events: list[dict[str, Any]],
) -> str:
    for key in ("last_assistant_message", "response"):
        if content := _text(payload.get(key)):
            return content
    attempt = events
    for index in range(len(events) - 1, -1, -1):
        if events[index].get("type") == "user.message":
            attempt = events[index:]
            break
    for index in range(len(attempt) - 1, -1, -1):
        event = attempt[index]
        if event.get("type") == "assistant.message" and isinstance(
            data := event.get("data"), dict
        ) and (content := _text(data.get("content"))):
            if any(
                str(later.get("type", "")).startswith("tool.")
                for later in attempt[index + 1:]
            ):
                return ""
            return content
    return ""


def _handoff_status(message: str) -> str | None:
    matches = list(re.finditer(
        r"(?m)^```implementation-handoff-json[ \t]*$\n"
        r"(\{.*?\})\n"
        r"^```[ \t]*$",
        message,
        flags=re.DOTALL,
    ))
    if not matches or message[matches[-1].end():].strip():
        return None
    match = matches[-1]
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


def _local_head(cwd: Path) -> str | None:
    try:
        result = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=GH_TIMEOUT_SECONDS,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    head = result.stdout.strip()
    return head or None


def _authenticated_login(cwd: Path) -> str | None:
    try:
        result = subprocess.run(
            ["gh", "api", "user", "--jq", ".login"],
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=GH_TIMEOUT_SECONDS,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    login = result.stdout.strip()
    return login or None


def _posted_comment_review(
    cwd: Path,
    local_head: str,
    expected_account: str,
) -> str | None:
    try:
        result = subprocess.run(
            ["gh", "pr", "view", "--json", "number,state,headRefOid,author,reviews"],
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
    if not isinstance(pr, dict) or pr.get("state") not in {"OPEN", "MERGED"}:
        return f"No verified open or merged PR for this branch. {POLICY_HINT}"
    head = pr.get("headRefOid")
    if not isinstance(head, str) or not head:
        return f"PR #{pr.get('number')} has no verifiable head SHA. {POLICY_HINT}"
    if head != local_head:
        return (
            f"PR #{pr.get('number')} head {head} does not match local HEAD "
            f"{local_head}. {POLICY_HINT}"
        )
    reviews = pr.get("reviews")
    if not isinstance(reviews, list) or not any(
        isinstance(review, dict)
        and review.get("state") == "COMMENTED"
        and isinstance(commit := review.get("commit"), dict)
        and commit.get("oid") == head
        and isinstance(review_author := review.get("author"), dict)
        and review_author.get("login") == expected_account
        and isinstance(body := review.get("body"), str)
        and head in body
        and re.match(
            r"\A# Local review [—-] Round [12](?: \([^)\r\n]+\))?[ \t]*\r?\n",
            body.lstrip("\ufeff"),
            flags=re.IGNORECASE,
        )
        for review in reviews
    ):
        return (
            f"PR #{pr.get('number')} has no posted Round 1 or Round 2 COMMENT "
            f"review for head {head}. "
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
    events = _events(payload.get("transcriptPath") or payload.get("transcript_path"))
    message = _message(payload, _current_events(payload, events, target))
    status = _handoff_status(message)
    if status in {"blocked", "needs_approved_plan"}:
        return {}
    if status != "completed":
        return {
            "decision": "block",
            "reason": (
                "End with a valid terminal implementation-handoff-json fence "
                "whose status is completed, blocked or needs_approved_plan."
            ),
        }
    local_head = _local_head(cwd)
    if local_head is None:
        return {
            "decision": "block",
            "reason": f"Cannot resolve local HEAD. {POLICY_HINT}",
        }
    expected_account = _authenticated_login(cwd)
    if expected_account is None:
        return {
            "decision": "block",
            "reason": f"Cannot verify the authenticated review publisher. {POLICY_HINT}",
        }
    issue = _posted_comment_review(cwd, local_head, expected_account)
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
