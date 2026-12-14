"""Operation-specific argparse entry point. Parsing never accesses the repository."""
import argparse
import json
import os
import sys

from .manager import manage, query
from .records import text
from .diagnostics import issues_for


class Once(argparse.Action):
    def __call__(self, parser, namespace, values, option_string=None):
        seen = getattr(namespace, "_seen", set())
        if self.dest in seen:
            parser.error(f"duplicate option: {option_string}")
        seen.add(self.dest)
        namespace._seen = seen
        setattr(namespace, self.dest, values if self.nargs != 0 else True)


class Parser(argparse.ArgumentParser):
    def __init__(self, *args, **kwargs):
        kwargs["allow_abbrev"] = False
        super().__init__(*args, **kwargs)


def value(raw):
    try:
        return text(raw, "option")
    except ValueError as error:
        raise argparse.ArgumentTypeError(str(error)) from error


def _common(s, *, confirm=False, machine=False):
    s.add_argument("--cwd", default=os.getcwd(), type=value, action=Once, help="Checkout used to resolve the repository (default process cwd)")
    if confirm:
        s.add_argument("--confirm", nargs=0, default=False, action=Once, help="Execute within existing user-approved scope; preview is not authorization")
    if machine:
        s.add_argument("--json", nargs=0, default=False, action=Once, help="Emit one machine-readable object on stdout")


def parser():
    p = Parser(description="Git worktree lifecycle: create, init, list and remove. Mutations preview by default; --confirm requires prior user approval.")
    sub = p.add_subparsers(dest="action", required=True, parser_class=Parser)

    create = sub.add_parser("create", help="Create a branch and linked worktree without an upstream")
    _common(create, confirm=True, machine=True)
    create.add_argument("--branch", required=True, type=value, action=Once)
    create.add_argument("--base", type=value, action=Once, help="Base ref (default refs/remotes/origin/HEAD resolved to origin/<branch>)")
    create.add_argument("--path", type=value, action=Once, help="Target directory (default <worktree.dir>/<branch with '/' replaced by '-'>)")
    create.add_argument("--task", type=value, action=Once, help="Optional task title to create inside the new worktree")
    create.add_argument("--slug", type=value, action=Once, help="Optional task slug used with --task")

    init = sub.add_parser("init", help="Initialize a manually created linked worktree")
    _common(init, confirm=True, machine=True)
    init.add_argument("--path", type=value, action=Once, help="Existing linked worktree (default current checkout)")

    listing = sub.add_parser("list", help="List worktrees, Git state and active Trellis tasks")
    _common(listing, machine=True)

    remove = sub.add_parser("remove", help="Remove a clean integrated linked worktree without force")
    _common(remove, confirm=True, machine=True)
    target = remove.add_mutually_exclusive_group(required=True)
    target.add_argument("--path", type=value, action=Once, help="Registered worktree directory")
    target.add_argument("--branch", type=value, action=Once, help="Branch checked out in exactly one worktree")
    remove.add_argument("--integrated-into", type=value, action=Once, help="Ref that must contain target HEAD (default origin/<default-branch>)")
    remove.add_argument("--delete-branch", nargs=0, default=False, action=Once, help="Delete the branch with git branch -d after removal")

    cleanup = sub.add_parser("cleanup-legacy", help="Preview or remove obsolete v2 runtime records only")
    _common(cleanup, confirm=True, machine=True)
    return p


def _print_plan(result):
    labels = (
        ("branch", "Branch"),
        ("baseRef", "Base ref"),
        ("baseCommit", "Base commit"),
        ("worktreePath", "Target path"),
        ("mainWorktreePath", "Main worktree"),
        ("upstream", "Current upstream"),
        ("unsetUpstream", "Unset upstream"),
        ("integratedInto", "Integrated into"),
        ("integratedCommit", "Integrated commit"),
        ("deleteBranch", "Delete branch"),
        ("task", "Task"),
        ("slug", "Task slug"),
    )
    for key, label in labels:
        if key in result:
            value = result[key]
            if isinstance(value, bool):
                value = "yes" if value else "no"
            print(f"{label}: {value if value is not None else '(none)'}")
    commands = result.get("postCreate")
    if commands is not None:
        print("Post-create commands:")
        if commands:
            for command in commands:
                print(f"  - {command}")
        else:
            print("  (none)")


def _print_list(result):
    default = result.get("defaultBranch")
    print(f"Default branch: {default or '(unknown)'} ({result.get('defaultRef') or 'unavailable'})")
    for row in result["worktrees"]:
        flags = ["main" if row["main"] else "linked"]
        if row["bare"]:
            flags.append("bare")
        if row["detached"]:
            flags.append("detached")
        clean = "unknown" if row["clean"] is None else "clean" if row["clean"] else "dirty"
        ahead = "?" if row["ahead"] is None else str(row["ahead"])
        behind = "?" if row["behind"] is None else str(row["behind"])
        merged = "unknown" if row["merged"] is None else "yes" if row["merged"] else "no"
        print(f"{row['path']} [{'/'.join(flags)}] branch={row['branch'] or '(detached)'} {clean} ahead={ahead} behind={behind} merged={merged}")
        if row["activeTasks"]:
            for task in row["activeTasks"]:
                print(f"  task: {task['dir']} [{task['status']}] {task['title']}")
        else:
            print("  tasks: (none)")
        if row.get("error"):
            print(f"  error: {row['error']}")


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    machine = "--json" in argv
    try:
        args = vars(parser().parse_args(argv))
        args.pop("_seen", None)
        machine_output = args.pop("json", False)
        result = manage(**args)
        if machine_output:
            print(json.dumps(dict(ok=True, **result), ensure_ascii=False))
        else:
            if args["action"] == "list":
                _print_list(result)
            else:
                print("Removal preview" if result.get("preview") and args["action"] == "remove" else "Creation preview" if result.get("preview") and args["action"] == "create" else "Initialization preview" if result.get("preview") else "Completed")
                _print_plan(result)
                if result.get("paths"):
                    for path in result["paths"]:
                        print(path)
                if result.get("taskOutput"):
                    print(result["taskOutput"])
            print(result["note"])
            if result.get("issues"):
                print(json.dumps(result["issues"], ensure_ascii=False, indent=2))
        return 0
    except SystemExit as error:
        if error.code and machine:
            print(json.dumps(dict(ok=False, error="Invalid CLI arguments; see stderr/help")))
        return error.code
    except Exception as error:
        print(str(error), file=sys.stderr)
        if machine:
            print(json.dumps(dict(ok=False, error=str(error), issues=issues_for(error)), ensure_ascii=False))
        return 1


def query_main():
    # Private host protocol; deliberately absent from user command help.
    p = Parser()
    p.add_argument("--cwd", required=True, type=value, action=Once)
    p.add_argument("--task", type=value, action=Once)
    p.add_argument("--ready", nargs=0, default=False, action=Once)
    p.add_argument("--role", choices=("implement", "check", "research"), action=Once)
    try:
        args = p.parse_args()
        print(json.dumps(dict(ok=True, **query(args.cwd, args.task, args.ready, args.role))))
        return 0
    except Exception as error:
        print(str(error), file=sys.stderr)
        print(json.dumps(dict(ok=False, error=str(error), issues=issues_for(error))))
        return 1
