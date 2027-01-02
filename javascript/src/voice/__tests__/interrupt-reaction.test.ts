/**
 * Integration tests for `interrupt({ cancel: false })` and the time an agent
 * takes to fall silent, through the real executor and an in-memory agent.
 * Spec: specs/voice-interruption-reaction.feature
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PassingJudge } from "./fixtures/passing-judge";
import { TalkingAgent, tone, type TalkingAgentOptions } from "./fixtures/talking-agent";
import { CUT_IN_SECONDS, VoicedUser } from "./fixtures/voiced-user";
import type { ScriptStep } from "../../domain";
import { ScenarioExecution } from "../../execution/scenario-execution";
import { agent as agentTurn, interrupt, judge, message, user } from "../../script";
import type { InterruptOptions } from "../../script/voice-steps";
import { AudioChunk, silentChunk } from "../audio-chunk";
import { UnsupportedCapabilityError } from "../capabilities";
import { createAudioMessage } from "../messages";
import { VoiceRecordingRuntime } from "../recording.runtime";

async function run(
  agentOptions: TalkingAgentOptions,
  options: InterruptOptions,
  afterwards: ScriptStep[] = [],
) {
  const { agent, execution } = prepare(agentOptions, options, afterwards);
  const result = await execution.execute();
  const cutIn = result.timeline?.find((event) => event.type === "user_interrupt");
  const reply = result.audio?.segments.find((segment) => segment.speaker === "agent");
  return { agent, result, cutIn, reply };
}

function prepare(
  agentOptions: TalkingAgentOptions,
  options: InterruptOptions,
  afterwards: ScriptStep[] = [],
) {
  const agent = new TalkingAgent(agentOptions);
  const script: ScriptStep[] = [
    user("Read me the list"),
    interrupt(options),
    ...afterwards,
    judge(),
  ];
  const execution = new ScenarioExecution(
    {
      name: "speak over the agent",
      description: "The caller speaks while the agent reads a list",
      agents: [agent, new VoicedUser(), new PassingJudge()],
    },
    script,
    "test-batch-id",
  );
  return { agent, execution };
}

/** A clip on disk, as `interrupt({ content: "cough.wav" })` takes it. */
function wavFile(audio: Uint8Array): string {
  const file = join(mkdtempSync(join(tmpdir(), "cut-in-")), "cough.wav");
  const endTime = new AudioChunk({ data: audio }).durationSeconds;
  new VoiceRecordingRuntime({
    segments: [{ speaker: "user", startTime: 0, endTime, audio }],
  }).save(file);
  return file;
}

