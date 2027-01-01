"""Check a completed A2A task against a client-side delivery contract.

Run from python/ with pytest -q examples/test_a2a_deliverables.py.
The mock agent always returns the same two artifacts. A separate reviewer
supplies the possible role assignments for this final inventory. Only the
reviewer's evidence varies. No model or remote agent is needed.
"""

import json

import httpx
import pytest

import scenario

CARD_URL = "https://review.example/.well-known/agent-card.json"
ENDPOINT = "https://review.example/a2a"
REQUIRED = {"checklist", "signoff"}


def coverage(assignments: list[tuple[str, str]]) -> str:
    """Check each possible (A, B) assignment before combining conclusions."""
    outcomes = {REQUIRED <= set(pair) for pair in assignments}
    if outcomes == {True}:
        return "covered"
    if outcomes == {False}:
        return "missing"
    return "unclear"


def respond(request: httpx.Request) -> httpx.Response:
    """Serve an Agent Card and one completed task over mock JSON-RPC."""
    if request.method == "GET":
        assert str(request.url) == CARD_URL
        return httpx.Response(
            200,
            json={
                "name": "Review agent",
                "supportedInterfaces": [
                    {
                        "url": ENDPOINT,
                        "protocolBinding": "JSONRPC",
                        "protocolVersion": "1.0",
                    }
                ],
            },
        )

    assert request.method == "POST" and str(request.url) == ENDPOINT
    body = json.loads(request.content)
    assert body["method"] == "SendMessage"
    task = {
        "id": "review-1",
        "contextId": body["params"]["message"]["contextId"],
        "status": {"state": "TASK_STATE_COMPLETED"},
        "artifacts": [
            {"artifactId": "a", "parts": [{"text": "A"}]},
            {"artifactId": "b", "parts": [{"text": "B"}]},
        ],
    }
    return httpx.Response(
        200, json={"jsonrpc": "2.0", "id": body["id"], "result": {"task": task}}
    )


# Each item alone could be either role in all three cases.
BOTH = [("checklist", "signoff"), ("signoff", "checklist")]
DUPLICATES = [("checklist", "checklist"), ("signoff", "signoff")]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "assignments, expected",
    [(BOTH, "covered"), (DUPLICATES, "missing"), (BOTH + DUPLICATES, "unclear")],
    ids=["covered", "missing", "unclear"],
)
async def test_a2a_deliverables(
    assignments: list[tuple[str, str]], expected: str
) -> None:
    """Test the expected classification, so all three examples should pass."""

    def check_delivery(state: scenario.ScenarioState) -> None:
        """Bind the fixture's review to the two returned text parts in order."""
        assert state.last_message()["content"] == "A\nB"
        assert coverage(assignments) == expected

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        result = await scenario.run(
            name=f"A2A delivery review ({expected})",
            description="Request a checklist and a reviewer sign-off.",
            agents=[
                scenario.A2AAgent(card_url=CARD_URL, client=client),
                scenario.UserSimulatorAgent(model="openai/gpt-6-luna"),
            ],
            script=[
                scenario.user("Send the checklist and reviewer sign-off."),
                scenario.agent(),
                check_delivery,
                scenario.succeed(),
            ],
        )
    assert result.success, result.reasoning
