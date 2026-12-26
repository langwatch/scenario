Feature: Run a scenario inside a framework that owns OpenTelemetry
  As a developer running scenarios from inside another framework's test runner
  I want Scenario to leave the process-wide OpenTelemetry setup alone
  So that the framework can register its own provider and my run still has real traces

  Background:
    Given a scenario run with the option tracing "private"

  @unit
  Scenario: A private run does not register a global provider
    Given no OpenTelemetry provider is registered
    When the scenario runs
    Then no global tracer provider, context manager or propagator is registered
    And another library can still register its own provider afterwards

  @unit
  Scenario: A private run does not touch the provider that is already there
    Given a global provider registered by another library
    When the scenario runs
    Then no Scenario span reaches that provider
    And no span processor is added to that provider

  @unit
  Scenario: Messages of a private run carry real trace ids
    When the scenario runs for two turns
    Then every message has a valid trace id
    And all of them belong to the one trace of the run

  @unit
  Scenario: A private run joins the trace that is active
    Given a span of another library is active
    When the scenario runs
    Then the run's trace id is the trace id of that span

  @unit
  Scenario: The agent under test receives the trace context of a private run
    When the agent under test is called
    Then its propagation headers hold a traceparent with the run's trace id

  @unit
  Scenario: Model calls of a private run are part of its trace
    When the user simulator calls its model
    Then the model call's span belongs to the run's trace

  @unit
  Scenario: A reply that names its own trace keeps it
    Given an agent that returns a message with the trace id of its own trace
    When the scenario runs
    Then that message keeps the agent's trace id
    And the messages without a trace id get the run's trace id

  @unit
  Scenario: The default does not change
    Given a scenario run without the tracing option
    When the scenario runs
    Then Scenario sets up OpenTelemetry as before

  @unit
  Scenario: An aborted run stops calling models
    Given a scenario run with an abort signal
    When the signal aborts while the user simulator waits for its model
    Then the model request is aborted
    And the run rejects with the reason of the abort as its cause
    And no agent is called after that

  @unit
  Scenario: A run aborted during its last call does not succeed
    Given a scenario run with an abort signal
    When the signal aborts while the last agent answers
    Then the run rejects with the reason of the abort as its cause

  @unit
  Scenario: A run aborted by a script step does not succeed
    Given a script step that aborts the signal and then ends the run as passed
    When the scenario runs
    Then the run rejects with the reason of the abort

  @unit
  Scenario: A signal that already fired starts nothing
    Given an abort signal that already fired
    When a scenario runs with it
    Then the run rejects with the reason of the abort
    And no agent is called

  @unit
  Scenario: Waiting for LangWatch at the end of a run is bounded
    Given LangWatch accepts connections and never answers
    And a scenario run with a report timeout of 200 milliseconds
    When the scenario ends
    Then the run returns its result without waiting for LangWatch any longer

  @unit
  Scenario: A report timeout that is not a wait is refused
    When a scenario runs with a report timeout that is negative or not a number
    Then the run rejects before it calls an agent

  @unit
  Scenario: The wait for LangWatch has a limit that timers can hold
    When a scenario runs with an endless report timeout
    Then the run waits for LangWatch for 2147483647 milliseconds at most
    And an aborted run waits for 5000 milliseconds at most

  @unit
  Scenario: A reply of several messages arrives whole
    Given an agent that answers with a tool call, its result and a text at once
    When the scenario runs
    Then every event has a later timestamp than the one before it
    And the last message snapshot holds the text

  @unit
  Scenario: A private run sends its spans to LangWatch
    Given LANGWATCH_API_KEY is set
    When the run returns
    Then LangWatch has received the spans of the run's trace

  @unit
  Scenario: Private runs at the same time stay apart
    When two private runs with different API keys run in parallel
    Then each key receives the spans of its own run only
