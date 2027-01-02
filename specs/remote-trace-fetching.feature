Feature: Remote trace fetching for judge evaluation
  As a scenario test author testing an agent behind an HTTP endpoint
  I want the scenario to propagate a trace context to my agent and the judge to fetch the resulting traces from LangWatch
  So that criteria about internal behavior (tool calls, writes, retrievals) are judged on real spans, not on the response text

  Background:
    Given a scenario with fetch_remote_traces enabled
    And an agent adapter that forwards the propagation headers to a remote HTTP agent

  @unit
  Scenario: AgentInput carries W3C propagation headers for the current turn
    Given a scenario turn is in progress
    When the agent adapter receives its AgentInput
    Then the input exposes propagation headers containing a traceparent
    And the traceparent trace id equals the trace id stamped on the turn's messages

  @unit
  Scenario: The judge fetches traces for every turn, not only the last
    Given a finished conversation with three turns and three distinct message trace ids
    When the judge issues its verdict
    Then the remote fetcher is asked for all three trace ids

  @unit
  Scenario: Conversation turns never fetch remote traces
    Given the judge is called mid-conversation and decides to continue
    When the decision call completes
    Then no remote trace fetch happens at all

  @unit
  Scenario: A forced verdict settle-waits until the remote trace is complete
    Given the conversation reached its final turn
    And a remote trace becomes available only after two poll rounds
    When the judge issues its verdict
    Then the fetcher polls until every fetched agent span's parent resolves within the fetched and locally collected spans
    And the fetched spans are present in the judge's trace digest

  @unit
  Scenario: Chunked ingestion does not settle on a partial trace
    Given remote spans arrive in chunks spaced more than one poll apart
    And the chunk that contains the trace root span arrives last
    When the judge issues its verdict
    Then the fetcher keeps polling past the partial chunks
    And the verdict sees the spans from the last chunk

  @unit
  Scenario: An incomplete trace at the deadline keeps its spans and gains an error span
    Given a remote trace whose spans reference a parent span that never arrives
    When the judge issues its verdict and the wait deadline expires
    Then the collected spans remain available to the judge
    And the trace digest contains a span named langwatch.span_collection.error marking the trace incomplete

  @unit
  Scenario: A trace containing only the scenario's own spans does not settle
    Given the fetched trace contains only spans already collected locally
    When the judge issues its verdict
    Then the fetcher keeps polling until the timeout
    And the trace digest contains a span named langwatch.span_collection.error

  @unit
  Scenario: The scenario's own spans echoed back do not block settling
    Given the platform echoes back one of the scenario's own spans whose parent span is still open
    And the agent's spans are fully ingested
    When the judge issues its verdict
    Then the trace settles on the first poll

  @unit
  Scenario: A make_verdict decision settles the traces before the verdict
    Given the judge decides mid-conversation that enough information has been collected
    When the verdict call runs
    Then the settle-wait completes before the verdict prompt is built
    And the fetched spans are present in the verdict's trace digest

  @unit
  Scenario: Fetch failure produces a synthetic error span and inconclusive criteria guidance
    Given the remote trace fetch times out
    When the judge issues its verdict
    Then the trace digest contains a span named langwatch.span_collection.error with the failure reason
    And the judge system prompt instructs that trace-dependent criteria must not pass on transcript claims alone

  @unit
  Scenario: A complete trace without the span shows that the call did not happen
    Given remote trace fetching is enabled
    When the judge issues its verdict
    Then the judge system prompt instructs that a call without a span fails its criterion when the trace is complete
    And it ties that to the trace status note, not to the absence of a warning

  @unit
  Scenario: A fractional wait budget does not break the fetch
    Given the settle-wait budget is a fractional number of milliseconds
    When the judge settle-waits for the remote trace
    Then the trace settles normally without a synthetic error span

  @unit
  Scenario: A poll in flight at the deadline still yields the timeout reason
    Given a remote trace that never arrives within the budget
    When the settle-wait deadline expires while a poll is in flight
    Then the synthetic error span reports that no agent spans arrived rather than an aborted fetch

  @unit
  Scenario: A failed poll retries until the deadline instead of failing the trace
    Given the first trace fetch fails and a later fetch returns the complete trace
    When the judge settle-waits for the remote trace
    Then the trace settles normally without a synthetic error span

  @unit
  Scenario: A voluntary inconclusive verdict is terminal when no remote trace ever settled
    Given remote trace fetching is enabled and every trace terminally failed to settle
    When the judge volunteers a verdict and it comes back inconclusive
    Then the verdict is final and the conversation does not continue

  @unit
  Scenario: Spans started by the scenario process never count as remote evidence
    Given the platform echoes back spans the scenario process itself started, including spans whose ancestor chain crosses the still-open turn span and model-call spans that carry no thread id
    When the judge settle-waits for the remote trace
    Then none of the echoed spans count as remote
    And the deadline reason reports that no agent spans arrived

  @unit
  Scenario: A finished scenario releases its traces from the process-span registry
    Given the judge settle-waited for a trace whose local spans never ended or never carried the thread id
    When the scenario run completes and its thread is cleared
    Then the process-span registry no longer holds that trace
    And traces claimed by other threads stay registered

  @unit
  Scenario: The judge may wait once more when the traces are incomplete
    Given the settle-wait ended with an incomplete trace
    When the verdict call runs
    Then a wait_for_traces tool is offered alongside finish_test
    And calling it settle-waits once more under the extension budget
    And a trace that settles during the extra wait loses its synthetic error span

  @unit
  Scenario: The extra wait is available once
    Given the judge already used its wait_for_traces extension
    When the verdict re-enters after the extra wait
    Then the wait_for_traces tool is not offered
    And the verdict call is pinned to finish_test

  @unit
  Scenario: The trace wait budget defaults to 30 seconds
    Given a scenario with fetch_remote_traces enabled and no trace_wait_timeout configured
    When the judge settle-waits for the remote traces
    Then the settle-wait budget is 30 seconds
    And the extension budget defaults to the resolved wait budget

  @unit
  Scenario: A parent-resolved trace settles only after its span set is unchanged for the quiet period
    Given a remote trace whose fetched spans all resolve their parents
    When the judge issues its verdict
    Then the fetcher keeps polling until the span set stays unchanged for the quiet period
    And the trace settles cleanly

  @unit
  Scenario: A leaf span that lands after the parents resolved is fetched before the verdict
    Given a remote trace that gains a leaf tool span one poll after its parents resolved
    When the judge issues its verdict
    Then the late leaf span is present in the judge's trace digest

  @unit
  Scenario: The deadline settles a parent-resolved trace cleanly when the quiet period is still running
    Given a quiet period longer than the wait budget
    When the judge issues its verdict
    Then the trace settles cleanly at the deadline
    And no span collection error span is added

  @unit
  Scenario: The quiet period defaults to seven seconds
    Given a scenario with fetch_remote_traces enabled and no trace_quiet_period configured
    When the judge settle-waits for the remote traces
    Then the settle-wait quiet period is 7 seconds

  @unit
  Scenario: A span exported one batch later still reaches the verdict
    Given a remote trace whose first span resolves its parent at once
    And a second span that lands 5.5 seconds later, one exporter batch behind
    When the judge settle-waits with the default quiet period
    Then the second span is in the judge's trace digest

  @unit
  Scenario: A two second quiet period misses a span exported one batch later
    Given a remote trace whose first span resolves its parent at once
    And a second span that lands 5.5 seconds later, one exporter batch behind
    When the judge settle-waits with a quiet period of 2 seconds
    Then the second span is not in the judge's trace digest

  @unit
  Scenario: A flat trace that settled on the quiet period alone may still be arriving
    Given a remote trace whose spans hang straight off the scenario's spans, with no wrapping agent span
    When the judge issues its verdict
    Then a wait_for_traces tool is offered alongside finish_test
    And the judge is told that spans may still be arriving

  @unit
  Scenario: A trace with a wrapping agent span is complete without the extra wait
    Given a remote trace whose spans sit under one agent request span
    When the judge issues its verdict
    Then the wait_for_traces tool is not offered
    And the judge is not told that spans may still be arriving
    And the judge is told that the trace is complete

  @unit
  Scenario: A flat trace is never called complete
    Given a remote trace with one agent span that has no children
    When the judge issues its verdict
    Then the judge is not told that the trace is complete

  @unit
  Scenario: A flat trace that stays flat after the extra wait is not called complete
    Given a flat remote trace settled on the quiet period alone
    When the judge calls wait_for_traces and no other span arrives
    Then the judge is not told that the trace is complete on the second call

  @unit
  Scenario: The extra wait re-reads a trace that settled on the quiet period alone
    Given a flat remote trace settled on the quiet period alone
    And another span of it arrives afterwards
    When the judge calls wait_for_traces
    Then the new span is in the verdict's trace digest

  @unit
  Scenario: Wait settings come from the LangWatch project when the run sets none
    Given a LangWatch project that recommends a 12 second wait, a 20 second extension and a 9 second quiet period
    And a scenario that sets no trace wait settings
    When the judge settle-waits for the remote traces
    Then it uses the project's recommended wait, extension and quiet period

  @unit
  Scenario: Wait settings fall back to the defaults when LangWatch has no recommendation
    Given a LangWatch endpoint that does not answer the settings request
    And a scenario that sets no trace wait settings
    When the judge settle-waits for the remote traces
    Then it uses a 30 second wait and a 7 second quiet period

  @unit
  Scenario: Wait settings set on the run win over the project's recommendation
    Given a scenario that sets its trace wait and quiet period
    When the judge settle-waits for the remote traces
    Then it uses the run's settings
    And it never asks LangWatch for a recommendation

  @unit
  Scenario: Remote spans deduplicate against locally collected spans
    Given the scenario's own spans were exported to LangWatch and also collected locally
    When remote traces are merged into the judge span collector
    Then spans already collected locally are not added twice
    And scenario infrastructure spans are filtered out

  @unit
  Scenario: Remote fetching is off by default
    Given a scenario without fetch_remote_traces configured
    When the scenario runs
    Then no remote trace fetch happens
    And the judge sees only locally collected spans

  @integration
  Scenario: Remote spans reach the judge prompt through the standard digest
    Given a fake LangWatch trace API returning a trace with a tool span
    When the scenario runs to a verdict with fetch_remote_traces enabled
    Then the judge LLM request contains the tool span inside the opentelemetry_traces section
