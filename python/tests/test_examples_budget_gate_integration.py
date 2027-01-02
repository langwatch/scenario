"""
The examples that call a model inside their own server have to pass its error on.

Runs them through the real gate script against a local stand-in for the
gateway, so no model key is needed. See scripts/ci/examples-suite-gate.sh.
"""

import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Iterator, Tuple

import pytest

PYTHON_DIR = Path(__file__).resolve().parent.parent
GATE = PYTHON_DIR.parent / "scripts" / "ci" / "examples-suite-gate.sh"
EXAMPLES = [
    "test_a2a_agent",
    "test_testing_remote_agents_sse",
    "test_testing_remote_agents_stateful",
    "test_testing_remote_agents_streaming",
]

BUDGET_REFUSAL = (
    402,
    {
        "type": "budget_exceeded",
        "code": "budget_exceeded",
        "message": "The virtual key spending limit (per day) for this request has been reached. "
        "Contact your LangWatch admin to raise it.",
    },
)
OTHER_ERROR = (
    400,
    {"type": "invalid_request_error", "code": "invalid_value", "message": "Invalid value: 'messages'."},
)


@pytest.fixture
def gateway(request: pytest.FixtureRequest) -> Iterator[str]:
    """A local server that answers every request with the given error."""
    status, error = request.param
    payload = json.dumps({"error": error}).encode()

    class Refuse(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.rfile.read(int(self.headers.get("Content-Length", 0)))
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Refuse)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()
    server.server_close()


def run_gate(gateway: str, report: Path) -> Tuple[int, str]:
    """Run the examples behind the gate, as an ordinary pull request does."""
    # Without the GITHUB_ variables the gate cannot comment on a pull request.
    env: Dict[str, str] = {
        k: v for k, v in os.environ.items() if not k.startswith(("GITHUB_", "GH_", "PYTEST_"))
    }
    env.update(
        OPENAI_BASE_URL=f"{gateway}/v1",
        OPENAI_API_BASE=f"{gateway}/v1",
        OPENAI_API_KEY="not-a-key",
        LANGWATCH_API_KEY="",
        LANGWATCH_ENDPOINT=gateway,
        EXAMPLES_TOUCHED="false",
        EXAMPLES_MUST_RUN="false",
        EXAMPLES_REPORT=str(report),
    )
    files = [f"examples/{name}.py" for name in EXAMPLES]
    # The stand-in always gives the same answer, so a rerun adds nothing.
    options = ["--tb=short", "-p", "no:rerunfailures"]
    run = subprocess.run(
        ["bash", str(GATE), sys.executable, "-m", "pytest", *files, *options, f"--junitxml={report}"],
        cwd=PYTHON_DIR,
        env=env,
        capture_output=True,
        text=True,
    )
    return run.returncode, run.stdout + run.stderr


@pytest.mark.timeout(240)
@pytest.mark.parametrize("gateway", [BUDGET_REFUSAL], indirect=True)
def test_gate_reads_a_budget_refusal_inside_an_example_server(gateway: str, tmp_path: Path):
    code, output = run_gate(gateway, tmp_path / "report.xml")

    assert f"{len(EXAMPLES)} failed" in output
    assert "::warning::The examples suite could not run" in output, output[-3000:]
    assert code == 0


@pytest.mark.timeout(240)
@pytest.mark.parametrize("gateway", [OTHER_ERROR], indirect=True)
def test_gate_keeps_any_other_error_inside_an_example_server_red(gateway: str, tmp_path: Path):
    code, output = run_gate(gateway, tmp_path / "report.xml")

    verdict = next(line for line in output.splitlines() if line.startswith("::error::"))
    assert "failures that are not gateway budget refusals" in verdict
    for name in EXAMPLES:
        assert name in verdict
    assert code == 1
