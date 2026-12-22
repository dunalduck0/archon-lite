#!/usr/bin/env python3
"""Print the approved digest for the repository design manifest."""

from __future__ import annotations

import hashlib
import sys
from pathlib import Path


def design_manifest_digest(root: Path) -> str:
    manifest = hashlib.sha256()
    for path in sorted((root / "docs/design-docs").glob("*.md")):
        relative = path.relative_to(root).as_posix().encode("utf-8")
        manifest.update(relative)
        manifest.update(b"\0")
        manifest.update(path.read_bytes())
        manifest.update(b"\0")
    return f"sha256:{manifest.hexdigest()}"


def main() -> int:
    try:
        root = Path(__file__).resolve().parents[3]
        print(design_manifest_digest(root))
    except OSError as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
