Feature: Models made for AI SDK 7
  As a developer whose project uses AI SDK 7
  I want to pass my models to Scenario's agents
  So that I do not need a second, older provider package for my tests

  # Scenario calls models through AI SDK 6. AI SDK 7 providers make models of
  # specification v4, which AI SDK 6 refuses, so Scenario translates the call.

  @unit
  Scenario: The user simulator talks through an AI SDK 7 model
    Given a model from an AI SDK 7 provider
    When the user simulator writes a message
    Then the message is the model's text

  @unit
  Scenario: The judge decides through an AI SDK 7 model
    Given a model from an AI SDK 7 provider
    When the judge gives its verdict with a tool call
    Then the scenario ends with that verdict

  @unit
  Scenario: Files in the conversation reach an AI SDK 7 model
    Given a conversation with an image as bytes and an image as a URL
    When the model is called
    Then the model receives both in the form AI SDK 7 uses

  @unit
  Scenario: Files returned by a tool reach an AI SDK 7 model
    Given a tool result that holds text and an image
    When the model is called
    Then the model receives the image in the form AI SDK 7 uses

  @unit
  Scenario: Models of AI SDK 5 and 6 are passed on unchanged
    Given a model of specification v3 or v2, or a model id
    When Scenario prepares it for a call
    Then it is the same value
