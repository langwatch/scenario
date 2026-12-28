Feature: Test how a voice agent reacts when the caller speaks over it
  As a developer testing a voice agent
  I want to speak over the agent without Scenario cancelling the reply
  So that I can assert how fast it stops, that it does not stop for a "yes, yes",
  and that its next answer fits what the caller said

  Background:
    Given a voice agent that is reading a long answer
    And a user simulator with a voice

  # interrupt() without options keeps cancelling through the provider.

  @integration
  Scenario: Only the caller's sound goes out with cancel: false
    Given an adapter with a native cancel
    When interrupt({ cancel: false, content: "Wait" }) runs
    Then the caller's sound is sent
    And the native cancel is not sent

  @integration
  Scenario: The agent hears the cut-in once
    Given an agent that stops and answers the cut-in
    When interrupt({ cancel: false, content: "Which one is in Ghent?" }) and agent() run
    Then the cut-in is sent to the agent once
    And the recording holds the answer after the cut-in

  @integration
  Scenario: An immediate answer is its own turn
    Given an agent that breaks off its reply and answers half a second later
    When interrupt({ cancel: false, content: "Which one is in Ghent?" }) and agent() run
    Then the conversation holds the cut reply, the cut-in and the answer in that order
    And agent() does not wait for a second answer

  @integration
  Scenario: A late answer on an open line is its own turn
    Given an agent on a line that sends silence between its words
    When it answers the cut-in later than responseTailSilence
    Then the conversation holds the cut reply, the cut-in and the answer in that order
    And timeToSilence runs to the end of the cut reply
    And agent() does not wait for a second answer

  @integration
  Scenario: The answer has its own text
    Given a provider that sends the text of each reply on its own event
    When the agent breaks off its reply and answers the cut-in
    Then the answer is not judged with the text of the cut reply

  @integration
  Scenario: A cut-in reaches a reply longer than responseMaxDuration
    Given a reply that arrives faster than it plays and reaches responseMaxDuration
    When interrupt({ cancel: false, after: 1, content: "Wait" }) runs
    Then the cut-in still lands one second into the reply

  @integration
  Scenario: A connection lost during the cut-in is an error
    Given a Pipecat bot that crashes when the caller speaks over it
    When interrupt({ cancel: false, content: "Wait" }) runs
    Then the run fails and says that the connection closed
    And no timeToSilence is reported

  @unit
  Scenario: Line noise is not talking
    Given an adapter that raises speechRms
    When the agent stops and the line sends noise below that limit
    Then timeToSilence ends at the agent's last word

  @integration
  Scenario: An answer before a hang-up is kept
    Given an agent that answers the cut-in and then ends the call
    When interrupt({ cancel: false, content: "Which one is in Ghent?" }) runs
    Then the recording holds the answer after the cut-in

  @integration
  Scenario: The time until the agent falls silent is reported
    Given an agent that stops 0.4 seconds after it hears the caller
    When interrupt({ cancel: false, content: "Stop" }) runs
    Then the user_interrupt event has a timeToSilence of about 0.4 seconds
    And keptTalking is false

  @integration
  Scenario: An agent that talks on through a "yes, yes" is reported as such
    Given an agent that ignores short words
    When interrupt({ cancel: false, content: "Yes, yes" }) runs
    Then keptTalking is true
    And the reply is not marked as cut off
    And interruptResponseTime does not count this cut-in

  @integration
  Scenario: interruptResponseTime is a time and not a place in the recording
    Given an agent that stops 0.4 seconds after it hears the caller
    When interrupt() runs with its defaults
    Then latency.interruptResponseTime is about 0.4 seconds

  @integration
  Scenario: A reply that arrives faster than it plays can still be interrupted
    Given a provider that sends the whole reply at once
    When interrupt({ cancel: false, after: 1, content: "Wait" }) runs
    Then the cut-in lands one second into the reply
    And the recording holds only the part the caller heard
    And the provider's transcript of the whole reply is not used

  @integration
  Scenario: A recorded sound can be the cut-in
    Given a WAV file with a cough
    When interrupt({ cancel: false, content: "cough.wav" }) runs
    Then the timeline has a user_interrupt event and a user segment

  @integration
  Scenario: A cut-in after the reply ended is an error
    Given an agent with a very short reply
    When interrupt({ cancel: false, after: 2, content: "Wait" }) runs
    Then the run fails and says that the agent finished before the cut-in

  @integration
  Scenario: A cut-in that could not be sent is an error
    Given a connection that drops during the reply
    When interrupt({ cancel: false, content: "Wait" }) runs
    Then the run fails with the connection's error
    And the agent's turn ends before the run does

  @integration
  Scenario: A new message after an answered cut-in gets an answer
    Given an agent that breaks off its reply and answers half a second later
    When interrupt({ cancel: false, content: "Wait" }), message() with a user turn and agent() run
    Then the agent hears the new message and answers it

  @integration
  Scenario: A cut-in before the agent's first sound has no reaction
    Given an agent that starts to talk after the wait for its first sound is over
    When interrupt({ cancel: false, waitForSpeechTimeout: 0.1, content: "Wait" }) runs
    Then the cut-in goes out when that wait is over
    And timeToSilence and keptTalking are not set

  @integration
  Scenario: The time counts from the caller's voice when the adapter queues the clip
    Given an adapter with callerSoundPlayed()
    And a clip that starts with half a second of silence
    When interrupt({ cancel: false, content: "clip.wav" }) runs
    Then timeToSilence does not include the silence at the start
    And the next step waits until the whole clip has played

  @integration
  Scenario: A cut-in that finds an agent turn already running is refused
    Given a script with agent({ wait: false })
    When interrupt({ cancel: false, content: "Wait" }) runs after it
    Then the run fails and says that a turn is already running

  @unit
  Scenario: afterWords without a transcript is refused before the agent starts
    Given an adapter without streaming transcripts
    When interrupt({ cancel: false, afterWords: 3, content: "Wait" }) runs
    Then an UnsupportedCapabilityError is thrown and the agent got no sound

  @unit
  Scenario: An adapter that opens and closes the turns is refused
    Given an adapter with hearsWhileTalking false
    When interrupt({ cancel: false, content: "Wait" }) runs
    Then an UnsupportedCapabilityError names the adapter

  @unit
  Scenario: Silence starts after the last sound the listener hears
    Given sound that arrived faster than it plays
    When the agent stops halfway
    Then the time to silence ends where the sound was dropped
    And a pause shorter than the gap does not count as silence

  @unit
  Scenario: A Pipecat bot's clear event ends the sound
    Given a Pipecat bot that sends sound ahead of time
    When it sends a clear event
    Then the sound that did not play yet is dropped
    And sound still waiting in the adapter does not reach the next turn
