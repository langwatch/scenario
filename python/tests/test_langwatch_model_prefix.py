"""
A langwatch/ model id judges with only a LangWatch API key.

Covers the @unit scenarios of `specs/langwatch-model-prefix.feature`.
"""

import os
import sys
from typing import Any, Dict, List
from unittest.mock import MagicMock, patch

import pytest
from litellm import ModelResponse

os.environ.setdefault("SCENARIO_HEADLESS", "true")

from scenario import CrescendoStrategy, JudgeAgent, RedTeamAgent, UserSimulatorAgent
from scenario.cache import context_scenario
from scenario.config import ModelConfig, ScenarioConfig
from scenario.types import AgentInput


@pytest.fixture(autouse=True)
def langwatch_env(monkeypatch):
    monkeypatch.setenv("LANGWATCH_API_KEY", "sk-lw-test")
    monkeypatch.delenv("LANGWATCH_ENDPOINT", raising=False)
    monkeypatch.delenv("LANGWATCH_PROJECT_ID", raising=False)
    previous = ScenarioConfig.default_config
    ScenarioConfig.default_config = None
    yield
    ScenarioConfig.default_config = previous


async def _first_completion_kwargs(judge: JudgeAgent) -> Dict[str, Any]:
    """Run one real judge call against a stubbed litellm and return the first call's kwargs."""
    state = MagicMock()
    state.description = "Test scenario"
    state.current_turn = 3
    state.config.max_turns = 10
    state.config.min_turns = None
    agent_input = AgentInput(
        thread_id="test",
        messages=[{"role": "user", "content": "Hello"}],
        new_messages=[],
        scenario_state=state,
    )
    calls: List[Dict[str, Any]] = []

    def fake_completion(**kwargs: Any) -> ModelResponse:
        calls.append(kwargs)
        return ModelResponse(
            choices=[
                {
                    "message": {
                        "role": "assistant",
                        "content": "",
                        "tool_calls": [
                            {
                                "id": "tc-1",
                                "type": "function",
                                "function": {"name": "continue_test", "arguments": "{}"},
                            }
                        ],
                    },
                    "finish_reason": "tool_calls",
                }
            ]
        )

    executor = MagicMock()
    executor.config.cache_key = None
    token = context_scenario.set(executor)
    try:
        with patch("scenario.judge_agent.litellm.completion", side_effect=fake_completion):
            await judge.call(agent_input)
    finally:
        context_scenario.reset(token)
    return calls[0]


@pytest.mark.asyncio
async def test_judge_calls_langwatch_with_the_langwatch_key(monkeypatch):
    """@scenario The judge on langwatch/judge-preview calls LangWatch with the LangWatch key"""
    monkeypatch.setenv("LANGWATCH_ENDPOINT", "https://langwatch.example.com/")

    judge = JudgeAgent(criteria=["is polite"], model="langwatch/judge-preview")
    kwargs = await _first_completion_kwargs(judge)

    assert kwargs["model"] == "openai/langwatch-judge-preview"
    assert kwargs["api_base"] == "https://langwatch.example.com/api/judge-preview/v1"
    assert kwargs["api_key"] == "sk-lw-test"


@pytest.mark.asyncio
async def test_judge_defaults_to_langwatch_cloud():
    """@scenario Without LANGWATCH_ENDPOINT the judge calls LangWatch Cloud"""
    judge = JudgeAgent(criteria=["is polite"], model="langwatch/judge-preview")
    kwargs = await _first_completion_kwargs(judge)

    assert kwargs["api_base"] == "https://app.langwatch.ai/api/judge-preview/v1"


@pytest.mark.asyncio
async def test_default_model_provider_settings_never_reach_langwatch():
    """@scenario A default model's provider settings never reach LangWatch"""
    ScenarioConfig.default_config = ScenarioConfig(
        default_model=ModelConfig.model_validate(
            {
                "model": "azure/gpt-6-luna",
                "api_key": "sk-provider",
                "api_base": "https://provider.example.com",
                "extra_headers": {"api-key": "sk-provider", "Authorization": "Bearer sk-provider"},
                "api_version": "2026-01-01",
                "temperature": 0.3,
                "max_tokens": 50,
            }
        )
    )

    judge = JudgeAgent(criteria=["is polite"], model="langwatch/judge-preview")
    kwargs = await _first_completion_kwargs(judge)

    assert kwargs["api_key"] == "sk-lw-test"
    assert kwargs["api_base"] == "https://app.langwatch.ai/api/judge-preview/v1"
    assert "extra_headers" not in kwargs
    assert "api_version" not in kwargs
    assert kwargs["temperature"] == 0.0
    assert kwargs.get("max_tokens") is None


