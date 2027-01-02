Feature: LangWatch add-on for eve
  As a developer who tests an eve agent with eve evals
  I want a simulated user in my evals and one results page per run
  So that I can test whole conversations and compare runs

  # javascript/src/integrations/eve, imported as @langwatch/scenario/eve.

  Rule: The reporter sends one eval run as one experiment run

    @unit
    Scenario: A finished run becomes one results page
      Given LANGWATCH_API_KEY is set
      When an eval run with passed, failed and skipped evals completes
      Then one experiment run is sent with a row per eval
      And each row has the first user message, the reply, the verdict and the trace id
      And every assertion is an evaluation of its row
      And the link of the results page is printed

    @unit
    Scenario: Runs are tagged as coming from eve
      When an eval run is sent
      Then the run's target carries source "eve" and the Scenario version
      And each request names Scenario and its version in the headers

    @unit
    Scenario: Assertions with the same name stay apart
      Given an eval with assertions named "score", "score" and "score (2)"
      When the run completes
      Then each assertion is sent under a name of its own

    @unit
    Scenario: A long run is sent in batches
      Given an eval run with more than 100 evals
      When the run completes
      Then the rows are sent in batches of one run
      And only the last batch marks the run as finished with the expected counts

    @unit
    Scenario: A self-hosted LangWatch receives the run
      Given LANGWATCH_ENDPOINT is set to a self-hosted address
      When the run completes
      Then every request goes to that address

  Rule: The reporter never fails or slows down the eval run

    @unit
    Scenario: No API key
      Given LANGWATCH_API_KEY is not set
      When the run completes
      Then nothing is sent and one line says how to turn reporting on

    @unit
    Scenario: The plan's experiment limit is reached
      Given LangWatch answers 403 with a message
      When the run completes
      Then the reporter resolves and prints that message in one line

    @unit
    Scenario: LangWatch cannot be reached
      Given LangWatch refuses connections
      When the run completes
      Then the reporter resolves and says the results were not sent

    @unit
    Scenario: A redirect does not take the API key along
      Given LangWatch answers with a redirect
      When the run completes
      Then the redirect is not followed and the reporter says the results were not sent

    @unit
    Scenario: A result the reporter cannot read
      Given an eval result with an unexpected shape
      When the run completes
      Then the reporter resolves and does not blame the network

    @unit
    Scenario: LangWatch does not answer
      Given LangWatch accepts the connection and never answers
      When the run completes
      Then the reporter gives up within its time limit

  Rule: A simulated user talks to the eve agent

    @unit
    Scenario: One eve session holds the whole conversation
      Given a goal that needs more than one message
      When the simulated user talks to the agent
      Then the first message opens the session and later messages continue it
      And every criterion of the judge is a gate of the eval

    @unit
    Scenario: A criterion that did not pass fails the eval
      When the judge finds one criterion failed and one inconclusive
      Then both gates have the score 0

    @unit
    Scenario: The conversation ends without a verdict
      Given the judge gives no verdict after the last message
      When the conversation ends
      Then the gate "conversation finished" has the score 0

    @unit
    Scenario: The judge has its own model
      Given a persona and a judgeModel
      When the simulated user talks to the agent
      Then the user's model gets the persona and the judge uses judgeModel

    @unit
    Scenario: stdout stays free for eve's own report
      When the simulated user talks to the agent
      Then nothing is written to stdout

    @unit
    Scenario: Replies open the agent's own trace
      Given eve reports a trace id for each turn
      When the agent replies
      Then the reply in LangWatch carries that trace id

    @unit
    Scenario: The agent asks for an approval and there is no handler
      When a turn ends with an open approval or question
      Then the eval fails with the question and the name of the option that answers it

    @unit
    Scenario: The agent asks for an approval and the caller has a handler
      Given onInteraction returns an answer
      When a turn ends with an open approval
      Then the session gets the answer and the conversation goes on
      And the call is in the conversation once, with its result

    @unit
    Scenario: What happens after an answer stays in the same trace
      Given eve continues the turn after the answer without naming its trace
      When the agent replies
      Then the approved call and the reply carry the trace id of that turn

    @unit
    Scenario: The judge sees that a call failed
      When a tool call fails or is denied
      Then its result in the conversation is an error with the status of the call

    @unit
    Scenario: The agent never stops asking
      Given onInteraction answers every time
      When the agent still asks after 20 rounds of answers
      Then the eval fails

    @unit
    Scenario: eve's time limit stops the conversation
      When the eval's abort signal fires
      Then the pending model request is aborted and no further message is sent

  Rule: One option keeps eval content out of LangWatch

    @unit
    Scenario: A redacted run
      Given the reporter has redact set to true
      When the run completes
      Then eval ids, scores, verdicts, durations and trace ids are sent
      And no message, reply, criterion, assertion message or error text is sent
      And simulateUser in the same process sends no conversation

    @unit
    Scenario: Two reporters and one asks for redaction
      Given one reporter with redact set to true and a later one without it
      Then simulateUser in the same process sends no conversation
