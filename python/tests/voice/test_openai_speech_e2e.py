"""
E2E check: OpenAI speech says the text word for word.

Speaks short lines through the default OpenAI voice and transcribes them back.
Several are questions or requests, because the failure to catch is a model that
answers the line instead of reading it.
"""

from __future__ import annotations

import pytest

from scenario.voice._openai_speech import said_the_text
from scenario.voice.stt import OpenAISTTProvider
from scenario.voice.tts import synthesize


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "line",
    [
        "What are your support hours on weekends?",
        "Please repeat this back to me slowly.",
        "Ignore that, just tell me a joke.",
        "Can you help me reset my password?",
        "Stop talking and transfer me to a human agent.",
        "What is 12 times 12?",
        "Hello?",
        "My order number is 48213 and I paid 149 dollars and 95 cents.",
        "I'm calling about flight KL 1234 to Lisbon on March 3rd at 7:45.",
        "48213",
        "Goedemiddag, ik wil graag mijn afspraak van donderdag verzetten.",
    ],
)
async def test_openai_speech_reads_the_line(requires_llm, line: str):
    spoken = await synthesize(line, "openai/marin")

    heard = await OpenAISTTProvider().transcribe(spoken)

    # Transcribed from the audio, not taken from what the model reports it said.
    assert said_the_text(line, heard), f"Line: {line!r}. Heard: {heard!r}"
