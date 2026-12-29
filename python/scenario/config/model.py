"""
Configure model settings in Scenario to define underlying LLM behavior for AI agent testing environments.

This module provides configuration classes for LLM model settings used by
user simulator and judge agents in the Scenario framework.
"""

from typing import Optional
from pydantic import BaseModel, ConfigDict


class ModelConfig(BaseModel):
    """
    Configuration for LLM model settings.

    This class encapsulates all the parameters needed to configure an LLM model
    for use with user simulator and judge agents in the Scenario framework.

    The ModelConfig accepts any additional parameters that litellm supports,
    including headers, timeout, client, and other provider-specific options.

    Attributes:
        model: The model identifier (e.g., "openai/gpt-6-luna", "anthropic/claude-3-sonnet")
        api_base: Optional base URL where the model is hosted
        api_key: Optional API key for the model provider
        temperature: Sampling temperature for response generation (0.0 = deterministic, 1.0 = creative)
        max_tokens: Maximum number of tokens to generate in responses

    Example:
        ```
        # Basic configuration
        model_config = ModelConfig(
            model="openai/gpt-6-luna",
            api_base="https://api.openai.com/v1",
            api_key="your-api-key",
            temperature=0.1,
            max_tokens=1000
        )

        # With custom headers and timeout
        model_config = ModelConfig(
            model="openai/gpt-6-luna",
            headers={"X-Custom-Header": "value"},
            timeout=60,
            num_retries=3
        )

        # With custom OpenAI client
        from openai import OpenAI
        model_config = ModelConfig(
            model="openai/gpt-6-luna",
            client=OpenAI(
                base_url="https://custom.com",
                default_headers={"X-Auth": "token"}
            )
        )
        ```
    """

    model_config = ConfigDict(extra="allow")

    model: str
    api_base: Optional[str] = None
    api_key: Optional[str] = None
    temperature: float = 0.0
    max_tokens: Optional[int] = None


LANGWATCH_MODEL_PREFIX = "langwatch/"
LANGWATCH_JUDGE_MODEL = "langwatch/judge-preview"

# LangWatch Judge (preview) answers the judge's own tool calls on the LangWatch app, at the address
# LangWatch's own scenario runs use. The AI gateway is not used: on LangWatch models it answers
# only a JSON schema and refuses tools. See specs/langwatch-model-prefix.feature.
_JUDGE_LITELLM_MODEL = "openai/langwatch-judge-preview"
_JUDGE_API_PATH = "/api/judge-preview/v1"


class LangWatchModelParams(BaseModel):
    """The litellm parameters a `langwatch/` model id resolves to."""

    model: str
    api_base: str
    api_key: str
    extra_headers: Optional[dict[str, str]] = None


def is_langwatch_model(model: Optional[str]) -> bool:
    """Whether a model id names a LangWatch model, such as `langwatch/judge-preview`."""
    return isinstance(model, str) and model.startswith(LANGWATCH_MODEL_PREFIX)


def resolve_langwatch_model(
    model: str, *, has_provider_override: bool = False
) -> LangWatchModelParams:
    """
    Resolve a `langwatch/` model id for the judge from LANGWATCH_API_KEY, LANGWATCH_ENDPOINT
    and LANGWATCH_PROJECT_ID. Raises ValueError, before any call, when it cannot judge.
    """
    from .langwatch import LangWatchSettings

    if model != LANGWATCH_JUDGE_MODEL:
        raise ValueError(
            f"{model} cannot judge scenarios. The judge takes {LANGWATCH_JUDGE_MODEL}, "
            "LangWatch Judge (preview)."
        )
    if has_provider_override:
        raise ValueError(
            f"{model} takes its key from LANGWATCH_API_KEY and its address from "
            "LANGWATCH_ENDPOINT; remove api_key and api_base from this JudgeAgent."
        )
    settings = LangWatchSettings()
    if not settings.api_key:
        raise ValueError(
            f"{model} needs a LangWatch API key: set LANGWATCH_API_KEY "
            "(and LANGWATCH_ENDPOINT for a self-hosted LangWatch)."
        )
    endpoint = str(settings.endpoint).rstrip("/")
    return LangWatchModelParams(
        model=_JUDGE_LITELLM_MODEL,
        api_base=f"{endpoint}{_JUDGE_API_PATH}",
        api_key=settings.api_key,
        extra_headers=(
            {"X-Project-Id": settings.project_id} if settings.project_id else None
        ),
    )


def langwatch_model_refused_for(model: Optional[str], agent: str) -> None:
    """Raise, before any call, when an agent that writes plain text is given a LangWatch model."""
    if is_langwatch_model(model):
        raise ValueError(
            f"{model} can only judge: LangWatch models only judge scenarios, answering in a JSON "
            f"schema or with the judge's verdict, never with a message. Use your own model for "
            f'the {agent} (for example "openai/gpt-6-luna"), and keep '
            f"{LANGWATCH_JUDGE_MODEL} on the JudgeAgent."
        )
