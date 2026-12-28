/**
 * `interrupt({ cancel: false })` through whole runs on real adapters, against
 * a fake Pipecat bot on a local socket and a fake ElevenLabs conversation.
 * Spec: specs/voice-interruption-reaction.feature
 */
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";

import { FakeWebSocket, makeFakeConv } from "./fixtures/fake-elevenlabs-conversation";
import { ScenarioExecution } from "../../../execution/scenario-execution";
import {
  agent as agentTurn,
  answer,
  interrupt,
  judge,
  noAnswer,
  user,
  users,
} from "../../../script";
import { PassingJudge } from "../../__tests__/fixtures/passing-judge";
import { tone } from "../../__tests__/fixtures/talking-agent";
import { VoicedUser } from "../../__tests__/fixtures/voiced-user";
import type { VoiceAgentAdapter } from "../../adapter";
import {
  ElevenLabsAgentAdapter,
  PipecatAgentAdapter,
  TwilioAgentAdapter,
} from "../../index";
import { buildMediaFrame, pcm16ToMulaw } from "../twilio-shared";

const FRAME_MS = 20;

interface Bot {
  socket: WebSocket;
  say(seconds: number, done?: () => void): void;
  quiet(seconds: number, done?: () => void): void;
  stop(): void;
}

function callWithCutIn(agent: VoiceAgentAdapter) {
  return new ScenarioExecution(
    {
      name: "speak over the agent",
      description: "The caller asks something else while the agent reads a list",
      agents: [agent, new VoicedUser(), new PassingJudge()],
    },
    [
      user("Read me the list"),
      interrupt({ cancel: false, after: 0.6, content: "Which one is in Ghent?" }),
      agentTurn(),
      judge(),
    ],
    "test-batch-id",
  );
}

/** Calls `send` for every 20 ms of `seconds`, then `done`. */
function play(seconds: number, send: () => void, done?: () => void) {
  let left = Math.round((seconds * 1000) / FRAME_MS);
  const timer = setInterval(() => {
    if (left-- > 0) return send();
    clearInterval(timer);
    done?.();
  }, FRAME_MS);
  return () => clearInterval(timer);
}

