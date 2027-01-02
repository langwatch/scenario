Feature: The live examples run once per release, not on every change
  As a maintainer of this repository
  I want the live examples to run only when their result decides something
  So that the daily limit of the shared model key is still there for a release

  The examples of both SDKs call real models on one shared gateway key with a
  daily limit. `scripts/ci/decide-live-examples.sh` decides for `python-ci` and
  `javascript-ci` whether a run executes them. Every other run loads the example
  files without secrets, which catches a broken import but calls no model.

  Background:
    Given the workflows `python-ci` and `javascript-ci`
    And each one runs its heavy job only when its own language changed

  @unit
  Scenario: A release pull request runs the live examples
    Given a release-please pull request of that language, ready for review
    When its workflow runs
    Then the live examples run, whoever started the run

  @unit
  Scenario: A run started by hand runs the live examples
    When a maintainer starts the workflow by hand
    Then the live examples run

  @unit
  Scenario: A pull request that changes the examples runs them
    Given a pull request from this repository that changes the examples folder of that language
    When its workflow runs
    Then the live examples run, since nothing else would run the changed example

  @unit
  Scenario Outline: Any other run only loads the examples
    When the workflow runs for <run>
    Then the live examples do not run
    And the example files are loaded without secrets
    And the job summary says the live examples did not run, and why

    Examples:
      | run                                                   |
      | a push to main                                        |
      | a pull request that leaves the examples alone         |
      | a pull request from a fork                            |
      | a Dependabot pull request                             |
      | a fork whose branch is named like a release           |

  @unit
  Scenario: A missing answer about the changed files stops the job
    Given the workflow does not say whether the examples changed
    When the decision is made for an ordinary pull request
    Then the job fails instead of skipping the examples

  @unit
  Scenario: A used-up budget keeps the check red
    Given a run that executes the live examples
    When every failed example was refused because the daily budget is used up
    Then the check is red
    And the log, the job summary and a pull request comment name the budget as the cause

  @unit
  Scenario: A broken example is never blamed on the budget
    Given a run that executes the live examples
    When at least one example failed for another reason
    Then the check is red and the log names that example
