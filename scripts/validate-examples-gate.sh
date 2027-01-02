#!/usr/bin/env bash
# Validates the wiring around the examples suite: that one decision picks between
# the live examples and loading them, that the live ones run behind the gate, and
# that every path filter a workflow consumes is one the composite action exposes.
#
# The last is a trap the action documents and nothing enforced. From
# .github/actions/detect-changes/action.yml:
#
#   "every filter key the caller wants to consume must be declared as an
#    outputs.<key> entry below AND echoed into the force step ... silently
#    missing entries land as empty strings."
#
# An empty string is the worst possible value here: `false` and `true` are both
# decisions, empty is a filter that looks wired and answers nothing. This turns
# that comment into a check.
#
# Exit codes: 0 = all pass, 1 = one or more failures.
set -uo pipefail
FAIL=0
CHECKS=0
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

pass() { echo "  PASS: $1"; CHECKS=$((CHECKS + 1)); }
fail() { echo "  FAIL: $1"; FAIL=1; CHECKS=$((CHECKS + 1)); }

echo "=== Every consumed filter key is exposed by detect-changes ==="
while IFS='|' read -r wf key kind; do
  [ -z "$wf" ] && continue
  case "$kind" in
    ok) pass "$wf consumes '$key', which the action declares and forces" ;;
    undeclared) fail "$wf consumes '$key' but action.yml has no outputs.$key, so it is always the empty string" ;;
    unforced) fail "$wf consumes '$key' but the force step never sets it, so it is empty on push/dispatch" ;;
  esac
done < <(python3 - "$REPO_ROOT" <<'PY'
import re, sys, pathlib, yaml

root = pathlib.Path(sys.argv[1])
action_path = root / ".github/actions/detect-changes/action.yml"
action = yaml.safe_load(action_path.read_text())
declared = set(action.get("outputs", {}))
forced = set(
    re.findall(r'echo "([A-Za-z0-9_-]+)=', action_path.read_text())
)

for wf in sorted((root / ".github/workflows").glob("*.yml")):
    text = wf.read_text()
    if "detect-changes" not in text:
        continue
    for key in sorted(set(re.findall(r"steps\.detect\.outputs\.([A-Za-z0-9_-]+)", text))):
        if key not in declared:
            print(f"{wf.name}|{key}|undeclared")
        elif key not in forced:
            print(f"{wf.name}|{key}|unforced")
        else:
            print(f"{wf.name}|{key}|ok")
PY
)

echo ""
echo "=== The examples suite runs behind the budget gate ==="
GATE="scripts/ci/examples-suite-gate.sh"
if [ -x "$REPO_ROOT/$GATE" ]; then
  pass "$GATE exists and is executable"
else
  fail "$GATE is missing or not executable, so every wiring below would fail at run time"
fi

while IFS='|' read -r wf verdict detail; do
  [ -z "$wf" ] && continue
  case "$verdict" in
    ok) pass "$wf: $detail" ;;
    *) fail "$wf: $detail" ;;
  esac
