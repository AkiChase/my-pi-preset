#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Derived from @mindfoldhq/trellis 0.6.16 (Mindfold LLC).
# Maintained/adapted for Pi by pi-trellis; see resources/runtime-baseline.json.
"""
Developer management utilities.

Provides:
    init_developer     - Initialize developer
    ensure_developer   - Ensure developer is initialized (exit if not)
    show_developer_info - Show developer information
"""

from __future__ import annotations

import sys
from pathlib import Path

from .paths import (
    DEVELOPER_HINT,
    DIR_WORKFLOW,
    DIR_TASKS,
    FILE_DEVELOPER,
    get_repo_root,
    get_developer,
    check_developer,
)
from .task_records import safe_segment


# =============================================================================
# Developer Initialization
# =============================================================================

def developer_skeleton(name: str, today: str, initialized_at: str) -> dict[str, str]:
    """Pure initial identity bytes; never binds a session or runs hooks."""
    if not safe_segment(name) or name != name.strip():
        raise ValueError("Developer must be a safe single directory segment")
    return {".developer": f"name={name}\ninitialized_at={initialized_at}\n"}


def init_developer(name: str, repo_root: Path | None = None) -> bool:
    """Initialize only the local developer identity file."""
    if not safe_segment(name):
        print("Error: developer must be a safe single directory segment", file=sys.stderr)
        return False
    name = name.strip()
    if repo_root is None:
        repo_root = get_repo_root()
    existing = get_developer(repo_root)
    if existing:
        print(f"Effective developer: {existing}")
        if existing != name:
            print(f"Error: Requested {name}; existing identity preserved", file=sys.stderr)
            return False
        return True
    dev_file = repo_root / DIR_WORKFLOW / FILE_DEVELOPER
    if dev_file.exists() or dev_file.is_symlink():
        print("Error: Existing developer file preserved; inspect identity", file=sys.stderr)
        return False
    from datetime import datetime
    try:
        with dev_file.open("x", encoding="utf-8") as stream:
            stream.write(f"name={name}\ninitialized_at={datetime.now().isoformat()}\n")
    except OSError as error:
        print(f"Error: Identity not published: {error}", file=sys.stderr)
        return False
    effective = get_developer(repo_root)
    if effective != name:
        print(f"Error: Effective developer differs: {effective}", file=sys.stderr)
        return False
    print(f"Developer initialized: {name}")
    print(f"  .developer file: {dev_file}")
    return True


def ensure_developer(repo_root: Path | None = None) -> None:
    """Ensure developer is initialized, exit if not.

    Args:
        repo_root: Repository root path. Defaults to auto-detected.
    """
    if repo_root is None:
        repo_root = get_repo_root()

    if not check_developer(repo_root):
        print("Error: Developer not initialized.", file=sys.stderr)
        print(f"Run: python3 ./{DIR_WORKFLOW}/scripts/init_developer.py <your-name>", file=sys.stderr)
        print(DEVELOPER_HINT, file=sys.stderr)
        sys.exit(1)


def show_developer_info(repo_root: Path | None = None) -> None:
    """Show developer information.

    Args:
        repo_root: Repository root path. Defaults to auto-detected.
    """
    if repo_root is None:
        repo_root = get_repo_root()

    developer = get_developer(repo_root)

    if not developer:
        print("Developer: (not initialized)")
    else:
        print(f"Developer: {developer}")
        print(f"Tasks: {DIR_WORKFLOW}/{DIR_TASKS}/")


# =============================================================================
# Main Entry (for testing)
# =============================================================================

if __name__ == "__main__":
    show_developer_info()
