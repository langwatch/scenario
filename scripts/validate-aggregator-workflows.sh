#!/usr/bin/env bash
# Validates aggregator-pattern workflow shape for python-ci, javascript-ci,
# and docs-ci. See #364. Exit codes: 0 = all pass, 1 = one or more failures.
set -euo pipefail
FAIL=0
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; FAIL=1; }

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# Decides whether a job condition genuinely keeps the job off a draft pull
# request. Searching the condition for the comparison is not enough:
# `needs.changes.outputs.relevant == 'true' || github.event.pull_request.draft
# == false` contains it and still runs the heavy job on a relevant draft. The
# comparison has to be one of the top-level `&&` conjuncts, which is what makes
# it hold whatever the rest of the expression decides. Exit 0 accepts.
DRAFT_GATE_PY="$TMP_DIR/draft_gate.py"
cat > "$DRAFT_GATE_PY" <<'EOF'
import re, sys

# The two spellings of "this pull request is not a draft". Both read as false
# on a push, where `github.event.pull_request` does not exist.
NOT_A_DRAFT = re.compile(
    r"^(?:github\.event\.pull_request\.draft\s*==\s*false"
    r"|!\s*github\.event\.pull_request\.draft)$"
)

condition = sys.argv[1] if len(sys.argv) > 1 else ""
for conjunct in condition.split("&&"):
    if NOT_A_DRAFT.match(conjunct.strip().strip("()").strip()):
        sys.exit(0)
sys.exit(1)
EOF

