"""
Caching module for deterministic scenario testing.

This module provides caching functionality to make scenario tests deterministic
and repeatable. It caches LLM calls and other non-deterministic operations based
on scenario configuration and function arguments, enabling consistent test results
across multiple runs.
"""

from contextvars import ContextVar
import inspect
import logging
import os
from pathlib import Path
from typing import Any, Callable, TypeVar, TYPE_CHECKING, cast
from joblib import Memory

import json

import wrapt
from scenario.types import AgentInput
from scenario._utils.stable_description import stable_description
from scenario._utils.utils import SerializableWithStringFallback

if TYPE_CHECKING:
    from scenario.scenario_executor import ScenarioExecutor


logger = logging.getLogger("scenario")

context_scenario = ContextVar("scenario")

WrappedCallable = TypeVar("WrappedCallable", bound=Callable[..., Any])


def get_cache() -> Memory:
    """
    Get a cross-platform cache directory for scenario execution.

    Creates and returns a joblib Memory instance configured to use a
    cross-platform cache directory. The cache location can be customized
    via the SCENARIO_CACHE_DIR environment variable.

    Returns:
        Memory instance configured with the appropriate cache directory

    Example:
        ```
        # Default cache location: ~/.scenario/cache
        cache = get_cache()

        # Custom cache location via environment variable
        os.environ["SCENARIO_CACHE_DIR"] = "/tmp/my_scenario_cache"
        cache = get_cache()
        ```
    """
    home_dir = str(Path.home())
    cache_dir = os.path.join(home_dir, ".scenario", "cache")

    return Memory(location=os.environ.get("SCENARIO_CACHE_DIR", cache_dir), verbose=0)


memory = get_cache()


def scenario_cache(ignore: list[str] = []) -> Callable[[WrappedCallable], WrappedCallable]:
    """
    Decorator for caching function calls during scenario execution.

    This decorator caches function calls based on the scenario's cache_key,
    scenario configuration, and function arguments. It enables deterministic
    testing by ensuring the same inputs always produce the same outputs,
    making tests repeatable and faster on subsequent runs.

    Args:
        ignore: List of argument names to exclude from the cache key computation.
                Commonly used to ignore 'self' for instance methods or other
                non-deterministic arguments. Names that reach the function
                through ``**kwargs`` are excluded too.

    Returns:
        Decorator function that can be applied to any function or method

    Example:
        ```
        import scenario

        class MyAgent:
            @scenario.cache(ignore=["self"])
            def invoke(self, message: str, context: dict) -> str:
                # This LLM call will be cached
                response = llm_client.complete(
                    model="gpt-6-luna",
                    messages=[{"role": "user", "content": message}]
                )
                return response.choices[0].message.content

        # Usage in tests
        scenario.configure(cache_key="my-test-suite-v1")

        # First run: makes actual LLM calls and caches results
        result1 = await scenario.run(...)

        # Second run: uses cached results, much faster
        result2 = await scenario.run(...)
        # result1 and result2 will be identical
        ```

    Note:
        - Caching only occurs when a cache_key is set in the scenario configuration
        - The cache key is computed from scenario config, function arguments, and cache_key
        - AgentInput objects are specially handled to exclude thread_id from caching
        - Both sync and async functions are supported
        - An argument that is a plain object, such as a client, counts by its class
          and attributes. When those cannot be described the same way in every run
          (locks, connections, lambdas), the call runs without the cache and logs a
          warning. Add that argument to `ignore` to cache the call anyway.
    """

    @wrapt.decorator
    def wrapper(wrapped: Callable, instance=None, args=[], kwargs={}):
        scenario: "ScenarioExecutor" = context_scenario.get()

        if not scenario.config.cache_key:
            return wrapped(*args, **kwargs)

        sig = inspect.signature(wrapped)
        bound_args = sig.bind(*args, **kwargs)
        bound_args.apply_defaults()
        all_args = dict(bound_args.arguments)
        for arg in ["self"] + ignore:
            if arg in all_args:
                del all_args[arg]

        try:
            for key, value in all_args.items():
                if isinstance(value, AgentInput):
                    scenario_state = value.scenario_state.model_dump(
                        exclude={"thread_id"}
                    )
                    all_args[key] = value.model_dump(exclude={"thread_id"})
                    all_args[key]["scenario_state"] = scenario_state
                elif sig.parameters[key].kind is inspect.Parameter.VAR_KEYWORD:
                    all_args[key] = {
                        name: _describe_argument(name, item)
                        for name, item in value.items()
                        if name not in ignore
                    }
                else:
                    all_args[key] = _describe_argument(key, value)
        except _NoCacheKeyError as error:
            logger.warning(
                "%s runs without the cache: %s",
                getattr(wrapped, "__qualname__", wrapped),
                error,
            )
            return wrapped(*args, **kwargs)

        cache_key = json.dumps(
            {
                "cache_key": scenario.config.cache_key,
                "scenario": scenario.config.model_dump(exclude={"agents"}),
                "all_args": all_args,
            },
            cls=SerializableWithStringFallback,
        )

        # if is an async function, we need to wrap it in a sync function
        if inspect.iscoroutinefunction(wrapped):
            return _async_cached_call(wrapped, args, kwargs, cache_key=cache_key)
        else:
            return _cached_call(wrapped, args, kwargs, cache_key=cache_key)

    # A wrapt proxy forwards the wrapped callable's signature at runtime, but the
    # decorator wrapt hands back is typed as taking no arguments, so every
    # decorated call site would be reported as passing too many. The cast states
    # what the proxy actually is: the identity on the callable it decorates.
    return cast(Callable[[WrappedCallable], WrappedCallable], wrapper)


class _NoCacheKeyError(Exception):
    """Raised when an argument cannot be part of a cache key."""


def _describe_argument(name: str, value: Any) -> Any:
    """
    Describe an argument for the cache key.

    Args:
        name: Name of the argument, for the error message
        value: Value of the argument

    Returns:
        JSON data that is the same for the same value in every process
    """
    try:
        return stable_description(value)
    except Exception as error:
        raise _NoCacheKeyError(
            f"its argument '{name}' has no cache key ({error}). To cache the call "
            "anyway, leave the argument out of the key with "
            f'@scenario.cache(ignore=["{name}"]).'
        ) from error


@memory.cache(ignore=["func", "args", "kwargs"])
def _cached_call(func: Callable, args, kwargs, cache_key):
    """
    Internal function for caching synchronous function calls.

    This function is used internally by the scenario_cache decorator
    to cache synchronous function calls using joblib.Memory.

    Args:
        func: The function to call and cache
        args: Positional arguments for the function
        kwargs: Keyword arguments for the function
        cache_key: Cache key for deterministic caching

    Returns:
        The result of calling func(*args, **kwargs)
    """
    return func(*args, **kwargs)


@memory.cache(ignore=["func", "args", "kwargs"])
async def _async_cached_call(func: Callable, args, kwargs, cache_key):
    """
    Internal function for caching asynchronous function calls.

    This function is used internally by the scenario_cache decorator
    to cache asynchronous function calls using joblib.Memory.

    Args:
        func: The async function to call and cache
        args: Positional arguments for the function
        kwargs: Keyword arguments for the function
        cache_key: Cache key for deterministic caching

    Returns:
        The result of calling await func(*args, **kwargs)
    """
    return await func(*args, **kwargs)
