Feature: Test a voice agent in a call with several people
  As a developer testing a voice agent that joins calls with more than one person
  I want simulated people with their own voices who talk to the agent and to each other
  So that I can check that it answers when asked, stays silent when not, and knows who is who

  Background:
    Given a voice agent
    And user simulators named "Ada" and "Ben" with different voices

  # The people ---------------------------------------------------------------

  @unit
  Scenario: The people of one step are mixed into one stream
    When users() lets Ada speak and then Ben
    Then the agent gets one sound with Ada's voice first and Ben's voice after a short pause

  @unit
  Scenario: Two people talk at the same time
    When Ben's line has after: 0.3
    Then Ben starts 0.3 seconds after Ada started
    And both voices are in the sound where they overlap, without clipping over

  @integration
  Scenario: The judge reads who spoke and when, the agent does not
    When users() lets Ada and Ben speak
    Then the message in the conversation has each name, the times and the words
    And the sound that goes to the agent carries no names
    And the timeline has a start and a stop for each person

  @integration
  Scenario: An adapter with one stream per person gets the voices apart
    Given an adapter with sendVoices()
    When users() lets Ada and Ben speak
    Then sendVoices() gets one sound per person with its name and its start
    And sendAudio() is not called

  @unit
  Scenario: A person who is not in the scenario is an error
    When users() names "Cleo"
    Then the run fails and lists "Ada" and "Ben"

  # Silent or not --------------------------------------------------------------

  @integration
  Scenario: The agent stays silent while people talk to each other
    Given an agent that speaks only when it hears its name
    When users() lets Ada and Ben talk to each other and noAnswer() runs
    Then the check is met
    And the judge reads that the agent stayed silent

  @integration
  Scenario: An agent that speaks up unasked fails the run
    Given an agent that answers everything it hears
    When users() lets Ada and Ben talk to each other and noAnswer() runs
    Then the script goes on, so every check of the call is reported
    And the run fails, also when the judge is content, and says when the agent spoke
    And what the agent said is in the conversation

  @integration
  Scenario: Sound that comes while people still talk counts too
    Given an agent that talks into the pause between Ada and Ben
    When noAnswer() runs
    Then the check is not met

  @integration
  Scenario: The agent answers when asked
    Given an agent that speaks only when it hears its name
    When users() lets Ada ask the agent and answer() runs
    Then the check is met
    And the time from the last word to the answer is in the timeline and in result.latency
    And the judge reads that time

  @integration
  Scenario: An agent that hums along still gets to answer
    Given an agent that hums while Ada asks, and answers a second after her last word
    When answer() runs
    Then both sounds are in the agent's turn

  @integration
  Scenario: An agent that misses its question fails the run
    Given an agent that never speaks
    When users() lets Ada ask the agent and answer({ within: 1 }) runs
    Then the run fails and says that the agent did not answer

  @integration
  Scenario: An agent that left the call is not silent
    Given an agent that ends the call
    When noAnswer() runs
    Then the check is not met and says that the agent left the call

  @integration
  Scenario: Words that the agent cannot hear are an error
    When a second user turn comes before the agent heard the first
    Then the run fails and says which steps to put between them
    And a user turn without sound fails the run too
    And so does a second check of words that were checked already

  @integration
  Scenario: An adapter that replaces call() cannot be checked
    Given an adapter with a call() that does not use the one of VoiceAgentAdapter
    When answer() runs
    Then the run fails and names the adapter

  # Cutting in -----------------------------------------------------------------

  @integration
  Scenario: A named person cuts in on the agent
    When interrupt({ cancel: false, user: "Ben", content: "Hold on" }) runs
    Then the agent hears Ben's voice
    And the conversation says that Ben spoke

  # Adapters -------------------------------------------------------------------

  @integration
  Scenario: An adapter that asks for a reply after each turn cannot stay silent
    Given an adapter with hearsWhileTalking false
    When noAnswer() runs
    Then an UnsupportedCapabilityError names the adapter
    But answer() works

  @integration
  Scenario: A lost connection is not silence
    Given an agent whose connection closes
    When noAnswer() runs
    Then the run fails with the connection's error

  @integration
  Scenario: These steps are for one voice agent
    Given two voice agents in the scenario
    When answer() runs
    Then the run fails and says that the step needs exactly one voice agent