# check_workflow <file> <name> <inner_job> <aggregator> <filter1> <filter2>
check_workflow() {
  local wf="$1"
  local name="$2"
  local inner_job="$3"
  local aggregator="$4"
  local filter1="$5"
  local filter2="$6"

  echo ""
  echo "=== Validating $wf ==="

  if [ ! -f "$wf" ]; then
    fail "$name: file not found at $wf"
    return
  fi

  echo "--- No top-level paths: filter ---"
  if python3 - "$wf" <<'EOF'
import yaml, sys
with open(sys.argv[1]) as f:
    d = yaml.safe_load(f)
on = d.get('on', d.get(True, {}))
if isinstance(on, dict):
    pr = on.get('pull_request', {})
    push = on.get('push', {})
    if isinstance(pr, dict) and 'paths' in pr:
        print("pull_request has paths filter")
        sys.exit(1)
    if isinstance(push, dict) and 'paths' in push:
        print("push has paths filter")
        sys.exit(1)
EOF
  then pass "$name: no top-level paths: filter"; else fail "$name: top-level paths: filter found"; fi

  echo "--- changes job exists with relevant output ---"
  if python3 - "$wf" <<'EOF'
import yaml, sys
with open(sys.argv[1]) as f:
    d = yaml.safe_load(f)
jobs = d.get('jobs', {})
changes = jobs.get('changes', {})
if not changes:
    print("changes job missing")
    sys.exit(1)
outputs = changes.get('outputs', {})
if 'relevant' not in outputs:
    print("changes job missing relevant output")
    sys.exit(1)
EOF
  then pass "$name: changes job with relevant output"; else fail "$name: changes job or relevant output missing"; fi

  echo "--- $aggregator job with if: always() ---"
  if python3 - "$wf" "$aggregator" <<'EOF'
import yaml, sys
with open(sys.argv[1]) as f:
    d = yaml.safe_load(f)
agg = sys.argv[2]
jobs = d.get('jobs', {})
job = jobs.get(agg, {})
if not job:
    print(f"{agg} job missing")
    sys.exit(1)
cond = job.get('if', '')
if str(cond).strip() != 'always()':
    print(f"if condition is {repr(cond)}, expected always()")
    sys.exit(1)
EOF
  then pass "$name: $aggregator job with if: always()"; else fail "$name: $aggregator job or if: always() missing"; fi

  echo "--- inline jq gate present ---"
  if grep -q 'jq -e' "$wf"; then
    pass "$name: inline jq gate present"
  else
    fail "$name: inline jq gate missing"
  fi

  echo "--- concurrency group keying ---"
  EXPECTED_CONCURRENCY='${{ github.workflow }}-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}'
  if grep -qF "$EXPECTED_CONCURRENCY" "$wf"; then
    pass "$name: concurrency group keyed on event_name + PR number or ref"
  else
    fail "$name: concurrency group does not match expected: $EXPECTED_CONCURRENCY"
  fi

  echo "--- cancel-in-progress: true ---"
  if python3 - "$wf" <<'EOF'
import yaml, sys
with open(sys.argv[1]) as f:
    d = yaml.safe_load(f)
conc = d.get('concurrency', {})
if conc.get('cancel-in-progress') is not True:
    print("cancel-in-progress not true")
    sys.exit(1)
EOF
  then pass "$name: cancel-in-progress: true"; else fail "$name: cancel-in-progress not set to true"; fi

  echo "--- path filters in changes job ---"
  # Membership of the `relevant` list the detect-changes step actually
  # declares, not a substring of the file. An unscoped grep passed on any line
  # that happened to contain the needle: `docs/` is satisfied by the sibling
  # entry '.github/workflows/docs-ci.yml' AND by the build job's
  # cache-dependency-path, so deleting the real filter left this check saying
  # PASS. python-ci escaped only because `python/**` happens to appear nowhere
  # else in its file, which is luck rather than a check. This parses the YAML
  # the way every other check in this script already does.
  if python3 - "$wf" "$filter1" "$filter2" <<'EOF'
import yaml, sys
with open(sys.argv[1]) as f:
    d = yaml.safe_load(f)
wanted = sys.argv[2:]
changes = d.get('jobs', {}).get('changes', {})
declared = None
for step in changes.get('steps', []) or []:
    # Exact reference, not a substring: any action whose name merely contains
    # "detect-changes" could supply a matching `filters` input and satisfy this
    # while the job never uses the local one. That is the same shape of hole
    # this check was written to close, one level up.
    if step.get('uses') == './.github/actions/detect-changes':
        declared = (step.get('with') or {}).get('filters')
        break
if declared is None:
    print("changes job declares no detect-changes step with filters")
    sys.exit(1)
# `filters` is a block scalar carrying its own YAML document.
patterns = (yaml.safe_load(declared) or {}).get('relevant')
if not isinstance(patterns, list):
    print(f"the relevant filter is not a list: {patterns!r}")
    sys.exit(1)
missing = [w for w in wanted if w not in patterns]
if missing:
    print(f"missing from the relevant filter: {missing}; declared: {patterns}")
    sys.exit(1)
EOF
  then pass "$name: path filters ($filter1, $filter2) present"; else fail "$name: path filters missing (expected $filter1 and $filter2)"; fi

  # The two halves of the draft gate, which only work together. The heavy job
  # skips a draft, and `ready_for_review` is what gives it its run once the
  # draft is marked ready. Drop the trigger type and a release-please pull
  # request merges on a run that skipped the suite; drop the condition and every
  # merge to main runs the suite again on a pull request nobody is reviewing.
  # See specs/release-pr-drafts.feature.
  echo "--- $inner_job skips a draft pull request ---"
  local cond
  cond="$(python3 - "$wf" "$inner_job" <<'EOF'
import yaml, sys
with open(sys.argv[1]) as f:
    d = yaml.safe_load(f)
print(str(d.get('jobs', {}).get(sys.argv[2], {}).get('if', '')))
EOF
)"
  if python3 "$DRAFT_GATE_PY" "$cond"
  then pass "$name: $inner_job skips a draft"
  else fail "$name: $inner_job does not gate on the pull request not being a draft: ${cond:-<no if condition>}"; fi

  echo "--- pull_request types include ready_for_review ---"
  if python3 - "$wf" <<'EOF'
import yaml, sys
with open(sys.argv[1]) as f:
    d = yaml.safe_load(f)
on = d.get('on', d.get(True, {}))
pr = on.get('pull_request') if isinstance(on, dict) else None
types = (pr or {}).get('types')
if not isinstance(types, list):
    print("pull_request declares no types, so ready_for_review never fires")
    sys.exit(1)
missing = [t for t in ('opened', 'synchronize', 'reopened', 'ready_for_review') if t not in types]
if missing:
    print(f"missing trigger types: {missing}; declared: {types}")
    sys.exit(1)
EOF
  then pass "$name: pull_request types cover ready_for_review"; else fail "$name: pull_request types miss ready_for_review"; fi

  echo "--- $inner_job needs changes ---"
  if python3 - "$wf" "$inner_job" <<'EOF'
import yaml, sys
with open(sys.argv[1]) as f:
    d = yaml.safe_load(f)
job_name = sys.argv[2]
jobs = d.get('jobs', {})
job = jobs.get(job_name, {})
needs = job.get('needs', [])
if isinstance(needs, str):
    needs = [needs]
if 'changes' not in needs:
    print(f"{job_name}.needs does not include changes: {needs}")
    sys.exit(1)
EOF
  then pass "$name: $inner_job needs changes"; else fail "$name: $inner_job does not need changes"; fi
}

echo ""
echo "=== Validating detect-changes composite action ==="
ACTION="$REPO_ROOT/.github/actions/detect-changes/action.yml"
if [ -f "$ACTION" ]; then
  pass "detect-changes action.yml exists"