done < <(python3 - "$REPO_ROOT" <<'PY'
import pathlib
import re
import sys

import yaml

root = pathlib.Path(sys.argv[1])
DECIDE = "scripts/ci/decide-live-examples.sh"
# What the decision reads. A missing or misspelt one would answer wrongly.
WIRING = {
    "ACTOR": "${{ github.actor }}",
    "EVENT_NAME": "${{ github.event_name }}",
    "EXAMPLES_CHANGED": "${{ needs.changes.outputs.examples }}",
    "HEAD_REF": "${{ github.head_ref }}",
    "HEAD_REPO": "${{ github.event.pull_request.head.repo.full_name }}",
    "THIS_REPO": "${{ github.repository }}",
}
LIVE, LOAD = "steps.live.outputs.run == 'true'", "steps.live.outputs.run != 'true'"
# The steps and exact commands of each workflow, and its examples folder.
WORKFLOWS = {
    "python-ci.yml": (
        "test",
        "Collect (Examples)",
        'uv run pytest examples/ -v --tb=short --timeout=300 --junitxml="$EXAMPLES_REPORT"',
        "uv run pytest examples/ --collect-only -q",
        "python/examples/**",
    ),
    "javascript-ci.yml": (
        "ci-checks",
        "List (Examples)",
        'pnpm -F vitest-examples test --reporter=junit --outputFile="$EXAMPLES_REPORT"',
        "pnpm -F vitest-examples exec vitest list",
        "javascript/examples/**",
    ),
}

for name, (job, load_name, live_run, load_run, folder) in WORKFLOWS.items():
    jobs = yaml.safe_load((root / ".github/workflows" / name).read_text())["jobs"]
    steps = jobs[job].get("steps") or []
    named = {s.get("name"): s for s in steps}
    decide = next((s for s in steps if s.get("id") == "live"), {})
    live, load = named.get("Test (Examples)", {}), named.get(load_name, {})
    detect = next((s for s in jobs["changes"]["steps"] if s.get("id") == "detect"), {})
    filters = yaml.safe_load((detect.get("with") or {}).get("filters", "")) or {}

    def check(ok, good, bad):
        print(f"{name}|{'ok' if ok else 'bad'}|{good if ok else bad}")

    check(
        decide.get("run") == DECIDE and "if" not in decide and decide.get("env") == WIRING,
        "one unconditional step decides, from the whole event",
        f"the step with id 'live' must run {DECIDE} unconditionally with env {WIRING}",
    )
    check(
        live.get("if") == LIVE and load.get("if") == LOAD,
        "exactly one of the live run and the load runs",
        f"'Test (Examples)' needs if: {LIVE} and '{load_name}' needs if: {LOAD}",
    )
    check(
        live.get("run") == f"../scripts/ci/examples-suite-gate.sh {live_run}"
        and "EXAMPLES_REPORT" in (live.get("env") or {})
        and (live.get("env") or {}).get("GH_TOKEN") == "${{ github.token }}",
        "the live run covers the whole suite, behind the gate",
        f"'Test (Examples)' must set EXAMPLES_REPORT and GH_TOKEN and run the gate with: {live_run}",
    )
    check(
        load.get("run") == load_run and not re.search(r"\bsecrets\.", yaml.safe_dump(load)),
        "the load needs no secrets and calls no model",
        f"'{load_name}' must run '{load_run}' without secrets",
    )
    check(
        not any("continue-on-error" in s for s in (decide, live, load)),
        "none of the three may fail without failing the job",
        "an examples step sets continue-on-error, so a release could go green untested",
    )
    check(
        filters.get("examples") == [folder],
        f"a change to {folder} counts as changing the examples",
        f"the examples filter must be exactly {folder}",
    )
PY
)

echo ""
echo "=== The job running the gate can write to the pull request ==="
# The gate names a budget outage on the pull request. Without this permission
# the comment never appears and nothing goes red, because reporting never fails
# the build.
while IFS='|' read -r wf verdict detail; do
  [ -z "$wf" ] && continue
  case "$verdict" in
    ok) pass "$wf grants pull-requests: write to the job that runs the gate" ;;
    *) fail "$wf: $detail" ;;
  esac
done < <(python3 - "$REPO_ROOT" <<'PYPERM'
import pathlib
import sys

import yaml

root = pathlib.Path(sys.argv[1])


def granted(scope, doc, job):
    """Whether `job` ends up with `scope: write`, workflow default included."""
    for level in (job, doc):
        permissions = level.get("permissions")
        if permissions is None:
            continue
        if permissions == "write-all":
            return True
        if permissions in ("read-all", {}):
            return False
        if isinstance(permissions, dict):
            # A block is exhaustive: a scope it omits is dropped, not inherited.
            return permissions.get(scope) == "write"
    return False


for name in ("python-ci.yml", "javascript-ci.yml"):
    wf = root / ".github/workflows" / name
    doc = yaml.safe_load(wf.read_text())
    running = [
        (job_name, job)
        for job_name, job in doc["jobs"].items()
        for step in (job.get("steps") or [])
        if "examples-suite-gate.sh" in (step.get("run") or "")
    ]
    if not running:
        print(f"{name}|missing|no job runs examples-suite-gate.sh, so this check is scanning nothing")
        continue
    ungranted = [job_name for job_name, job in running if not granted("pull-requests", doc, job)]
    if ungranted:
        print(
            f"{name}|noperm|job '{ungranted[0]}' runs the gate without pull-requests: write, "
            f"so a budget outage is named only inside the Actions UI"
        )
    else:
        print(f"{name}|ok|")
PYPERM
)

echo ""
# A validator that finds nothing to check prints the same closing line as one
# that checked everything.
EXPECTED_MIN=20
if [ "$CHECKS" -lt "$EXPECTED_MIN" ]; then
  echo "  FAIL: ran $CHECKS checks, expected at least $EXPECTED_MIN; this validator is scanning nothing"
  FAIL=1
fi

if [ "$FAIL" -eq 0 ]; then
  echo "All $CHECKS examples-gate wiring checks passed."
else
  echo "examples-gate wiring checks FAILED."
fi
exit "$FAIL"
