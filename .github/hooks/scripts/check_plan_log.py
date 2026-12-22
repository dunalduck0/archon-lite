#!/usr/bin/env python3
"""Protect the append-only plan progress log across unrelated base histories."""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

PLAN = "docs/exec-plans/active/plan.md"
PLAN_HISTORY_EPOCH = "6004ffd222f338aeb936d1ed2d131601ba7fba23"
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


def read_plan_at(revision: str, cwd: Path = Path.cwd()) -> str | None:
    result = subprocess.run(
        ["git", "cat-file", "-e", f"{revision}:{PLAN}"],
        cwd=cwd,
        check=False,
        capture_output=True,
    )
    if result.returncode:
        return None
    return _git(cwd, "cat-file", "blob", f"{revision}:{PLAN}")


def validate_commit_history(
    base: str,
    head: str,
    cwd: Path = Path.cwd(),
    enforcement_start: str | None = None,
) -> None:
    boundary = base
    if enforcement_start is not None:
        result = subprocess.run(
            ["git", "merge-base", "--is-ancestor", enforcement_start, head],
            cwd=cwd,
            check=False,
            capture_output=True,
        )
        if result.returncode == 0:
            base_result = subprocess.run(
                ["git", "merge-base", "--is-ancestor", enforcement_start, base],
                cwd=cwd,
                check=False,
                capture_output=True,
            )
            if base_result.returncode != 0:
                boundary = enforcement_start
    commits = _git(
        cwd,
        "rev-list",
        "--reverse",
        "--topo-order",
        head,
        f"^{boundary}",
    ).splitlines()
    for commit in commits:
        fields = _git(cwd, "rev-list", "--parents", "-n", "1", commit).split()
        parent = fields[1] if len(fields) > 1 else None
        before = read_plan_at(parent, cwd) if parent else None
        after = read_plan_at(commit, cwd)
        if before == after:
            continue
        if after is None:
            raise ValueError(f"{PLAN}: {commit} removes the active plan.")
        try:
            check_plan_log(before, after)
        except ValueError as error:
            raise ValueError(f"{commit}: {error}") from error


def main(argv: list[str]) -> int:
    if not argv:
        print(f"Usage: {Path(__file__)} <base-commit> [head-commit]", file=sys.stderr)
        return 2
    try:
        base = argv[0]
        head = argv[1] if len(argv) > 1 else "HEAD"
        validate_commit_history(
            base,
            head,
            enforcement_start=PLAN_HISTORY_EPOCH,
        )
    except (OSError, RuntimeError, ValueError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