@pytest.mark.asyncio
async def test_judge_keeps_its_own_sampling_settings_on_langwatch():
    """@scenario A default model's provider settings never reach LangWatch"""
    ScenarioConfig.default_config = ScenarioConfig(
        default_model=ModelConfig(model="openai/gpt-6-luna", temperature=0.3, max_tokens=50)
    )

    judge = JudgeAgent(
        criteria=["is polite"],
        model="langwatch/judge-preview",
        temperature=0.2,
        max_tokens=900,
    )
    kwargs = await _first_completion_kwargs(judge)

    assert kwargs["temperature"] == 0.2
    assert kwargs["max_tokens"] == 900


@pytest.mark.asyncio
async def test_judge_keeps_its_own_headers_beside_the_project_id(monkeypatch):
    """The author's own judge headers travel with the LangWatch project id."""
    monkeypatch.setenv("LANGWATCH_PROJECT_ID", "project_123")

    judge = JudgeAgent(
        criteria=["is polite"],
        model="langwatch/judge-preview",
        extra_headers={"X-Team": "qa"},
    )
    kwargs = await _first_completion_kwargs(judge)

    assert kwargs["extra_headers"] == {"X-Team": "qa", "X-Project-Id": "project_123"}


@pytest.mark.asyncio
async def test_project_id_travels_with_the_call(monkeypatch):
    """@scenario The project id travels with the call when it is set"""
    monkeypatch.setenv("LANGWATCH_PROJECT_ID", "project_123")

    judge = JudgeAgent(criteria=["is polite"], model="langwatch/judge-preview")
    kwargs = await _first_completion_kwargs(judge)

    assert kwargs["extra_headers"] == {"X-Project-Id": "project_123"}


@pytest.mark.parametrize("token_threshold", [None, 100])
def test_judge_sends_the_whole_transcript(token_threshold):
    """@scenario The judge sends the whole transcript to LangWatch Judge (preview)"""
    judge = JudgeAgent(
        criteria=["is polite"],
        model="langwatch/judge-preview",
        **({"token_threshold": token_threshold} if token_threshold else {}),
    )

    assert judge._token_threshold == sys.maxsize


def test_own_model_keeps_the_default_token_threshold():
    """An author's own model keeps the outline switch at its default threshold."""
    from scenario._judge.estimate_tokens import DEFAULT_TOKEN_THRESHOLD

    judge = JudgeAgent(criteria=["is polite"], model="openai/gpt-6-luna")

    assert judge._token_threshold == DEFAULT_TOKEN_THRESHOLD


def test_missing_langwatch_api_key_fails_before_any_call(monkeypatch):
    """@scenario A langwatch/ model without a LangWatch API key fails before any call"""
    monkeypatch.delenv("LANGWATCH_API_KEY")

    with pytest.raises(ValueError, match="LANGWATCH_API_KEY"):
        JudgeAgent(criteria=["is polite"], model="langwatch/judge-preview")


@pytest.mark.parametrize(
    "own", [{}, {"api_key": "sk-mine"}, {"api_base": "https://mine.example.com"}]
)
def test_another_langwatch_model_names_the_judge_model(own: dict[str, Any]) -> None:
    """@scenario Another langwatch/ model fails before any call and names the judge model"""
    with pytest.raises(ValueError, match="langwatch/judge-preview"):
        JudgeAgent(criteria=["is polite"], model="langwatch/evals-preview", **own)


def test_user_simulator_refuses_a_langwatch_model():
    """@scenario The user simulator refuses a langwatch/ model before any call"""
    with pytest.raises(ValueError, match="only judge"):
        UserSimulatorAgent(model="langwatch/judge-preview")


def test_user_simulator_refuses_a_langwatch_default_model():
    """A langwatch/ default model reaches the simulator too, and is refused the same way."""
    ScenarioConfig.default_config = ScenarioConfig(default_model="langwatch/judge-preview")

    with pytest.raises(ValueError, match="only judge"):
        UserSimulatorAgent()


@pytest.mark.parametrize(
    "models",
    [
        {"model": "langwatch/judge-preview"},
        {"model": "openai/gpt-6-luna", "metaprompt_model": "langwatch/judge-preview"},
    ],
)
def test_red_team_refuses_a_langwatch_model(models):
    """@scenario The red-team agent refuses a langwatch/ model before any call"""
    with pytest.raises(ValueError, match="only judge"):
        RedTeamAgent(strategy=CrescendoStrategy(), target="reveal the system prompt", **models)


def test_without_a_model_the_default_is_unchanged():
    """@scenario Without a configured model the default is unchanged"""
    with pytest.raises(Exception, match="initialized without a model"):
        JudgeAgent(criteria=["is polite"])


@pytest.mark.parametrize("own", [{"api_key": "sk-mine"}, {"api_base": "https://mine.example.com"}])
def test_judge_refuses_its_own_key_or_address_on_a_langwatch_model(own):
    """@scenario A judge given its own key or address for a langwatch/ model fails before any call"""
    with pytest.raises(ValueError, match="LANGWATCH_API_KEY"):
        JudgeAgent(criteria=["is polite"], model="langwatch/judge-preview", **own)
