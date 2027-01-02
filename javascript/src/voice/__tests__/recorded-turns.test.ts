/**
 * Integration tests for audio(): a recording as the user's turn, through the real
 * executor and an in-memory agent.
 * Spec: specs/voice-recorded-turns.feature
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ModelMessage } from "ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PassingJudge } from "./fixtures/passing-judge";
import { TalkingAgent, tone } from "./fixtures/talking-agent";
import { CUT_IN_SECONDS, VoicedUser } from "./fixtures/voiced-user";
import { AgentAdapter, AgentRole, type AgentInput, type ScriptStep } from "../../domain";
import { ScenarioExecution } from "../../execution/scenario-execution";
import { agent, audio, interrupt, judge, proceed, user } from "../../script";
import { pcm16ToWav, resolveFfmpegPath } from "../index";
import { InterruptionConfig } from "../interruption";
import { createAudioMessage, extractAudio } from "../messages";

/** Every turn has a length of its own; a cut-in takes CUT_IN_SECONDS. */
class NumberedUser extends VoicedUser {
  private turn = 0;
  override async call() {
    this.turn += 1;
    return createAudioMessage(tone(0.3 + this.turn / 10), "user");
  }
}

class ReadingJudge extends PassingJudge {
  sounds: string[] = [];
  override async call(input: AgentInput) {
    this.sounds = input.messages.filter((message) => extractAudio(message)).map(({ role }) => role);
    return super.call(input);
  }
}

async function run(
  voiceAgent: TalkingAgent,
  script: ScriptStep[],
  { withSimulator = false } = {},
) {
  const reader = new ReadingJudge();
  const agents = [voiceAgent, reader, ...(withSimulator ? [new VoicedUser()] : [])];
  const execution = new ScenarioExecution(
    {
      name: "replay",
      description: "A caller's recording is replayed",
      agents,
      voice: { stt: { transcribe: async () => "words" } },
    },
    [...script, judge()],
    "test-batch-id",
  );
  return { result: await execution.execute(), sounds: () => reader.sounds };
}

const wav = (seconds: number) => pcm16ToWav(tone(seconds).data);
const seconds = (agentUnderTest: TalkingAgent) =>
  agentUnderTest.sent.map(({ durationSeconds }) => Number(durationSeconds.toFixed(1)));
const talkingAgent = () => new TalkingAgent({ replySeconds: 0.3 });

