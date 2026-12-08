# SPDX-License-Identifier: AGPL-3.0-only
# Derived from @mindfoldhq/trellis 0.6.16 (Mindfold LLC).
# Maintained/adapted for Pi by pi-trellis; see resources/runtime-baseline.json.
"""
Task data access layer.

Single source of truth for loading and iterating task directories.
Replaces scattered task.json parsing across 9+ files.

Provides:
    load_task          — Load a single task by directory path
    iter_active_tasks  — Iterate all non-archived tasks (sorted)
    build_child_index  — Derive {parent: children} from child ``parent`` links
    get_all_statuses   — Get {dir_name: status} map for children progress
"""

from __future__ import annotations

import re
import sys
from collections.abc import Iterator
from pathlib import Path

from .io import describe_json_read_failure, read_json_checked
from .paths import DIR_ARCHIVE, FILE_TASK_JSON, get_repo_root, get_tasks_dir
from .types import TaskInfo
from .task_records import MAX_CHILDREN, read_task_record, task_projection

_ARCHIVE_MONTH = re.compile(r"^\d{4}-\d{2}$")


def _child_dirs(directory: Path) -> list[Path]:
    try:
        return sorted(d for d in directory.iterdir() if d.is_dir())
    except OSError:
        return []


def _candidate_task_dirs(tasks_dir: Path) -> Iterator[Path]:
    """Active task dirs, then archived ones under archive/<YYYY-MM>/."""
    for d in _child_dirs(tasks_dir):
        if d.name != DIR_ARCHIVE:
            yield d
    archive = tasks_dir / DIR_ARCHIVE
    if archive.is_dir():
        for month in _child_dirs(archive):
            if _ARCHIVE_MONTH.match(month.name):
                yield from _child_dirs(month)


def build_child_index(
    tasks_dir: Path,
    repo_root: Path | None = None,
    limit: int | None = MAX_CHILDREN,
) -> dict[str, tuple[str, ...]]:
    """Map each parent dir name to its children, derived from child ``parent`` links.

    The child's ``parent`` field is the only relationship source; a parent's
    stored ``children`` field is ignored. Active and archived children are
    both included so progress does not regress when a child is archived.
    Unreadable records are skipped quietly here; ``load_task`` reports
    active ones. ``limit`` bounds each projected list; pass ``None`` when a
    decision (archive refusal) must see every child.
    """
    root = repo_root or tasks_dir.parent.parent
    links: dict[str, set[str]] = {}
    for task_dir in _candidate_task_dirs(tasks_dir):
        if not (task_dir / FILE_TASK_JSON).is_file():
            continue
        data, _reason = read_task_record(task_dir, root)
        if data is None:
            continue
        parent = task_projection(data)["parent"]
        if parent and parent != task_dir.name:
            links.setdefault(parent, set()).add(task_dir.name)
    return {parent: tuple(sorted(names)[:limit]) for parent, names in links.items()}


def load_task(
    task_dir: Path,
    repo_root: Path | None = None,
    child_index: dict[str, tuple[str, ...]] | None = None,
) -> TaskInfo | None:
    """Load task from a directory containing task.json.

    Args:
        task_dir: Absolute path to the task directory.
        child_index: Optional prebuilt ``build_child_index`` result; built on
            demand when omitted.

    Returns:
        TaskInfo if task.json exists and is valid, None otherwise.

    A directory without task.json is not a task, so it is skipped silently.
    A task.json that exists but cannot be loaded is different: the task
    disappears from `task.py list` and from every context the iterator feeds.
    Callers stay tolerant, but the skip is announced on stderr so a task
    cannot vanish from the workflow with no diagnostic anywhere.
    """
    task_json = task_dir / FILE_TASK_JSON
    if not task_json.is_file():
        return None

    root = repo_root or get_repo_root()
    data, reason = read_task_record(task_dir, root)
    if data is None:
        problem, hint = describe_json_read_failure(task_json, reason)
        print(f"[WARN] Skipping task '{task_dir.name}': {problem}", file=sys.stderr)
        print(f"       {hint}", file=sys.stderr)
        return None

    if child_index is None:
        child_index = build_child_index(get_tasks_dir(root), root)
    view = task_projection(data, child_index.get(task_dir.name, ()))
    return TaskInfo(
        dir_name=task_dir.name,
        directory=task_dir,
        title=view.get("title") or view.get("name") or "unknown",
        status=view.get("status") or "unknown",
        assignee=view.get("assignee") or "",
        priority=view.get("priority") or "P2",
        children=tuple(view["children"]),
        parent=view["parent"],
        package=view["package"],
        raw=data,
    )


def iter_active_tasks(tasks_dir: Path) -> Iterator[TaskInfo]:
    """Iterate all active (non-archived) tasks, sorted by directory name.

    Skips the "archive" directory and directories without valid task.json.

    Args:
        tasks_dir: Path to the tasks directory.

    Yields:
        TaskInfo for each valid task.
    """
    if not tasks_dir.is_dir():
        return

    repo_root = tasks_dir.parent.parent
    child_index = build_child_index(tasks_dir, repo_root)
    for d in sorted(tasks_dir.iterdir()):
        if not d.is_dir() or d.name == DIR_ARCHIVE:
            continue
        info = load_task(d, repo_root, child_index)
        if info is not None:
            yield info


def get_all_statuses(tasks_dir: Path) -> dict[str, str]:
    """Get a {dir_name: status} mapping for all active tasks.

    Useful for computing children progress without loading full TaskInfo.

    Args:
        tasks_dir: Path to the tasks directory.

    Returns:
        Dict mapping directory names to status strings.
    """
    return {t.dir_name: t.status for t in iter_active_tasks(tasks_dir)}


def children_progress(
    children: tuple[str, ...] | list[str],
    all_statuses: dict[str, str],
) -> str:
    """Format children progress string like " [2/3 done]".

    Args:
        children: List of child directory names.
        all_statuses: Status map from get_all_statuses().

    Returns:
        Formatted string, or "" if no children.
    """
    if not children:
        return ""
    # A child missing from active statuses has been archived (cmd_archive
    # sets status=completed before moving the dir). Count it as done so
    # parent progress doesn't regress when children are archived.
    done = sum(
        1 for c in children
        if c not in all_statuses or all_statuses.get(c) in ("completed", "done")
    )
    return f" [{done}/{len(children)} done]"
