/**
 * OpenAI text-to-speech over the Realtime API, against loopback servers.
 *
 * The websocket and the mint request are real; only their addresses change, so
 * the frames asserted here are the ones OpenAI would receive.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

import { clearTtsCache, synthesize } from "../tts";
import { saidTheText } from "../tts/openai-tts";

const TEXT = "What are your support hours?";
const USAGE = { input_tokens: 12, output_tokens: 34 };
const ANSWER = "We're open Monday through Friday, nine to six.";

type Event = Record<string, unknown>;

const audio = (...bytes: number[]): Event => ({
  type: "response.output_audio.delta",
  delta: Buffer.from(bytes).toString("base64"),
});
const said = (transcript: string): Event => ({
  type: "response.output_audio_transcript.done",
  transcript,
});
const done = (status = "completed", extra: Event = {}): Event => ({
  type: "response.done",
  response: { status, usage: USAGE, ...extra },
});

let http: Server;
let sockets: WebSocketServer;
let script: Event[];
/** How many responses answer the text before `script` is used. */
let answers: number;
let received: Event[];
let dials: { path?: string; auth?: string }[];
let requests: { path?: string; body: unknown }[];

const portOf = (server: { address(): unknown }) =>
  (server.address() as AddressInfo).port;

beforeEach(async () => {
  script = [];
  answers = 0;
  received = [];
  dials = [];
  requests = [];
  http = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += part));
    request.on("end", () => {
      requests.push({ path: request.url, body: JSON.parse(body) });
      response.setHeader("x-langwatch-session-id", "session-1");
      response.end(JSON.stringify({ value: "ek_test" }));
    });
  });
  sockets = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  sockets.on("connection", (socket, request) => {
    dials.push({ path: request.url, auth: request.headers.authorization });
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as Event;
      received.push(message);
      if (message.type !== "response.create") return;
      const events =
        answers-- > 0 ? [audio(9, 9), said(ANSWER), done()] : script;
      for (const event of events) socket.send(JSON.stringify(event));
      const last = events.at(-1)?.type;
      if (last !== "response.done" && last !== "error") socket.close();
    });
  });
  await Promise.all([
    new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve)),
    new Promise<void>((resolve) => sockets.once("listening", resolve)),
  ]);
  vi.stubEnv("OPENAI_API_KEY", "vk-test");
  vi.stubEnv("OPENAI_BASE_URL", `http://127.0.0.1:${portOf(http)}/v1`);
  vi.stubEnv(
    "OPENAI_REALTIME_URL",
    `ws://127.0.0.1:${portOf(sockets)}/v1/realtime?model={model}`,
  );
  clearTtsCache();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  clearTtsCache();
  await Promise.all([
    new Promise((resolve) => http.close(resolve)),
    new Promise((resolve) => sockets.close(resolve)),
  ]);
});