describe("a Pipecat bot that is spoken over", () => {
  let server: WebSocketServer;
  afterEach(() => server.close());

  /** Reads a list, and calls `onCutIn` for the first sound it hears meanwhile. */
  async function startBot(
    onCutIn: (bot: Bot) => void,
  ) {
    server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((resolve) => server.once("listening", resolve));
    let heard = 0;
    server.on("connection", (socket) => {
      const speech = Buffer.from(pcm16ToMulaw(toneAt8k()));
      const silence = Buffer.alloc(160, 0xff);
      const send = (frame: Buffer) => () => socket.send(buildMediaFrame("stream-1", frame));
      let stop = () => {};
      const bot: Bot = {
        socket,
        say: (seconds, done) => (stop = play(seconds, send(speech), done)),
        quiet: (seconds, done) => (stop = play(seconds, send(silence), done)),
        stop: () => stop(),
      };
      let talking = false;
      let cutIn = false;
      socket.on("message", (raw) => {
        const { event } = JSON.parse(raw.toString()) as { event: string };
        if (event === "mark") {
          heard += 1;
          if (!talking) bot.say(5);
          talking = true;
        } else if (event === "media" && talking && !cutIn) {
          cutIn = true;
          onCutIn(bot);
        }
      });
    });
    const { port } = server.address() as AddressInfo;
    const adapter = new PipecatAgentAdapter({ url: `ws://127.0.0.1:${port}` });
    adapter.responseTailSilence = 0.4;
    return { adapter, heard: () => heard };
  }

  it("gets its late answer as a turn of its own", async () => {
    const { adapter, heard } = await startBot((bot) => {
      setTimeout(() => {
        bot.stop();
        bot.socket.send(JSON.stringify({ event: "clear", streamSid: "stream-1" }));
        bot.quiet(0.8, () => bot.say(1));
      }, 200);
    });

    const result = await callWithCutIn(adapter).execute();

    expect(heard()).toBe(2);
    expect(result.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    const cutIn = result.timeline?.find((event) => event.type === "user_interrupt");
    expect(cutIn?.timeToSilence).toBeGreaterThan(0.1);
    expect(cutIn?.timeToSilence).toBeLessThan(0.6);
    expect(cutIn?.keptTalking).toBe(false);
  }, 20_000);

  it("fails the run when it crashes during the cut-in", async () => {
    const { adapter } = await startBot((bot) => {
      bot.stop();
      bot.socket.terminate();
    });

    await expect(callWithCutIn(adapter).execute()).rejects.toThrow(
      "connection to the agent closed",
    );
  }, 20_000);
});

describe("a Pipecat bot in a call with two people", () => {
  let server: WebSocketServer;
  afterEach(() => server.close());

  it("is heard while they talk, and its line noise is not taken for speech", async () => {
    server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((resolve) => server.once("listening", resolve));
    const speech = Buffer.from(pcm16ToMulaw(toneAt8k()));
    const silence = Buffer.alloc(160, 0xff);
    let turns = 0;
    let talking = false;
    let line: ReturnType<typeof setInterval>;
    server.on("connection", (socket) => {
      line = setInterval(() => {
        socket.send(buildMediaFrame("stream-1", talking ? speech : silence));
      }, FRAME_MS);
      socket.on("message", (raw) => {
        if (JSON.parse(raw.toString()).event !== "mark" || ++turns !== 2) return;
        setTimeout(() => (talking = true), 500);
        setTimeout(() => (talking = false), 1300);
      });
    });
    const { port } = server.address() as AddressInfo;
    const agent = new PipecatAgentAdapter({ url: `ws://127.0.0.1:${port}` });
    agent.responseTailSilence = 0.4;
    const [ada, ben] = [new VoicedUser(), new VoicedUser()];
    ada.name = "Ada";
    ben.name = "Ben";

    const result = await new ScenarioExecution(
      {
        name: "two people and a bot",
        description: "Ada and Ben greet each other, then Ada asks the bot",
        agents: [agent, ada, ben, new PassingJudge()],
      },
      [
        users([
          { user: "Ada", says: "Hi Ben" },
          { user: "Ben", says: "Morning, Ada" },
        ]),
        noAnswer({ seconds: 1 }),
        users([{ user: "Ada", says: "How many signed up?" }]),
        answer(),
        judge(),
      ],
      "test-batch-id",
    ).execute();
    clearInterval(line!);

    expect(result.reasoning).toBe("voice turn completed");
    expect(result.success).toBe(true);
    const reply = result.audio!.segments.find(({ speaker }) => speaker === "agent")!;
    expect(reply.endTime - reply.startTime).toBeGreaterThan(0.7);
    expect(reply.endTime - reply.startTime).toBeLessThan(1.5);
    expect(result.latency?.measurements[0]).toBeGreaterThan(0.3);
    expect(result.latency?.measurements[0]).toBeLessThan(0.9);
  }, 20_000);
});

describe("an ElevenLabs agent that is spoken over", () => {
  it("keeps the text of its answer apart from the reply it broke off", async () => {
    const fake = makeFakeConv();
    const adapter = new ElevenLabsAgentAdapter({
      agentId: "agt",
      apiKey: "sk",
      webSocketFactory: fake.webSocketFactory,
      conversationClient: fake.conversationClient,
    });
    adapter.responseTailSilence = 0.3;

    const speech = Buffer.from(tone(FRAME_MS / 1000).data).toString("base64");
    const emit = (event: object) =>
      fake.socket.current!.emit("message", Buffer.from(JSON.stringify(event)));
    const say = (seconds: number, id: number, done?: () => void) =>
      play(
        seconds,
        () => emit({ type: "audio", audio_event: { audio_base_64: speech, event_id: id } }),
        done,
      );
    const text = (agent_response: string) =>
      emit({ type: "agent_response", agent_response_event: { agent_response } });

    let stop: (() => void) | undefined;
    let cutIn = false;
    let startedAt = 0;
    const onCallerSound = () => {
      if (!stop) {
        startedAt = performance.now();
        stop = say(5, 1);
        text("Contoso is in Bruges, Fabrikam is in Antwerp");
      } else if (!cutIn && performance.now() - startedAt > 500) {
        cutIn = true;
        setTimeout(() => {
          stop?.();
          emit({ type: "interruption", interruption_event: { event_id: 1 } });
          setTimeout(() => {
            say(0.8, 2, () => setTimeout(() => text("Litware is in Ghent"), 500));
          }, 700);
        }, 200);
      }
    };
    const send = FakeWebSocket.prototype.send;
    const execution = callWithCutIn(adapter);
    const connect = adapter.connect.bind(adapter);
    adapter.connect = async () => {
      await connect();
      const socket = fake.socket.current!;
      socket.send = (data: string) => {
        send.call(socket, data);
        const { user_audio_chunk } = JSON.parse(data) as { user_audio_chunk?: string };
        if (!user_audio_chunk) return;
        if (Buffer.from(user_audio_chunk, "base64").some((byte) => byte !== 0)) onCallerSound();
      };
    };

    const result = await execution.execute();

    const agentTurns = result.audio!.segments.filter((s) => s.speaker === "agent");
    expect(agentTurns).toHaveLength(2);
    expect(agentTurns[0]!.transcript ?? "").not.toContain("Litware");
    expect(agentTurns[1]!.transcript).toBe("Litware is in Ghent");
  }, 20_000);
});

describe("TwilioAgentAdapter", () => {
  const twilio = (speechGate?: { rmsThreshold: number } | false) =>
    new TwilioAgentAdapter({
      phoneNumber: "+15550100",
      accountSid: "AC0",
      authToken: "token",
      publicBaseUrl: "https://agent.test",
      speechGate,
    } as ConstructorParameters<typeof TwilioAgentAdapter>[0]);

  it("counts sound as talking from the limit of its speech gate", () => {
    expect(twilio().speechRms).toBe(800);
    expect(twilio(false).speechRms).toBe(800);
    expect(twilio({ rmsThreshold: 500 }).speechRms).toBe(500);
  });
});

/** 20 ms of a 440 Hz tone, PCM16 at 8 kHz. */
function toneAt8k(): Uint8Array {
  const samples = Int16Array.from({ length: 160 }, (_, i) =>
    Math.round(4000 * Math.sin((i / 8000) * 440 * 2 * Math.PI)),
  );
  return new Uint8Array(samples.buffer);
}
