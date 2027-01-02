Feature: Recordings as the caller's turns
  As a developer who already has recorded calls
  I want to play them as the caller in a scenario
  So that I test my voice agent on what people really said

  # Python: scenario.audio("question.mp3"). TypeScript: scenario.audio("question.mp3").

  @integration
  Scenario: A recording is a user turn
    Given a scenario with a voice agent and no user simulator
    When the script plays a recording and then lets the agent speak
    Then the agent hears the recording
    And the conversation the judge reads has the caller's turn
    And result.audio has the caller's turn and the agent's turn
    And the response time of the agent is recorded

  @integration
  Scenario: Two recordings in a row
    When the script plays two recordings before the agent speaks
    Then the agent hears both, in order

  @integration
  Scenario: A recording interrupts the agent
    Given an agent turn that runs in the background
    When the script plays a recording
    Then the agent's reply is cancelled where the adapter supports it
    And the timeline has a user_interrupt event

  @integration
  Scenario: A recording with an audio effect
    When the script plays a recording with background noise as its audio effect
    Then the agent hears the recording with the noise

  @unit
  Scenario: interrupt() takes the formats phones record in
    When interrupt() gets a path that ends with .m4a, .opus, .aac or .webm
    Then the file is played and its name is not spoken as text