describe("OpenAI TTS", () => {
  it("speaks the text over a minted Realtime session", async () => {
    // The second frame starts halfway through a sample.
    script = [audio(1, 2, 3), audio(4, 5), said(TEXT), done()];

    const chunk = await synthesize(TEXT, "openai/marin");

    expect([...chunk.data]).toEqual([1, 2, 3, 4]);
    expect(chunk.transcript).toBe(TEXT);
    expect(dials).toEqual([
      {
        path: "/v1/realtime?model=gpt-realtime-2.1-mini",
        auth: "Bearer ek_test",
      },
    ]);
    expect(received).toEqual([
      {
        type: "session.update",
        session: {
          type: "realtime",
          audio: {
            output: {
              format: { type: "audio/pcm", rate: 24000 },
              voice: "marin",
            },
          },
        },
      },
      {
        type: "response.create",
        response: {
          conversation: "none",
          input: [],
          output_modalities: ["audio"],
          reasoning: { effort: "minimal" },
          instructions: expect.stringMatching(
            /Say exactly the following:\nWhat are your support hours\?$/,
          ),
        },
      },
    ]);
  });

  it("mints with the TTS model and reports the usage", async () => {
    script = [audio(1, 2), said(TEXT), done()];

    await synthesize(TEXT, "openai/marin");

    expect(requests).toEqual([
      {
        path: "/v1/realtime/client_secrets",
        body: { session: { type: "realtime", model: "gpt-realtime-2.1-mini" } },
      },
      { path: "/v1/realtime/sessions/session-1/usage", body: { usage: USAGE } },
    ]);
  });

  it.each([
    ["nova", "marin"],
    ["onyx", "cedar"],
    ["fable", "ballad"],
  ])("speaks %s as %s and warns", async (voice, spokenWith) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    script = [audio(1, 2), said(TEXT), done()];

    await synthesize(TEXT, `openai/${voice}`);

    expect(received[0]).toMatchObject({
      session: { audio: { output: { voice: spokenWith } } },
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`Set "openai/${spokenWith}"`),
    );
  });

  it.each<[string, Event[], RegExp]>([
    [
      "an error",
      [{ type: "error", error: { message: "bad voice" } }],
      /bad voice/,
    ],
    [
      "an incomplete response",
      [
        audio(1, 2),
        done("incomplete", { status_details: { reason: "content_filter" } }),
      ],
      /incomplete.*content_filter/,
    ],
    ["no audio", [done()], /no audio/],
    ["a closed socket", [audio(1, 2)], /socket closed/],
  ])("throws on %s, and closes the session", async (_case, events, message) => {
    script = events;

    await expect(synthesize(TEXT, "openai/marin")).rejects.toThrow(message);

    expect(requests.at(-1)?.path).toMatch(/\/usage$/);
    // Nothing was cached: the next call dials again.
    script = [audio(1, 2), said(TEXT), done()];
    await synthesize(TEXT, "openai/marin");
    expect(dials).toHaveLength(2);
  });

  it("asks again when the model answers the text", async () => {
    answers = 1;
    script = [audio(1, 2), said(TEXT), done()];

    const chunk = await synthesize(TEXT, "openai/marin");

    expect([...chunk.data]).toEqual([1, 2]);
    expect(dials).toHaveLength(1);
    // Both responses are billed.
    expect(requests.at(-1)?.body).toEqual({
      usage: { input_tokens: 24, output_tokens: 68 },
    });
  });

  it("checks every part the model said", async () => {
    script = [audio(1, 2), said(ANSWER), said(TEXT), done()];

    await expect(synthesize(TEXT, "openai/marin")).rejects.toThrow(
      /did not read the text/,
    );
  });

  it("throws when the model keeps answering the text", async () => {
    answers = 3;

    await expect(synthesize(TEXT, "openai/marin")).rejects.toThrow(
      /did not read the text.*Monday/,
    );

    expect(
      received.filter((event) => event.type === "response.create"),
    ).toHaveLength(3);
  });
});

describe("saidTheText", () => {
  it.each([
    ["Hello, world!", "hello world", true],
    ["OK, thanks.", "Okay, thanks.", true],
    ["Qual é o horário?", "Qual é o horário", true],
    ["営業時間は何時ですか", "営業時間は何時ですか。", true],
    ["[laughs] No way.", "No way.", true],
    ["My order is AC-42, please.", "My order is A C forty-two, please.", true],
    ["48213", "four eight two one three", true],
    ["...", "", true],
    ["What are your hours?", "Sure, I can help with that.", false],
    ["Can you help me reset it?", "Sure, I can help you reset it.", false],
    ["What is 12 times 12?", "One hundred forty-four.", false],
    ["48213", "Sorry, I cannot help", false],
    ["48213", "Okay, let me share that. Four eight two one three.", false],
    ["Hello", "", false],
  ])("%s / %s", (text, spoken, read) => {
    expect(saidTheText(text, spoken)).toBe(read);
  });
});
