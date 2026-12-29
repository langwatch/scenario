@integration
Feature: Event delivery reliability
  As a scenario test author
  I want the SCENARIO_RUN_FINISHED event to reach LangWatch on every run exit
  So that failed runs never show as stuck or missing in the UI

  Background:
    Given a scenario with a configured event reporter

  @integration
  Scenario: Finished event is posted when a script assertion fails
    Given a script step that raises an assertion error
    When the scenario runs with arun and fails
    Then the assertion error propagates to the caller
    And a SCENARIO_RUN_FINISHED event with status "ERROR" is posted exactly once

  @integration
  Scenario: Finished event is still posted exactly once when building it fails
    Given a script step that raises an assertion error
    And the first attempt to build the finished event raises an exception
    When the scenario runs with arun and fails
    Then the original assertion error propagates to the caller
    And a SCENARIO_RUN_FINISHED event is posted exactly once

  @integration
  Scenario: Finished event is posted on the threaded run path
    Given a script step that raises an assertion error
    When the scenario runs with the threaded run entry point
    Then the assertion error propagates to the caller
    And a SCENARIO_RUN_FINISHED event reaches the reporter before run returns

  @integration
  Scenario: Finished event is posted when the run-started event fails to emit
    Given the first attempt to emit the run started event raises an exception
    When the scenario runs with arun and fails
    Then the emit error propagates to the caller
    And a SCENARIO_RUN_FINISHED event is posted exactly once

  @integration
  Scenario: Finished event is posted when the setup before the run fails
    Given voice connect or modality resolution raises before the run starts
    When the scenario runs with arun
    Then the setup error propagates to the caller
    And a SCENARIO_RUN_FINISHED event with status "ERROR" is posted exactly once

  @integration
  Scenario: An accepted event with a body that is not JSON is never re-posted
    Given an event endpoint that answers 2xx with an empty body
    When an event is published to the event bus
    Then the event is reported as delivered and posted only once

  @integration
  Scenario: A failure log never carries the audio bytes of an event
    Given an event whose message holds an inline base64 audio payload
    And an event endpoint that fails
    When the event is posted
    Then the failure log holds a placeholder instead of the audio bytes

  @integration
  Scenario: Transient transport failures are retried
    Given an event endpoint that fails twice and then succeeds
    When an event is published to the event bus
    Then the event is delivered on the third attempt

  @integration
  Scenario: A permanently failing endpoint never fails the scenario run
    Given an event endpoint that always fails
    When an event is published to the event bus and the bus drains
    Then the event is dropped after the retry limit and counted as one event not stored
    And the drain returns without raising

  @integration
  Scenario: Drain never deadlocks when the worker exits as an event is enqueued
    Given the event stream completes while an event is being enqueued
    When the bus drains
    Then the drain returns and the event is delivered

  @integration
  Scenario: A drain deadline never leaves the finished event queued with no worker
    Given an event endpoint that answers the run started event only after the drain deadline
    And the run finished event is queued behind it
    When the bus drains and the caller is released at the deadline
    Then the worker delivers the finished event before it exits
    And no event is left on the queue

  @integration
  Scenario: A drained bus can be reused
    Given a bus that already delivered an event and drained
    When a new event stream is subscribed and a second event is published
    Then the second event is delivered after the second drain

  @integration
  Scenario: A run whose every event is refused says so once at its end
    Given an event endpoint that refuses every event with a reason
    When a scenario run's events are published and the bus drains
    Then one line says LangWatch stored none of the run's events, so the run is not in LangWatch
    And the line gives the server's reason
    And each refusal on its own is logged only at debug level

  @integration
  Scenario: A run with some events refused says how many at its end
    Given an event endpoint that refuses some of a run's events
    When the run's events are published and the bus drains
    Then one line says how many of the run's events LangWatch did not store, and why

  @integration
  Scenario: A run whose every event is stored prints nothing extra
    Given an event endpoint that stores every event
    When a scenario run's events are published and the bus drains
    Then no line about events not stored is written

  @integration
  Scenario: A drain that gives up says only what it knows, and a later refusal shows on its own
    Given an event endpoint that answers only after the drain deadline
    When the bus drains and gives up waiting
    Then the line counts only the events refused so far and does not say the run is not in LangWatch
    And a refusal that arrives later is logged on its own, never counted in the next run

  @integration
  Scenario: Two runs on one bus are counted apart
    Given two scenario runs that share one event bus
    When one run's events are refused and the other's are stored
    Then only the refused run gets a line

  @integration
  Scenario: A passing run under pytest shows the line in its report
    Given a passing scenario run under pytest whose events are all refused
    When pytest prints the scenario report at the end
    Then the report shows the line once, after the transcripts
