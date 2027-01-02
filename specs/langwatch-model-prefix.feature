Feature: A langwatch/ model id judges with only a LangWatch API key
  As a scenario test author
  I want to name LangWatch Judge (preview) as the judge's model with one id
  So that my scenarios are judged by LangWatch's model without a provider key or extra config

  # LangWatch Judge (preview) answers the judge's own tool calls on the LangWatch app at
  # <LANGWATCH_ENDPOINT>/api/judge-preview/v1/chat/completions, the address LangWatch's own
  # scenario runs use. The AI gateway's /v1/chat/completions is not used: on LangWatch models it
  # answers only a JSON schema and refuses tools, and the judge asks for tool calls.
  # The model judges only: the user simulator and the red-team attacker write plain text, which no
  # LangWatch model answers. The code default stays the author's own model.

  Background:
    Given LANGWATCH_API_KEY is set

  @unit
  Scenario: The judge on langwatch/judge-preview calls LangWatch with the LangWatch key
    Given LANGWATCH_ENDPOINT is "https://langwatch.example.com/"
    When a judge is created with the model "langwatch/judge-preview"
    Then its calls go to "https://langwatch.example.com/api/judge-preview/v1" as an OpenAI chat model
    And they carry the LangWatch API key

  @unit
  Scenario: Without LANGWATCH_ENDPOINT the judge calls LangWatch Cloud
    Given LANGWATCH_ENDPOINT is not set
    When a judge is created with the model "langwatch/judge-preview"
    Then its calls go to "https://app.langwatch.ai/api/judge-preview/v1"

  @unit
  Scenario: The project id travels with the call when it is set
    Given LANGWATCH_PROJECT_ID is "project_123"
    When a judge is created with the model "langwatch/judge-preview"
    Then its calls carry the header "X-Project-Id" with "project_123"

  @unit
  Scenario: The judge sends the whole transcript to LangWatch Judge (preview)
    When a judge is created with the model "langwatch/judge-preview", with or without a token threshold
    Then it never switches to the outline with discovery tools, which LangWatch Judge (preview) does not call

  @unit
  Scenario: A default model's provider settings never reach LangWatch
    Given the default model is a ModelConfig with its own provider headers and settings
    When a judge is created with the model "langwatch/judge-preview"
    Then its calls carry none of the default model's address, key, headers or provider settings, only the LangWatch key
    And only the judge's own temperature and token limit apply, never the default model's

  @unit
  Scenario: A langwatch/ model without a LangWatch API key fails before any call
    Given LANGWATCH_API_KEY is not set
    When a judge is created with the model "langwatch/judge-preview"
    Then it fails with a message naming LANGWATCH_API_KEY

  @unit
  Scenario: A judge given its own key or address for a langwatch/ model fails before any call
    When a judge is created with the model "langwatch/judge-preview" and its own api_key or api_base
    Then it fails with a message saying the key comes from LANGWATCH_API_KEY and the address from LANGWATCH_ENDPOINT

  @unit
  Scenario: Another langwatch/ model fails before any call and names the judge model
    When a judge is created with the model "langwatch/evals-preview"
    Then it fails with a message naming "langwatch/judge-preview" as the model the judge takes

  @unit
  Scenario: The user simulator refuses a langwatch/ model before any call
    When a user simulator is created with the model "langwatch/judge-preview"
    Then it fails with a message saying LangWatch models answer in a JSON schema, and to use its own model for the simulator

  @unit
  Scenario: The red-team agent refuses a langwatch/ model before any call
    When a red-team agent is created with "langwatch/judge-preview" as its model or its metaprompt model
    Then it fails with a message saying LangWatch models only judge

  @unit
  Scenario: Without a configured model the default is unchanged
    Given no model is configured anywhere
    When a judge is created
    Then it asks for a model to be configured, as before
