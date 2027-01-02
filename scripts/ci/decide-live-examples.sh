#!/usr/bin/env bash
# Decide whether this run executes the live examples, and say so when not.
# They call real models on one shared key with a daily limit, so they run only
# for a release, by hand, or when a pull request changes the examples.
# Writes run=true|false to GITHUB_OUTPUT. See specs/live-examples-runs.feature.
set -euo pipefail

: "${EVENT_NAME:?}" "${THIS_REPO:?}" "${GITHUB_OUTPUT:?}"

decide() {
  echo "run=$1" >>"$GITHUB_OUTPUT"
  if [[ "$1" == "true" ]]; then
    echo "Live examples: running, because $2."
    exit 0
  fi
  echo "::notice::The live examples did NOT run, because $2."
  {
    echo "### Live examples: did NOT run"
    echo ""
    echo "Reason: $2."
    echo ""
    echo "The example files were only loaded, without calling a model. This run says nothing about whether the examples pass."
  } >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
}

case "$EVENT_NAME" in
  workflow_dispatch) decide true "the run was started by hand" ;;
  pull_request) ;;
  *) decide false "they run only for a release pull request, by hand, or on a pull request that changes the examples" ;;
esac

if [[ "${HEAD_REPO:-}" != "$THIS_REPO" ]]; then
  decide false "a pull request from a fork cannot read the keys"
fi

# Before the Dependabot rule: a release without keys must fail, not skip.
if [[ "${HEAD_REF:-}" == release-please--* ]]; then
  decide true "this is a release pull request"
fi

# An empty value is a wiring mistake, and would read as "nothing changed".
case "${EXAMPLES_CHANGED:-}" in
  true | false) ;;
  *)
    echo "::error::EXAMPLES_CHANGED must be 'true' or 'false', got '${EXAMPLES_CHANGED:-}'."
    exit 2
    ;;
esac

if [[ "$EXAMPLES_CHANGED" == "false" ]]; then
  decide false "this pull request does not change the examples"
fi
if [[ "${ACTOR:-}" == "dependabot[bot]" ]]; then
  decide false "a Dependabot run cannot read the keys"
fi
decide true "this pull request changes the examples"
