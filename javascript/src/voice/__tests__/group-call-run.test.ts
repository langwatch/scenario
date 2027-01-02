/**
 * Integration tests for users(), answer() and noAnswer(), through the real
 * executor and an in-memory agent.
 * Spec: specs/voice-group-call.feature
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";

import { PassingJudge } from "./fixtures/passing-judge";
import { RoomAgent, StreamsAgent, type Speech } from "./fixtures/room-agent";
import { TalkingAgent, tone } from "./fixtures/talking-agent";
import { VoicedUser } from "./fixtures/voiced-user";
import { userSimulatorAgent } from "../../agents/user-simulator-agent";
import type { AgentAdapter, AgentInput, ScriptStep } from "../../domain";
import { ScenarioExecution } from "../../execution/scenario-execution";
import {
  answer,
  interrupt,
  judge,
  message,
  noAnswer,
  succeed,
  user,
  users,
} from "../../script";
import { AudioChunk } from "../audio-chunk";
import { UnsupportedCapabilityError } from "../capabilities";
import { createAudioMessage } from "../messages";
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
    const start = result.timeline?.find(({ type }) => type === "agent_start_speaking");
    expect(start).toMatchObject({ latency: result.latency!.measurements[0] });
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

  it("waits for the answer when the hum outlasts the last word", async () => {
    const hum = { after: 0.25, seconds: 0.1, duringTalk: true };
    const agent = new RoomAgent(() => [hum, { after: 0.9, seconds: 0.5 }]);
    const { result } = await call(agent, [question, answer({ within: 1.5 })]);

    const turn = result.audio!.segments.find(({ speaker }) => speaker === "agent")!;
    expect(turn.endTime - turn.startTime).toBeCloseTo(0.6, 1);
  });

  it("times the answer from the end of a sound that is sent at once", async () => {
    const agent = new RoomAgent(() => [REPLY]);
    const { sendAudio } = agent;
    agent.sendAudio = async (chunk) => void sendAudio.call(agent, chunk);
    const { result, read } = await call(agent, [question, answer({ within: 1 })]);

    const [latency] = result.latency!.measurements;
    expect(latency).toBeGreaterThan(0.3);
    expect(latency).toBeLessThan(0.65);
    expect(read()).toContain(`started to speak ${latency!.toFixed(1)} s after`);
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

    const refused = call(agent(), [smallTalk, noAnswer()]);
    await expect(refused).rejects.toThrow(UnsupportedCapabilityError);
    await expect(refused).rejects.toThrow("RoomAgent");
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
    // The sound takes 1.1 seconds. A timer may fire up to a millisecond early.
    expect(performance.now() - sentAt[0]!).toBeGreaterThan(1590);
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

  it("goes by the sound of a reply, not by its messages", async () => {
    const tool = {
      role: "tool" as const,
      content: [
        {
          type: "tool-result" as const,
          toolCallId: "1",
          toolName: "look_up",
          output: { type: "text" as const, value: "42" },
        },
      ],
    };
    const speaksAndLooksUp = new RoomAgent(() => [], false);
    const reply = speaksAndLooksUp.call.bind(speaksAndLooksUp);
    speaksAndLooksUp.receiveAudio = async () => tone(0.3);
    speaksAndLooksUp.call = async (input) => [(await reply(input)) as ModelMessage, tool];
    expect((await call(speaksAndLooksUp, [question, answer()])).result.success).toBe(true);

    const empty = new RoomAgent(() => [], false);
    empty.receiveAudio = async () => tone(0);
    expect((await call(empty, [question, answer()])).result.success).toBe(false);
  });

  it.each([true, false])(
    "refuses an adapter that replaces call(), hearsWhileTalking: %s",
    async (hearsWhileTalking) => {
      const agent = new RoomAgent(() => [], hearsWhileTalking);
      agent.call = async () => createAudioMessage(tone(0.3), "assistant");
      await expect(call(agent, [question, answer()])).rejects.toThrow("RoomAgent replaces call()");
    },
  );

  it.each([true, false])(
    "times a reply from its first word, not from the quiet before it, hearsWhileTalking: %s",
    async (hearsWhileTalking) => {
      const agent = new RoomAgent(() => [], hearsWhileTalking);
      const quiet = new Uint8Array(0.4 * 48_000);
      const reply = new AudioChunk({
        data: Buffer.concat([quiet, tone(0.1).data, quiet, quiet, quiet]),
      });
      const { receiveAudio } = agent;
      const replies = [reply];
      agent.receiveAudio = async (timeout) => replies.shift() ?? receiveAudio.call(agent, timeout);
      const script = hearsWhileTalking
        ? [answer({ within: 0.2 }), smallTalk, noAnswer({ seconds: 0.3 })]
        : [question, answer({ within: 0.2 })];
      const { result } = await call(agent, script);
      expect(result.success).toBe(false);
      expect(result.unmetCriteria).toHaveLength(1);
    },
  );

  it("hears a word in a sound that is mostly quiet", async () => {
    const agent = new RoomAgent(() => []);
    Object.assign(agent, { speechRms: 800 });
    const data = Buffer.concat([tone(0.1).data, new Uint8Array(1.3 * 48_000)]);
    const { receiveAudio } = agent;
    const replies = [new AudioChunk({ data })];
    agent.receiveAudio = async (timeout) => replies.shift() ?? receiveAudio.call(agent, timeout);
    const { result } = await call(agent, [smallTalk, noAnswer({ seconds: 0.5 })]);
    expect(result.success).toBe(false);
  });

  it("passes on an error in receiving, also when it comes late", async () => {
    const agent = new RoomAgent(() => []);
    agent.receiveAudio = async () => {
      await sleep(160);
      throw new Error("audio decode failed");
    };
    await expect(call(agent, [smallTalk, noAnswer()])).rejects.toThrow("audio decode failed");
  });

  it("refuses a second check of the same words", async () => {
    const script = [smallTalk, noAnswer({ seconds: 0.3 }), noAnswer({ seconds: 0.3 })];
    await expect(call(new RoomAgent(() => []), script)).rejects.toThrow("Nothing was said since");
  });

  it("puts the events of people who overlap in order", async () => {
    const overlap = users([
      { user: "Ada", says: "Hi" },
      { user: "Ben", says: "Hello", after: 0.1 },
    ]);
    const { result } = await call(new RoomAgent(() => []), [overlap, noAnswer({ seconds: 0.3 })]);
    const events = result.timeline!.map(({ type, metadata }) => [type, metadata?.user]);
    expect(events).toEqual([
      ["user_start_speaking", "Ada"],
      ["user_start_speaking", "Ben"],
      ["user_stop_speaking", "Ada"],
      ["user_stop_speaking", "Ben"],
    ]);
  });

  it("does not count an agent that left the call as silent", async () => {
    const agent = new RoomAgent(() => []);
    agent.agentHungUp = true;
    const { result } = await call(agent, [smallTalk, noAnswer({ seconds: 0.3 })]);
    expect(result.reasoning).toContain("The agent left the call and said nothing.");

    const closed = new RoomAgent(() => []);
    const hangUp: ScriptStep = () => {
      closed.agentHungUp = true;
      closed.close();
    };
    const script = [hangUp, smallTalk, noAnswer(), question, answer()];
    expect((await call(closed, script)).result.unmetCriteria).toHaveLength(2);
  });

  it("can try a check again after an error in sending", async () => {
    const agent = new RoomAgent(() => [REPLY]);
    const { sendAudio } = agent;
    let isBroken = true;
    agent.sendAudio = async (chunk) => {
      if (isBroken) throw new Error("the socket is busy");
      await sendAudio.call(agent, chunk);
    };
    const tryTwice: ScriptStep = async (state, executor) => {
      await expect(answer()(state, executor)).rejects.toThrow("the socket is busy");
      isBroken = false;
      await answer()(state, executor);
    };
    expect((await call(agent, [question, tryTwice])).result.success).toBe(true);
  });

  it("refuses to check words that the agent cannot hear", async () => {
    const agent = () => new RoomAgent(() => []);
    await expect(call(agent(), [smallTalk, question, answer()])).rejects.toThrow(
      "did not hear the last user turn yet",
    );
    const typed = message({ role: "user", content: "Scout, are you there?" });
    await expect(call(agent(), [typed, noAnswer()])).rejects.toThrow("has no sound");
    const empty = message(createAudioMessage(tone(0), "user"));
    await expect(call(agent(), [empty, noAnswer()])).rejects.toThrow("has no sound");
    const context = message({ role: "system", content: "It is Monday." });
    await expect(call(agent(), [question, context, noAnswer()])).rejects.toThrow(
      "right after the user turn",
    );
  });

  it("passes on an error in sending that follows a missed answer", async () => {
    const agent = new RoomAgent(() => [], false);
    const { sendAudio } = agent;
    agent.sendAudio = async (chunk) => {
      if (agent.heard.length > 0) throw new Error("the socket is closed");
      await sendAudio.call(agent, chunk);
    };
    const script = [question, answer({ within: 0.3 }), question, answer({ within: 0.3 })];
    await expect(call(agent, script)).rejects.toThrow("the socket is closed");
  });

  it("keeps the words that an adapter puts on its sound", async () => {
    const agent = new RoomAgent(() => [REPLY]);
    const { receiveAudio } = agent;
    agent.receiveAudio = async (timeout) => {
      const { data } = await receiveAudio.call(agent, timeout);
      return new AudioChunk({ data, transcript: "42 people" });
    };
    const { read } = await call(agent, [question, answer()]);
    expect(read()).toContain("42 people");
  });

  it("lists a failed check when the script ends the run itself", async () => {
    const { result } = await call(new RoomAgent(() => [REPLY]), [
      smallTalk,
      noAnswer({ seconds: 1 }),
      succeed(),
    ]);
    expect(result.success).toBe(false);
    expect(result.criteria?.map(({ status }) => status)).toEqual(["failed"]);
  });

  it("finds a user simulator by the name in its options", async () => {
    const cleo = userSimulatorAgent({ name: "Cleo", voice: "openai/marin" });
    Object.assign(cleo, { _synthesize: async () => tone(0.3) });
    const { read } = await call(
      [new RoomAgent(() => []), cleo],
      [users([{ user: "Cleo", says: "Hello" }]), noAnswer({ seconds: 0.3 })],
    );
    expect(read()).toContain("Cleo [0.0 s to 0.3 s]: Hello");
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
    expect(() => answer({ within: NaN })).toThrow(RangeError);
    expect(() => noAnswer({ seconds: Infinity })).toThrow(RangeError);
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

    const typo = interrupt({ cancel: false, user: "Bne", content: clip });
    await expect(
      call(new TalkingAgent({ replySeconds: 1 }), [question, typo]),
    ).rejects.toThrow('No user simulator is named "Bne"');
  });
});
