"""
A passing run under pytest hides log warnings, so the plugin's report says it: the line that
LangWatch did not store the run's events stands after the transcripts, once.
"""

import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Iterator

import pytest

SERVER_REASON = "This is a personal project's own key, so it can only send traces."
LINE = (
    "LangWatch did not store any of the 5 events of this scenario run, "
    f"so the run is not in LangWatch. Reason: {SERVER_REASON}"
)

PASSING_SCENARIO = '''
import pytest
import scenario


class Agent(scenario.AgentAdapter):
    async def call(self, input):
        return "Hello, how can I help?"


@pytest.mark.asyncio
async def test_greeting():
    result = await scenario.run(
        name="greeting",
        description="The agent greets the user.",
        agents=[Agent(), scenario.UserSimulatorAgent(model="openai/none")],
        script=[scenario.user("hi"), scenario.agent(), scenario.succeed("greeted")],
    )
    assert result.success
'''


class _Refuses(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        self.rfile.read(int(self.headers.get("content-length", "0")))
        body = json.dumps({"code": "legacy_project_key_ingestion_only", "message": SERVER_REASON})
        self.send_response(403)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture
def refusing_endpoint() -> Iterator[str]:
    server = HTTPServer(("127.0.0.1", 0), _Refuses)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()


def test_a_passing_run_under_pytest_shows_the_line_in_the_report_once(
    tmp_path: Path, refusing_endpoint: str
) -> None:
    """Scenario: A passing run under pytest shows the line in its report."""
    (tmp_path / "test_greeting.py").write_text(PASSING_SCENARIO)
    env = {
        **os.environ,
        "LANGWATCH_ENDPOINT": refusing_endpoint,
        "LANGWATCH_API_KEY": "sk-lw-dummy",
        "SCENARIO_DISABLE_SIMULATION_REPORT_INFO": "1",
        "LITELLM_LOCAL_MODEL_COST_MAP": "True",
        "OPENAI_API_KEY": "dummy-not-used",
    }
    env.pop("SCENARIO_LOG_LEVEL", None)

    run = subprocess.run(
        [sys.executable, "-m", "pytest", "-s", "-p", "no:cacheprovider", str(tmp_path)],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )

    assert run.returncode == 0, run.stdout + run.stderr
    report = run.stdout.split("=== Scenario Test Report ===", 1)
    assert len(report) == 2, run.stdout
    assert run.stdout.count(LINE) == 1, run.stdout
    assert LINE in report[1]
