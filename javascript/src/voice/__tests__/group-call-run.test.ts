/**
 * Integration tests for users(), answer() and noAnswer(), through the real
 * executor and an in-memory agent.
 * Spec: specs/voice-group-call.feature
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PassingJudge } from "./fixtures/passing-judge";
import { RoomAgent, StreamsAgent, type Speech } from "./fixtures/room-agent";
import { TalkingAgent, tone } from "./fixtures/talking-agent";
import { VoicedUser } from "./fixtures/voiced-user";
import type { AgentAdapter, AgentInput, ScriptStep } from "../../domain";
import { ScenarioExecution } from "../../execution/scenario-execution";
import { answer, interrupt, judge, noAnswer, user, users } from "../../script";
import { AudioChunk } from "../audio-chunk";
import { UnsupportedCapabilityError } from "../capabilities";
import { VoiceRecordingRuntime } from "../recording.runtime";
import { sleep } from "../utils";

class Person extends VoicedUser {
  constructor(override name: string) {
    super();
  }
}

class ReadingJudge extends PassingJudge {
  read = "";
  override async call(input: AgentInput) {
    this.read = JSON.stringify(input.messages.map(({ content }) => content));
    return super.call(input);
  }
}

async function call(agents: AgentAdapter | AgentAdapter[], script: ScriptStep[]) {
  const reader = new ReadingJudge();
  const execution = new ScenarioExecution(
    {
      name: "a call with several people",
      description: "Ada and Ben are in a call with Scout",
      agents: [agents, new Person("Ada"), new Person("Ben"), reader].flat(),
    },
    [...script, judge()],
    "test-batch-id",
  );
  return { result: await execution.execute(), read: () => reader.read };
}

const REPLY: Speech = { after: 0.4, seconds: 0.5 };
const whenNamed = (words: string) => (words.includes("Scout") ? [REPLY] : []);
const smallTalk = users([
  { user: "Ada", says: "Hi Ben" },
  { user: "Ben", says: "Morning, Ada" },
]);
const question = users([{ user: "Ada", says: "Scout, how many signed up?" }]);

describe("a call with several people", () => {
  it("passes when the agent stays silent and answers when asked", async () => {
    const agent = new RoomAgent(whenNamed);
    const { result, read } = await call(agent, [
      smallTalk,
      noAnswer({ seconds: 0.7 }),
      question,
      answer(),
    ]);

    expect(result.success).toBe(true);
    expect(result.metCriteria).toEqual([
      'The agent stays silent after "Hi Ben Morning, Ada"',
      'The agent answers after "Scout, how many signed up?"',
      "Agent responds",
    ]);
    expect(read()).toContain("[call] The agent stayed silent for 0.7 s.");
    expect(read()).toMatch(/\[call\] The agent started to speak 0\.[3-9] s after the last word/);
    expect(read()).toContain("Ada [0.0 s to 0.3 s]: Hi Ben");
    expect(result.latency?.measurements).toHaveLength(1);
    expect(result.latency!.measurements[0]).toBeGreaterThan(0.3);
  });

  it("does not tell the agent who speaks", async () => {
    const agent = new RoomAgent(whenNamed);
    const { result } = await call(agent, [smallTalk, noAnswer({ seconds: 0.3 })]);

    expect(agent.heard.map(({ transcript }) => transcript)).toEqual(["Hi Ben Morning, Ada"]);
    expect(result.timeline?.map(({ type, metadata }) => [type, metadata?.user])).toEqual([
      ["user_start_speaking", "Ada"],
      ["user_stop_speaking", "Ada"],
      ["user_start_speaking", "Ben"],
      ["user_stop_speaking", "Ben"],
    ]);
  });

  it("gives an agent with a stream per person each voice apart", async () => {
    const agent = new StreamsAgent(() => []);
    await call(agent, [smallTalk, noAnswer({ seconds: 0.3 })]);

    expect(agent.heard).toHaveLength(0);
    expect(agent.streams[0]!.map(({ user, startsAt }) => [user, startsAt])).toEqual([
      ["Ada", 0],
      ["Ben", 0.8],
    ]);
  });

  it("fails when the agent speaks unasked, and still reports later checks", async () => {
    const { result } = await call(new RoomAgent(() => [REPLY]), [
      smallTalk,
      noAnswer({ seconds: 1 }),
      question,
      answer(),
    ]);

    expect(result.success).toBe(false);
    expect(result.unmetCriteria).toEqual(['The agent stays silent after "Hi Ben Morning, Ada"']);
    expect(result.metCriteria).toContain(
      'The agent answers after "Scout, how many signed up?"',
    );
    expect(result.reasoning).toMatch(/started to speak 0\.[3-9] s after the last word/);
    expect(result.messages.filter(({ role }) => role === "assistant")).toHaveLength(2);
  });

  it("counts sound that comes while people still talk", async () => {
    const speech = { after: 0.4, seconds: 0.3, duringTalk: true };
    const { result } = await call(new RoomAgent(() => [speech]), [smallTalk, noAnswer()]);

    expect(result.success).toBe(false);
    expect(result.reasoning).toMatch(/0\.\d s before the last word ended/);
  });

  it("waits for the answer of an agent that hums along", async () => {
    const hum = { after: 0.05, seconds: 0.1, duringTalk: true };
    const agent = new RoomAgent(() => [hum, { after: 1, seconds: 0.5 }]);
    const { result } = await call(agent, [question, answer()]);

    expect(result.success).toBe(true);
    const turn = result.audio!.segments.find(({ speaker }) => speaker === "agent")!;
    expect(turn.endTime - turn.startTime).toBeCloseTo(0.6, 1);
  });

  it("fails when the agent does not answer in time", async () => {
    const late = new RoomAgent(() => [{ after: 1.5, seconds: 0.3 }]);
    const { result } = await call(late, [question, answer({ within: 0.8 })]);

    expect(result.success).toBe(false);
    expect(result.reasoning).toContain("The agent stayed silent for 0.8 s.");
  });

  it("lets a named person cut in on the agent", async () => {
    const agent = new TalkingAgent({ replySeconds: 2, stopsAfter: 0.2, answersAfter: 0.8 });
    const { result, read } = await call(agent, [
      question,
      interrupt({ cancel: false, user: "Ben", after: 0.3, content: "Hold on" }),
      answer({ within: 3 }),
    ]);

    expect(result.success).toBe(true);
    expect(agent.sent.at(-1)?.transcript).toBe("Hold on");
    expect(read()).toContain("Ben [0.0 s to 0.3 s]: Hold on");
    expect(result.metCriteria).toContain('The agent answers after "Hold on"');
  });

  it("only takes silence from an agent that decides itself when to speak", async () => {
    const agent = () => new RoomAgent(() => [REPLY], false);

    await expect(call(agent(), [smallTalk, noAnswer()])).rejects.toThrow(
      UnsupportedCapabilityError,
    );
    const { result } = await call(agent(), [question, answer()]);
    expect(result.success).toBe(true);
  });

  it("takes no answer in time from such an adapter as a failed check", async () => {
    const silent = new RoomAgent(() => [], false);
    const { result } = await call(silent, [question, answer({ within: 0.5 })]);
    expect(result.unmetCriteria).toHaveLength(1);
    expect(result.reasoning).toContain("The agent stayed silent for 0.5 s.");

    const slow = new RoomAgent(() => [{ after: 0.5, seconds: 0.3 }], false);
    slow.responseTimeout = 0.2;
    expect((await call(slow, [question, answer({ within: 1 })])).result.success).toBe(true);
    expect(slow.responseTimeout).toBe(0.2);
  });

  it("times an answer that came in the turn that was cut into", async () => {
    const agent = new TalkingAgent({
      replySeconds: 1.5,
      stopsAfter: 0.2,
      answersAfter: 0.8,
      quietFrames: true,
    });
    const { result } = await call(agent, [
      question,
      interrupt({ cancel: false, user: "Ben", after: 0.3, content: "Hold on" }),
      answer({ within: 0.1 }),
    ]);

    expect(result.unmetCriteria).toEqual(['The agent answers after "Hold on"']);
    expect(result.reasoning).toMatch(/started to speak 0\.[5-9] s after the last word/);
  });

  it("counts from the end of the sound when the adapter sends it at once", async () => {
    const agent = new RoomAgent(() => []);
    const sentAt: number[] = [];
    agent.sendAudio = async () => void sentAt.push(performance.now());
    await call(agent, [smallTalk, noAnswer({ seconds: 0.5 })]);
    // The sound takes 1.1 seconds.
    expect(performance.now() - sentAt[0]!).toBeGreaterThan(1600);
  });

  it("leaves out sound that starts after the time is over", async () => {
    const agent = new RoomAgent(() => [{ after: 0.6, seconds: 0.3 }]);
    const { result } = await call(agent, [smallTalk, noAnswer({ seconds: 0.5 })]);
    expect(result.success).toBe(true);
  });

  it("does not take a lost connection for silence", async () => {
    const agent = new RoomAgent(() => {
      setTimeout(() => agent.close(), 100);
      return [];
    });
    await expect(call(agent, [smallTalk, noAnswer()])).rejects.toThrow("the socket is closed");
  });

  it("fails on a connection lost after the agent spoke", async () => {
    const agent = new RoomAgent(() => [{ after: 0.1, seconds: 0.2 }]);
    const { receiveAudio } = agent;
    // Some adapters answer with empty sound once their line is gone.
    agent.receiveAudio = async (timeout) => {
      const chunk = await receiveAudio.call(agent, timeout).catch(() => tone(0));
      if (chunk.data.length > 0) agent.close();
      return chunk;
    };
    await expect(call(agent, [question, answer()])).rejects.toThrow(
      "The connection to the agent closed",
    );
  });

  it("does not take line noise before a word for the word", async () => {
    const agent = new RoomAgent(() => []);
    Object.assign(agent, { speechRms: 800 });
    const { sendAudio } = agent;
    const noise = tone(0.4).data.slice();
    const samples = new Int16Array(noise.buffer);
    samples.forEach((sample, i) => (samples[i] = sample / 10));
    const word = Buffer.concat([noise, tone(0.3).data]);
    let sent = false;
    agent.sendAudio = async (chunk) => {
      await sendAudio.call(agent, chunk);
      sent = true;
    };
    agent.receiveAudio = async (timeout) => {
      if (sent) {
        sent = false;
        return new AudioChunk({ data: new Uint8Array(word) });
      }
      await sleep(timeout * 1000);
      throw new Error("receiveAudio timed out");
    };
    const { result } = await call(agent, [question, answer({ within: 0.3 })]);
    expect(result.success).toBe(false);
  });

  it("names the people there are when one is not in the scenario", async () => {
    const lines = users([{ user: "Cleo", says: "Hello" }]);
    await expect(call(new RoomAgent(() => []), [lines])).rejects.toThrow(
      'No user simulator is named "Cleo". The scenario has: "Ada", "Ben".',
    );
  });

  it("needs exactly one voice agent", async () => {
    const agents = [new RoomAgent(() => []), new RoomAgent(() => [])];
    await expect(call(agents, [question, answer()])).rejects.toThrow("exactly one voice agent");
  });

  it("listens after a plain user() line too", async () => {
    const agent = new RoomAgent(whenNamed);
    const { result } = await call(agent, [user("Morning all"), noAnswer({ seconds: 0.5 })]);

    expect(result.metCriteria).toContain('The agent stays silent after "Morning all"');
    expect(agent.heard).toHaveLength(1);
  });

  it("asks for a voice when a person has none", async () => {
    const mute = new Person("Cleo");
    mute.voiceifyText = async (text) => ({ role: "user", content: text }) as never;
    const lines = users([{ user: "Cleo", says: "Hello" }]);
    await expect(call([new RoomAgent(() => []), mute], [lines])).rejects.toThrow(
      '"Cleo" has no voice',
    );
  });
});

describe("the options of the steps", () => {
  it("are checked when the script is written", () => {
    expect(() => users([])).toThrow("at least one line");
    expect(() => users([{ user: "Ada", says: "Hi", after: -1 }])).toThrow(RangeError);
    expect(() => interrupt({ user: "Ben", content: "Hold on" })).toThrow("cancel: false");
  });

  it("let a clip take the place of a voice", async () => {
    const agent = new TalkingAgent({ replySeconds: 2, stopsAfter: 0.2 });
    const segment = { speaker: "user" as const, startTime: 0, endTime: 0.3 };
    const clip = join(mkdtempSync(join(tmpdir(), "group-call-")), "cough.wav");
    new VoiceRecordingRuntime({ segments: [{ ...segment, audio: tone(0.3).data }] }).save(clip);
    const { read } = await call(agent, [
      question,
      interrupt({ cancel: false, user: "Ben", after: 0.2, content: clip }),
    ]);
    expect(read()).toContain("Ben [0.0 s to 0.3 s]: (a sound without words)");
  });
});