describe("audio()", () => {
  let dir: string;
  let phoneMemo: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "recorded-turns-"));
    phoneMemo = join(dir, "memo.m4a");
    const made = spawnSync(resolveFfmpegPath(), [
      "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-ar", "8000", phoneMemo,
    ]);
    expect(made.status).toBe(0);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.each([{ withSimulator: false }, { withSimulator: true }])(
    "is a user turn, $withSimulator",
    async ({ withSimulator }) => {
      const voiceAgent = talkingAgent();
      const { result, sounds } = await run(voiceAgent, [audio(wav(0.5)), agent()], {
        withSimulator,
      });

      expect(result.success).toBe(true);
      expect(seconds(voiceAgent)).toEqual([0.5]);
      expect(sounds()).toEqual(["user", "assistant"]);
      expect(result.audio?.segments.map(({ speaker }) => speaker)).toEqual(["user", "agent"]);
      expect(result.latency?.measurements).toHaveLength(1);
    },
  );

  it("sends two recordings in a row, in order", async () => {
    const voiceAgent = talkingAgent();
    const { result } = await run(voiceAgent, [audio(wav(0.4)), audio(wav(0.2)), agent()]);

    expect(seconds(voiceAgent)).toEqual([0.4, 0.2]);
    expect(result.audio?.segments.map(({ speaker }) => speaker)).toEqual([
      "user",
      "user",
      "agent",
    ]);
  });

  it("sends only what is new on a later turn", async () => {
    const voiceAgent = talkingAgent();
    await run(voiceAgent, [audio(wav(0.4)), agent(), audio(wav(0.2)), agent()]);

    expect(seconds(voiceAgent)).toEqual([0.4, 0.2]);
  });

  it("interrupts an agent turn that runs in the background", async () => {
    const voiceAgent = new TalkingAgent({ replySeconds: 2, nativeCancel: true });
    const { result } = await run(voiceAgent, [
      audio(wav(0.5)),
      agent({ wait: false }),
      audio(wav(0.2)),
      agent(),
    ]);

    expect(voiceAgent.cancels).toBe(1);
    expect(seconds(voiceAgent)).toEqual([0.5, 0.2]);
    expect(result.audio?.segments.map(({ speaker }) => speaker)).toEqual([
      "user",
      "agent",
      "user",
      "agent",
    ]);
    expect(result.timeline?.map(({ type }) => type)).toContain("user_interrupt");
  });

  it("keeps the old reply in the interrupted turn when the agent talks past the cancel", async () => {
    const voiceAgent = new TalkingAgent({
      replySeconds: 1,
      nativeCancel: true,
      talksPastCancel: true,
    });
    const { result } = await run(voiceAgent, [
      audio(wav(0.5)),
      agent({ wait: false }),
      audio(wav(0.2)),
      agent(),
    ]);

    const replies = result.audio!.segments.filter(({ speaker }) => speaker === "agent");
    expect(replies).toHaveLength(2);
    for (const { startTime, endTime } of replies) expect(endTime - startTime).toBeCloseTo(1, 1);
  });

  it.each([{ nativeCancel: true }, { nativeCancel: false }])(
    "sends a cut-in once when the user speaks again, $nativeCancel",
    async ({ nativeCancel }) => {
      const voiceAgent = new TalkingAgent({ replySeconds: 1, stopsAfter: 0.1, nativeCancel });
      const { result } = await run(voiceAgent, [
        audio(wav(0.5)),
        agent({ wait: false }),
        audio(wav(0.2)),
        audio(wav(0.7)),
        agent(),
      ]);

      expect(seconds(voiceAgent)).toEqual([0.5, 0.2, 0.7]);
      const callerTurns = result.audio!.segments.filter(({ speaker }) => speaker === "user");
      expect(callerTurns).toHaveLength(3);
    },
  );

  it("sends a generated cut-in once", async () => {
    const voiceAgent = new TalkingAgent({ replySeconds: 1, stopsAfter: 0.1 });
    await run(
      voiceAgent,
      [audio(wav(0.5)), agent({ wait: false }), user(), audio(wav(0.7)), agent()],
      { withSimulator: true },
    );

    expect(seconds(voiceAgent)).toEqual([0.5, CUT_IN_SECONDS, 0.7]);
  });

  it.each([{ nativeCancel: true }, { nativeCancel: false }])(
    "sends each cut-in of proceed() once, $nativeCancel",
    async ({ nativeCancel }) => {
      const voiceAgent = new TalkingAgent({ replySeconds: 1, stopsAfter: 0.1, nativeCancel });
      const execution = new ScenarioExecution(
        {
          name: "interruptions",
          description: "The caller cuts in on every answer",
          agents: [voiceAgent, new PassingJudge(), new NumberedUser()],
          voice: { stt: { transcribe: async () => "words" } },
        },
        [proceed(3), judge()],
        "test-batch-id",
      );
      execution.interruptOverrides = {
        rng: () => 0,
        config: new InterruptionConfig({
          probability: 1,
          strategy: "random_phrase",
          delayRange: [0, 0],
        }),
      };
      await execution.execute();

      const turns = seconds(voiceAgent).filter((length) => length !== CUT_IN_SECONDS);
      expect(turns.length).toBeGreaterThan(1);
      expect(seconds(voiceAgent)).toEqual(turns.flatMap((length) => [length, CUT_IN_SECONDS]));
    },
  );

  it("passes a prebuilt message on unchanged when no agent speaks", async () => {
    const memo = {
      role: "user",
      content: [
        { type: "text", text: "What does it say?" },
        {
          type: "file",
          mediaType: "audio/mpeg",
          data: Buffer.alloc(1001, 255).toString("base64"),
        },
      ],
    };
    let read: unknown;
    class ListeningModel extends AgentAdapter {
      override role = AgentRole.AGENT;
      async call({ newMessages }: AgentInput) {
        read = newMessages[0]!.content;
        return "Heard it.";
      }
    }
    const execution = new ScenarioExecution(
      {
        name: "memo",
        description: "A model reads audio itself",
        agents: [new ListeningModel(), new PassingJudge(), new VoicedUser()],
      },
      [user(memo as ModelMessage), agent(), judge()],
      "test-batch-id",
    );

    expect((await execution.execute()).success).toBe(true);
    expect(read).toEqual(memo.content);
  });

  it("applies the audio effects to the recording", async () => {
    const voiceAgent = talkingAgent();
    const mute = (chunk: Uint8Array) => new Uint8Array(chunk.length);
    await run(voiceAgent, [audio(wav(0.5), { audioEffects: [mute] }), agent()]);

    expect(seconds(voiceAgent)).toEqual([0.5]);
    expect(voiceAgent.sent[0]!.data.every((byte) => byte === 0)).toBe(true);
  });

  it("plays a phone memo in interrupt() and does not read its name aloud", async () => {
    const voiceAgent = new TalkingAgent({ replySeconds: 2, nativeCancel: true });
    await run(voiceAgent, [audio(wav(0.2)), interrupt({ content: phoneMemo })], { withSimulator: true });

    // VoicedUser speaks for 0.3 s, the memo takes 0.5 s.
    expect(voiceAgent.sent.at(-1)!.durationSeconds).toBeGreaterThan(0.45);
    expect(voiceAgent.sent.at(-1)!.transcript).toBeUndefined();
  });
});
