/**
 * A Pipecat bot clears its peer's playback when it hears the caller.
 * Spec: specs/voice-interruption-reaction.feature
 */
import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { tone } from "../../__tests__/fixtures/talking-agent";
import { agentPlayback } from "../../agent-playback";
import { PipecatAgentAdapter, type PipecatWebSocketLike } from "../../index";
import { buildMediaFrame } from "../twilio-shared";

class BotSocket extends EventEmitter {
  send(): void {}
  close(): void {
    this.emit("close");
  }
}

describe("PipecatAgentAdapter", () => {
  it("drops the sound that did not play yet when the bot sends a clear event", async () => {
    const socket = new BotSocket();
    const adapter = new PipecatAgentAdapter({
      url: "ws://bot.test/ws",
      webSocketFactory: () => socket as unknown as PipecatWebSocketLike,
    });
    const connecting = adapter.connect();
    socket.emit("open");
    await connecting;

    // Half a batch, so it still waits in the adapter.
    const waiting = new Uint8Array(400);
    socket.emit("message", buildMediaFrame("stream-1", waiting));
    const playback = agentPlayback(adapter);
    playback.push(tone(5));
    expect(playback.isPlaying()).toBe(true);

    socket.emit("message", JSON.stringify({ event: "clear", streamSid: "stream-1" }));

    expect(playback.isPlaying()).toBe(false);
    expect(playback.cutShort).toBe(true);
    await expect(adapter.receiveAudio(0.05)).rejects.toThrow();
    await adapter.disconnect();
  });
});