else
  fail "detect-changes action.yml missing at $ACTION"
fi

if [ -f "$ACTION" ]; then
  if python3 - "$ACTION" <<'EOF'
import yaml, sys
with open(sys.argv[1]) as f:
    d = yaml.safe_load(f)
outputs = d.get('outputs', {})
if 'relevant' not in outputs:
    print("relevant output missing")
    sys.exit(1)
for bad in ('feature-parity', 'lambda-image'):
    if bad in outputs:
        print(f"unexpected output declared: {bad}")
        sys.exit(1)
EOF
  then pass "detect-changes: only relevant output declared"; else fail "detect-changes: wrong outputs"; fi

  DORNY_SHA="fbd0ab8f3e69293af611ebaee6363fc25e6d187d"
  if grep -q "dorny/paths-filter@$DORNY_SHA" "$ACTION"; then
    pass "detect-changes: dorny/paths-filter pinned to correct SHA"
  else
    fail "detect-changes: dorny/paths-filter SHA mismatch (expected $DORNY_SHA)"
  fi
fi

check_workflow \
  "$REPO_ROOT/.github/workflows/python-ci.yml" \
  "python-ci" \
  "test" \
  "python-complete" \
  "python/**" \
  ".github/workflows/python-ci.yml"

check_workflow \
  "$REPO_ROOT/.github/workflows/javascript-ci.yml" \
  "javascript-ci" \
  "ci-checks" \
  "javascript-complete" \
  "javascript/**" \
  ".github/workflows/javascript-ci.yml"

check_workflow \
  "$REPO_ROOT/.github/workflows/docs-ci.yml" \
  "docs-ci" \
  "build" \
  "docs-complete" \
  "docs/**" \
  ".github/workflows/docs-ci.yml"

# ---------------------------------------------------------------------------
# Release pull requests open as drafts (see specs/release-pr-drafts.feature)
#
# The draft gate above only saves anything if release-please actually opens its
# pull requests as drafts. That setting lives in a strict-JSON config nobody
# reads on the way past, and turning it off is a one-word edit that no test
# would otherwise notice: the suite would simply start running on every merge
# to main again.
# ---------------------------------------------------------------------------
echo ""
echo "=== Validating the draft-gate check itself ==="
# The check above decides whether a condition keeps the heavy job off a draft.
# Its own failure mode is accepting a condition that does not, which would let
# the gate be removed in a rewrite while the validator kept reporting PASS.
echo "--- the draft-gate check, over conditions that do and do not gate ---"
DRAFT_GATE_BAD=0
# <expected: accept|reject> <condition>
check_draft_gate() {
  local got
  if python3 "$DRAFT_GATE_PY" "$2"; then got=accept; else got=reject; fi
  if [ "$got" != "$1" ]; then
    echo "    $got, expected $1, for: ${2:-<empty>}"
    DRAFT_GATE_BAD=1
  fi
}
check_draft_gate accept "needs.changes.outputs.relevant == 'true' && github.event.pull_request.draft == false"
check_draft_gate accept "github.event.pull_request.draft == false"
check_draft_gate accept "needs.changes.outputs.relevant == 'true' && !github.event.pull_request.draft"
check_draft_gate reject "needs.changes.outputs.relevant == 'true' || github.event.pull_request.draft == false"
check_draft_gate reject "needs.changes.outputs.relevant == 'true' && (github.event.pull_request.draft == false || github.event_name == 'push')"
check_draft_gate reject "needs.changes.outputs.relevant == 'true' && github.event.pull_request.draft == true"
check_draft_gate reject "needs.changes.outputs.relevant == 'true'"
check_draft_gate reject ""
if [ "$DRAFT_GATE_BAD" -eq 0 ]; then
  pass "the draft-gate check accepts only a condition that gates on the draft"
else
  fail "the draft-gate check misjudges some condition"
fi

echo ""
echo "=== Validating release-please opens drafts ==="
if python3 - "$REPO_ROOT/.release-please-config.json" <<'EOF'
import json, sys
with open(sys.argv[1]) as f:
    config = json.load(f)
if config.get("draft-pull-request") is not True:
    print(f"draft-pull-request is {config.get('draft-pull-request')!r}, expected True")
    sys.exit(1)
EOF
then pass "release-please: release pull requests open as drafts"
else fail "release-please: release pull requests do not open as drafts"; fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
echo ""
if [ "$FAIL" -eq 0 ]; then
  echo "=== ALL CHECKS PASSED ==="
else
  echo "=== SOME CHECKS FAILED ==="
  exit 1
fi
