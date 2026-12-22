#!/usr/bin/env python3
"""Protect the append-only plan progress log across unrelated base histories."""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

PLAN = "docs/exec-plans/active/plan.md"
HEADING = re.compile(r"^ {0,3}##[ \t]+Progress log[ \t]*$")
SECTION = re.compile(r"^ {0,3}#{1,2}(?:[ \t]|$)")


def progress_log(text: str, source: str) -> list[str]:
    lines = text.splitlines()
    starts = [index for index, line in enumerate(lines) if HEADING.match(line)]
    if len(starts) != 1:
        raise ValueError(
            f'{PLAN} ({source}): expected exactly one "## Progress log" heading.'
        )
    start = starts[0]
    end = next(
        (index for index in range(start + 1, len(lines)) if SECTION.match(lines[index])),
        len(lines),
    )
    log = lines[start + 1 : end]
    while log and log[-1] == "":
        log.pop()
    return log


def check_plan_log(base: str | None, current: str) -> None:
    history = [] if base is None else progress_log(base, "base")
    log = progress_log(current, "working tree")
    changed = next(
        (
            index
            for index, line in enumerate(history)
            if index >= len(log) or line != log[index]
        ),
        None,
    )
    if changed is not None:
        raise ValueError(
            f"{PLAN}: Progress log is append-only. Restore line {changed + 1} "
            "below the heading and all other historical lines verbatim; "
            "append new entries at the end."
        )
    first_addition = next((line for line in log[len(history) :] if line), None)
    if first_addition is not None and not first_addition.startswith("- "):
        raise ValueError(
            f'{PLAN}: start a new Progress log entry with "- " instead of '
            "extending the last entry."
        )


def _git(cwd: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", *args],
        cwd=cwd,
        check=False,
        capture_output=True,
        encoding="utf-8",
    )
    if result.returncode:
        detail = result.stderr.strip() or result.stdout.strip()
        raise RuntimeError(detail or f"git {' '.join(args)} failed")
    return result.stdout


def read_plan_history(revision: str, cwd: Path = Path.cwd()) -> str | None:
    _git(cwd, "rev-parse", "--verify", f"{revision}^{{commit}}")
    commits = _git(cwd, "rev-list", revision, "--", PLAN).splitlines()
    for commit in commits:
        if not _git(cwd, "ls-tree", commit, "--", PLAN).strip():
            continue
        return _git(cwd, "cat-file", "blob", f"{commit}:{PLAN}")
    return None


def is_history_prefix(older: str, newer: str) -> bool:
    history = progress_log(older, "candidate base")
    later = progress_log(newer, "feature parent")
    return len(history) <= len(later) and history == later[: len(history)]


def choose_plan_history(base: str | None, feature_parent: str | None) -> str | None:
    if feature_parent is not None and (
        base is None or not is_history_prefix(base, feature_parent)
    ):
        return feature_parent
    return base


def selected_plan_history(base: str, head: str, cwd: Path = Path.cwd()) -> str | None:
    base_history = read_plan_history(base, cwd)
    try:
        parent = _git(cwd, "rev-parse", "--verify", f"{head}^").strip()
    except RuntimeError:
        parent = ""
    feature_parent = read_plan_history(parent, cwd) if parent else None
    return choose_plan_history(base_history, feature_parent)


def main(argv: list[str]) -> int:
    if not argv:
        print(f"Usage: {Path(__file__)} <base-commit> [head-commit]", file=sys.stderr)
        return 2
    try:
        base = argv[0]
        head = argv[1] if len(argv) > 1 else "HEAD"
        history = selected_plan_history(base, head)
        check_plan_log(history, Path(PLAN).read_text(encoding="utf-8"))
    except (OSError, RuntimeError, ValueError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
