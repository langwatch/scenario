/**
 * After a cut-in, the rest of the cancelled reply is not read as the answer.
 * The server sends a reply faster than it is spoken, so sound of the cancelled
 * reply is still on its way when `response.cancel` goes out.
 */

import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type WebSocket from "ws";

import { AudioChunk } from "../../audio-chunk";
import { OpenAIRealtimeAgentAdapter } from "../openai-realtime";

class FakeWS extends EventEmitter {
  sent: string[] = [];

  send(message: string): void {
    this.sent.push((JSON.parse(message) as { type: string }).type);
  }

  close(): void {
    this.emit("close");
  }

  receive(...events: unknown[]): void {
    for (const event of events) {
      this.emit("message", Buffer.from(JSON.stringify(event)));
    }
  }
}

const sound = (value: number) => ({
  type: "response.output_audio.delta",
  delta: Buffer.alloc(960, Uint8Array.from([value, 0])).toString("base64"),
});
const said = (transcript: string) => ({
  type: "response.output_audio_transcript.done",
  transcript,
});
const question = () => new AudioChunk({ data: new Uint8Array(960) });

async function connected() {
  const ws = new FakeWS();
  const adapter = new OpenAIRealtimeAgentAdapter({
    apiKey: "test-key",
    mint: false,
    wsFactory: () => {
      queueMicrotask(() => ws.emit("open"));
      return ws as unknown as WebSocket;
    },
  });
  await adapter.connect();
  ws.sent = [];
  return { adapter, ws };
}

describe("OpenAIRealtimeAgentAdapter.interrupt", () => {
  it("drops the rest of the cancelled reply", async () => {
    const { adapter, ws } = await connected();
    ws.receive({ type: "response.created" }, sound(1), sound(1));
    expect((await adapter.receiveAudio(1)).data[0]).toBe(1);

    await adapter.interrupt();
    await adapter.sendAudio(question());
    ws.receive(
      said("the old reply"),
      { type: "response.done" },
      { type: "response.created" },
      said("the new reply"),
      sound(2),
    );

    expect((await adapter.receiveAudio(1)).data[0]).toBe(2);
    expect(adapter.lastAgentTranscript).toBe("the new reply");
    expect(ws.sent.filter((type) => type === "response.cancel")).toHaveLength(1);
    expect(ws.sent.filter((type) => type === "response.create")).toHaveLength(1);
  });

  it("ends the turn of the cancelled reply without sound", async () => {
    const { adapter, ws } = await connected();
    ws.receive({ type: "response.created" }, sound(1), sound(1));
    await adapter.receiveAudio(1);

    await adapter.interrupt();
    ws.receive(said("the old reply"), { type: "response.done" });

    expect((await adapter.receiveAudio(1)).data).toHaveLength(0);
    expect(adapter.lastAgentTranscript).toBeNull();
  });

  it("does not fail when the reply was complete before the cancel", async () => {
    const { adapter, ws } = await connected();
    ws.receive(
      { type: "response.created" },
      sound(1),
      { type: "response.done" },
    );
    await adapter.receiveAudio(1);

    await adapter.interrupt();
    await adapter.sendAudio(question());
    ws.receive(
      {
        type: "error",
        error: {
          code: "response_cancel_not_active",
          message: "Cancellation failed: no active response found",
        },
      },
      { type: "response.created" },
      sound(2),
    );

    expect((await adapter.receiveAudio(1)).data[0]).toBe(2);
  });
});
