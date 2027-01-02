/**
 * The transcription model a RealtimeAgentAdapter session opens with, read from
 * the `session.update` payload the real `@openai/agents` transport builds.
 */
import {
  type OpenAIRealtimeWebSocket,
  RealtimeAgent,
  RealtimeSession,
} from "@openai/agents/realtime";
import { describe, expect, it } from "vitest";

import { AgentRole } from "../../domain";
import { OPENAI_STT_MODEL } from "../../voice/voice-models";
import { RealtimeAgentAdapter } from "../realtime/realtime-agent.adapter";

type Config = NonNullable<
  NonNullable<ConstructorParameters<typeof RealtimeSession>[1]>["config"]
>;

/** The audio settings sent to OpenAI for a session created with `config`. */
async function sentAudio(config?: Config) {
  const session = new RealtimeSession(
    new RealtimeAgent({ name: "Support", instructions: "Help." }),
    { transport: "websocket", config },
  );
  new RealtimeAgentAdapter({
    session,
    role: AgentRole.AGENT,
    agentName: "Support",
  });
  const transport = session.transport as OpenAIRealtimeWebSocket;
  return transport.buildSessionPayload(await session.getInitialSessionConfig())
    .audio;
}

describe("RealtimeAgentAdapter transcription model", () => {
  it("uses the SDK default when the session has no config", async () => {
    expect(await sentAudio()).toMatchObject({
      input: { transcription: { model: OPENAI_STT_MODEL } },
    });
  });

  it("keeps the session's other audio settings", async () => {
    const config: Config = {
      audio: {
        input: { turnDetection: { type: "server_vad" } },
        output: { voice: "marin" },
      },
    };
    expect(await sentAudio(config)).toMatchObject({
      input: {
        transcription: { model: OPENAI_STT_MODEL },
        turn_detection: { type: "server_vad" },
      },
      output: { voice: "marin" },
    });
  });

  it("keeps the settings of the older, flat config shape", async () => {
    const config: Config = { inputAudioFormat: "g711_ulaw", speed: 1.2 };
    expect(await sentAudio(config)).toMatchObject({
      input: {
        format: { type: "audio/pcmu" },
        transcription: { model: OPENAI_STT_MODEL },
      },
      output: { speed: 1.2 },
    });
  });

  it("keeps a model the session names, in either shape", async () => {
    const transcription = { model: "my-transcriber" };
    for (const config of [
      { audio: { input: { transcription } } },
      { inputAudioTranscription: transcription },
    ]) {
      expect(await sentAudio(config)).toMatchObject({ input: { transcription } });
    }
  });

  it("keeps transcription off when the session turned it off", async () => {
    const config = { audio: { input: { transcription: null } } } as never;
    expect(await sentAudio(config)).toMatchObject({
      input: { transcription: null },
    });
  });
});