describe("interrupt({ cancel: false })", () => {
  it("sends only the caller's sound and reports when the agent fell silent", async () => {
    const { agent, cutIn, reply } = await run(
      { replySeconds: 4, stopsAfter: 0.4, nativeCancel: true },
      { cancel: false, after: 0.5, content: "Stop, please" },
    );

    expect(agent.cancels).toBe(0);
    expect(agent.sent).toHaveLength(2);
    expect(cutIn?.metadata).toMatchObject({
      native: false,
      outcome: "fired_after_speech",
    });
    expect(cutIn?.timeToSilence).toBeGreaterThan(0.2);
    expect(cutIn?.timeToSilence).toBeLessThan(0.8);
    expect(cutIn?.keptTalking).toBe(false);
    expect(reply?.transcriptTruncated).toBe(true);
  });

  it("plays the cut-in to the agent once and records the answer to it", async () => {
    const { agent, result } = await run(
      { replySeconds: 1.5, stopsAfter: 0.3, answersAfter: 0.8 },
      { cancel: false, after: 0.3, content: "Which one is in Ghent?" },
      [agentTurn()],
    );

    expect(agent.sent).toHaveLength(2);
    expect(result.audio?.segments.map((segment) => segment.speaker)).toEqual([
      "user",
      "agent",
      "user",
      "agent",
    ]);
  });

  it("makes an immediate answer its own turn after the cut-in", async () => {
    const { result, cutIn, agent } = await run(
      { replySeconds: 1.5, stopsAfter: 0.2, answersAfter: 0.5, tailSilence: 0.8 },
      { cancel: false, after: 0.3, content: "Which one is in Ghent?" },
      [agentTurn()],
    );

    expect(cutIn?.timeToSilence).toBeLessThan(0.5);
    expect(agent.sent).toHaveLength(2);
    const segments = result.audio!.segments;
    expect(segments.map((segment) => segment.speaker)).toEqual([
      "user",
      "agent",
      "user",
      "agent",
    ]);
    const answer = segments[3]!;
    expect(answer.endTime - answer.startTime).toBeGreaterThan(1.3);
    expect(result.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
  });

  it("keeps the answer of an agent that hangs up after it", async () => {
    const { result } = await run(
      {
        replySeconds: 1.5,
        stopsAfter: 0.2,
        answersAfter: 0.5,
        tailSilence: 0.8,
        hangsUpAfterAnswer: true,
      },
      { cancel: false, after: 0.3, content: "Which one is in Ghent?" },
    );

    expect(result.audio?.segments.map((segment) => segment.speaker)).toEqual([
      "user",
      "agent",
      "user",
      "agent",
    ]);
  });

  it("reports an agent that talks on through a short word", async () => {
    const { result, cutIn, reply } = await run(
      { replySeconds: 3, transcript: "the whole list" },
      { cancel: false, after: 0.3, content: "Yes, yes" },
    );

    expect(cutIn?.keptTalking).toBe(true);
    expect(cutIn?.timeToSilence).toBeGreaterThan(2);
    expect(reply?.transcriptTruncated).toBeUndefined();
    expect(reply?.transcript).toBe("the whole list");
    expect(reply!.endTime - reply!.startTime).toBeCloseTo(3, 1);
    expect(result.latency?.interruptResponseTime).toBeUndefined();
  });

  it("cuts in at the right moment when the reply arrived all at once", async () => {
    const { cutIn, reply, result } = await run(
      {
        replySeconds: 10,
        stopsAfter: 0.3,
        sendsAllAtOnce: true,
        transcript: "the whole list",
      },
      { cancel: false, after: 1, content: "Which one is in Ghent?" },
    );

    expect(cutIn?.timeToSilence).toBeGreaterThan(0.1);
    expect(cutIn?.timeToSilence).toBeLessThan(0.7);
    const heard = reply!.endTime - reply!.startTime;
    expect(heard).toBeGreaterThan(1.2);
    expect(heard).toBeLessThan(2);
    expect(reply?.transcript).toBeUndefined();
    expect(JSON.stringify(result.messages)).not.toContain("the whole list");
  });

  it("takes a sound file as the cut-in", async () => {
    const { cutIn, result } = await run(
      { replySeconds: 2.5 },
      { cancel: false, content: wavFile(tone(CUT_IN_SECONDS).data) },
    );

    expect(cutIn?.keptTalking).toBe(true);
    const callerSegments = result.audio?.segments.filter((s) => s.speaker === "user");
    expect(callerSegments).toHaveLength(2);
  });

  it("fails the run when the agent finished before the cut-in", async () => {
    await expect(
      run({ replySeconds: 0.2 }, { cancel: false, after: 1.5, content: "Wait" }),
    ).rejects.toThrow("finished its reply before the cut-in");
  });

  it("fails the run when the cut-in could not be sent", async () => {
    await expect(
      run({ replySeconds: 2, dropsOnCutIn: true }, { cancel: false, content: "Wait" }),
    ).rejects.toThrow("connection dropped");
  });

  it("ends the agent's turn before it fails, so nothing is written later", async () => {
    const { execution } = prepare(
      { replySeconds: 1.5, dropsOnCutIn: true, sendsAllAtOnce: true },
      { cancel: false, content: "Wait" },
    );
    await expect(execution.execute()).rejects.toThrow("connection dropped");

    const messages = execution.messages.length;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(execution.messages).toHaveLength(messages);
  });

  it("answers a message that comes after an answered cut-in", async () => {
    const { agent } = await run(
      { replySeconds: 1.5, stopsAfter: 0.2, answersAfter: 0.5, tailSilence: 0.8 },
      { cancel: false, after: 0.3, content: "Which one is in Ghent?" },
      [
        message(createAudioMessage(tone(CUT_IN_SECONDS, "And in Bruges?"), "user")),
        agentTurn(),
      ],
    );

    expect(agent.sent).toHaveLength(3);
  });

  it("waits for the first sound no longer than waitForSpeechTimeout", async () => {
    const { agent, cutIn } = await run(
      { replySeconds: 1, startsAfter: 1 },
      { cancel: false, content: "Hello?", waitForSpeechTimeout: 0.1 },
    );

    expect(agent.sentAt[1]! - agent.sentAt[0]!).toBeLessThan(700);
    expect(cutIn?.metadata).toMatchObject({ outcome: "fired_before_speech" });
    expect(cutIn?.timeToSilence).toBeUndefined();
    expect(cutIn?.keptTalking).toBeUndefined();
  });

  it("counts from the caller's voice when the adapter queues the clip", async () => {
    const clip = new Uint8Array([...silentChunk(0.5).data, ...tone(0.3).data]);
    const { cutIn } = await run(
      { replySeconds: 4, stopsAfter: 0.9, queuesCallerSound: true },
      { cancel: false, content: wavFile(clip) },
    );

    expect(cutIn?.timeToSilence).toBeGreaterThan(0.2);
    expect(cutIn?.timeToSilence).toBeLessThan(0.7);
  });

  it("splits off an answer that quiet frames keep in the same turn", async () => {
    const { result, cutIn } = await run(
      { replySeconds: 1.5, stopsAfter: 0.2, answersAfter: 0.8, quietFrames: true },
      { cancel: false, after: 0.3, content: "Which one is in Ghent?" },
      [agentTurn()],
    );

    expect(cutIn?.timeToSilence).toBeLessThan(0.6);
    expect(result.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    const [, , , answer] = result.audio!.segments;
    expect(answer!.endTime - answer!.startTime).toBeGreaterThan(1.3);
  });

  it("does not take the text of the cut reply for the answer", async () => {
    const { result } = await run(
      {
        replySeconds: 1.5,
        stopsAfter: 0.2,
        answersAfter: 0.8,
        transcript: "the whole list",
        answerTranscript: "Litware is in Ghent",
      },
      { cancel: false, after: 0.9, content: "Which one is in Ghent?" },
      [agentTurn()],
    );

    expect(result.audio?.segments.at(-1)?.transcript).toBe("Litware is in Ghent");
  });

  it("holds the turn open while a reply over the audio ceiling plays", async () => {
    const { cutIn } = await run(
      { replySeconds: 4, sendsAllAtOnce: true, stopsAfter: 0.2, maxDuration: 1 },
      { cancel: false, after: 1, content: "Stop, please" },
    );

    expect(cutIn?.timeToSilence).toBeLessThan(0.6);
  });

  it("lets a queued clip finish when the agent stops early", async () => {
    let nextStepAt = 0;
    const { agent, cutIn } = await run(
      { replySeconds: 4, stopsAfter: 0.3, queuesCallerSound: true },
      { cancel: false, content: wavFile(tone(2).data) },
      [
        () => {
          nextStepAt = performance.now();
        },
      ],
    );

    expect(nextStepAt - agent.sentAt[1]!).toBeGreaterThan(1990);
    expect(cutIn?.timeToSilence).toBeLessThan(0.7);
  });

  it("refuses afterWords before the agent starts when there is no transcript", async () => {
    const { agent, execution } = prepare(
      { replySeconds: 2 },
      { cancel: false, afterWords: 3, content: "Wait" },
    );

    await expect(execution.execute()).rejects.toThrow("incremental transcripts");
    expect(agent.sent).toHaveLength(0);
  });

  it("refuses to start while an agent turn is already running", async () => {
    const agent = new TalkingAgent({ replySeconds: 1 });
    const execution = new ScenarioExecution(
      {
        name: "two agent turns",
        description: "The script starts the agent's turn twice",
        agents: [agent, new VoicedUser(), new PassingJudge()],
      },
      [
        user("Read me the list"),
        agentTurn({ wait: false }),
        interrupt({ cancel: false, content: "Wait" }),
      ],
      "test-batch-id",
    );

    await expect(execution.execute()).rejects.toThrow("already running");
    const messages = execution.messages.length;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(execution.messages).toHaveLength(messages);
  });

  it("refuses an adapter where Scenario opens and closes the turns", async () => {
    await expect(
      run(
        { replySeconds: 2, hearsWhileTalking: false },
        { cancel: false, content: "Wait" },
      ),
    ).rejects.toThrow(UnsupportedCapabilityError);
  });

  it("needs content", () => {
    expect(() => interrupt({ cancel: false })).toThrow("needs `content`");
  });
});

describe("latency.interruptResponseTime", () => {
  it("is the time the agent took to stop and not its place in the recording", async () => {
    const { result, reply } = await run(
      { replySeconds: 4, stopsAfter: 0.4 },
      { after: 1, content: "Stop, please" },
    );

    const replyLength = reply!.endTime - reply!.startTime;
    expect(replyLength).toBeGreaterThan(1.2);
    expect(result.latency?.interruptResponseTime).toBeGreaterThan(0.2);
    expect(result.latency?.interruptResponseTime).toBeLessThan(0.8);
  });

  it("still cancels through the provider by default", async () => {
    const { agent, cutIn } = await run(
      { replySeconds: 4, nativeCancel: true },
      { content: "Stop, please" },
    );

    expect(agent.cancels).toBe(1);
    expect(cutIn?.metadata).toMatchObject({ native: true });
  });
});
