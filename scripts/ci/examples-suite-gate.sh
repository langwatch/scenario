#!/usr/bin/env bash
# Run the live examples, and tell a used-up budget apart from a broken example.
#
# The suite makes real model calls on one gateway key with a daily budget. Once
# that is used up the gateway answers HTTP 402 `budget_exceeded` and every test
# fails at once. The check stays red either way: every run that reaches this
# script needs the examples to have passed (specs/live-examples-runs.feature).
#
# What differs is what the author reads. A budget outage is named in the log,
# the run summary and a pull request comment (comment-examples-outage.sh). It
# is only called that when EVERY failed test is a budget refusal, which
# classify-examples-failures.py decides from the JUnit report.
#
# Required environment:
#   EXAMPLES_REPORT      path to the JUnit XML the suite writes
# Optional:
#   GH_TOKEN             lets comment-examples-outage.sh write the comment
#   GITHUB_STEP_SUMMARY  written to when set, so the reason survives the log
#
# Usage: examples-suite-gate.sh <command> [args...]
set -uo pipefail

: "${EXAMPLES_REPORT:?}"

if [[ $# -eq 0 ]]; then
  echo "usage: examples-suite-gate.sh <command> [args...]" >&2
  exit 2
fi

output="$(mktemp)"
trap 'rm -f "$output"' EXIT

# The token is for the comment below, so the examples do not get it.
env -u GH_TOKEN -u GITHUB_TOKEN "$@" 2>&1 | tee "$output"
status="${PIPESTATUS[0]}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPORTER="$SCRIPT_DIR/comment-examples-outage.sh"

if [[ "$status" -eq 0 ]]; then
  # An earlier attempt on this same pull request may have left a "the suite did
  # not run" comment. The suite has now run, so that comment is false. It is
  # edited rather than deleted, so the history that there was an outage stays
  # readable, and `update-only` means a clean run never introduces one.
  printf '%s\n' "### Examples suite: ran, and passed

An earlier run on this pull request could not reach the suite because the shared gateway key was over its daily budget. That is no longer true: the suite has since run to completion and passed." |
    bash "$REPORTER" update-only || true
  exit 0
fi

verdict="$(python3 "$SCRIPT_DIR/classify-examples-failures.py" "$EXAMPLES_REPORT")"

case "$verdict" in
  "budget "*) ;;
  "mixed "*)
    echo "::error::The examples suite has failures that are not gateway budget refusals: ${verdict#mixed }. A budget outage does not excuse them."
    exit "$status"
    ;;
  nofailures)
    echo "::error::The examples suite exited ${status} but its report lists no failed test, so nothing here can be attributed to the budget."
    exit "$status"
    ;;
  *)
    echo "::error::Could not read the examples report at ${EXAMPLES_REPORT} (${verdict}), so the budget claim cannot be checked. Treating this as a real failure."
    exit "$status"
    ;;
esac

note="The examples suite could not run: the shared gateway virtual key is over its daily budget (HTTP 402 budget_exceeded). This is a limit on a shared key, not a result about this change."
next="The check stays red because nothing verified the examples. Re-run once the daily budget window resets."

echo "::error::${note} ${next}"
report="### Examples suite: did NOT run, the budget is used up

${note}

${next}"
printf '%s\n' "$report" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
printf '%s\n' "$report" | bash "$REPORTER" post || true
exit "$status"
