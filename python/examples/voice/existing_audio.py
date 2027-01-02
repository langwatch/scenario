"""
Recorded calls as the caller's side of a scenario.

What this demo proves:
    The caller's lines are the files in recordings/: made-up clips, as mp3 and as
    the 8 kHz WAV that a phone line gives. No user simulator speaks. The run
    replays two questions, one of them with a crying baby in the background, and
    then plays a third recording over the agent's answer.

Used by docs/docs/pages/voice/recipes/existing-audio.mdx.
Spec: specs/voice-recorded-turns.feature

How to run:
    cd python
    uv run examples/voice/existing_audio.py

Required env vars:
    OPENAI_API_KEY   for the agent, the judge and the transcription
"""

import asyncio
import os
import sys
from pathlib import Path

try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parent.parent.parent / ".env")
except ImportError:
    # python-dotenv is optional: examples still run with env already exported.
    pass

if not os.getenv("OPENAI_API_KEY"):
    sys.exit("Error: missing env vars: ['OPENAI_API_KEY']")

import scenario  # noqa: E402
from _recording_helper import save_demo_recording  # noqa: E402
from scenario.config.voice_models import OPENAI_REALTIME_MODEL  # noqa: E402

scenario.configure(default_model="openai/gpt-6-luna")

RECORDINGS = Path(__file__).resolve().parent / "recordings"

INSTRUCTIONS = """You answer the phone at ACME Bakery. Keep answers to one or two short sentences.
You take orders on the phone: repeat the order and say when it will be ready.
Open Tuesday to Saturday, 8 in the morning to 5 in the afternoon.
When you read the menu, read every item with its price, one at a time:
apple pie 14 dollars, carrot cake 18 dollars, cheesecake 22 dollars,
chocolate cake 24 dollars, lemon tart 16 dollars, pecan pie 17 dollars,
plum tart 15 dollars, walnut bread 6 dollars, rye bread 5 dollars,
cinnamon roll 4 dollars, almond croissant 4 dollars, butter croissant 3 dollars."""


async def main() -> scenario.ScenarioResult:
    result = await scenario.run(
        name="recorded order call",
        description="A recorded caller asks for the opening hours and orders two pies.",
        agents=[
            scenario.OpenAIRealtimeAgentAdapter(
                model=OPENAI_REALTIME_MODEL,
                voice="alloy",
                instructions=INSTRUCTIONS,
                role=scenario.AgentRole.AGENT,
            ),
            scenario.JudgeAgent(
                criteria=[
                    "The agent says the bakery is open on Saturday until 5 in the afternoon",
                    "The agent understood an order of two apple pies for Saturday morning",
                    "After the question about the carrot cake the agent says it costs 18 dollars",
                ]
            ),
        ],
        script=[
            scenario.audio(RECORDINGS / "opening-hours.mp3"),
            scenario.agent(),
            scenario.audio(
                RECORDINGS / "order.wav",
                audio_effects=[
                    scenario.effects.background_noise(
                        str(RECORDINGS / "crying-baby.wav"), volume=0.2
                    )
                ],
            ),
            scenario.agent(),
            scenario.audio(RECORDINGS / "read-the-menu.mp3"),
            scenario.interrupt(RECORDINGS / "cut-in.mp3"),
            scenario.agent(),
            scenario.judge(),
        ],
    )

    print(f"success: {result.success}")
    print(f"verdict: {result.reasoning}")
    save_demo_recording(result.audio)
    return result


if __name__ == "__main__":
    asyncio.run(main())
