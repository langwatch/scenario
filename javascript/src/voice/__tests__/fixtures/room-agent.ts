/**
 * In-memory agent in a call with several people. It hears the words of what is
 * sent and `reacts` decides what it says, and when, counted from the first or
 * the last word.
 */
import { tone } from "./talking-agent";
import { AgentRole } from "../../../domain/agents";
import { VoiceAgentAdapter } from "../../adapter";
import type { AudioChunk } from "../../audio-chunk";
import { AdapterCapabilities } from "../../capabilities";
import type { PersonVoice } from "../../group-call";
import { sleep } from "../../utils";

export interface Speech {
  /** Seconds after the last word, or after the first when `duringTalk` is set. */
  after: number;
  seconds: number;
  duringTalk?: boolean;
}

export class RoomAgent extends VoiceAgentAdapter {
  override role = AgentRole.AGENT;
  readonly capabilities = new AdapterCapabilities({ nativeVad: true });
  override readonly responseTailSilence = 0.3;
  override transcriptGraceWait = 0;
  override responseTimeout = 2;
  readonly heard: AudioChunk[] = [];
  private queue: AudioChunk[] = [];
  private isOpen = true;

  constructor(
    private readonly reacts: (words: string) => Speech[],
    override readonly hearsWhileTalking = true,
  ) {
    super();
  }

  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}

  override isConnected(): boolean {
    return this.isOpen;
  }

  close(): void {
    this.isOpen = false;
  }

  /** Takes as long as the sound, as a microphone does. */
  async sendAudio(chunk: AudioChunk): Promise<void> {
    this.heard.push(chunk);
    const speeches = this.reacts(chunk.transcript ?? "");
    const say = ({ after, seconds }: Speech) =>
      setTimeout(() => this.queue.push(tone(seconds)), after * 1000);
    speeches.filter(({ duringTalk }) => duringTalk).forEach(say);
    await sleep(chunk.durationSeconds * 1000);
    speeches.filter(({ duringTalk }) => !duringTalk).forEach(say);
  }

  async receiveAudio(timeout: number): Promise<AudioChunk> {
    const end = performance.now() + timeout * 1000;
    while (performance.now() < end) {
      if (!this.isOpen) throw new Error("the socket is closed");
      const chunk = this.queue.shift();
      if (chunk) return chunk;
      await sleep(10);
    }
    throw new Error("receiveAudio timed out");
  }
}

/** Gets one stream per person. */
export class StreamsAgent extends RoomAgent {
  readonly streams: PersonVoice[][] = [];

  async sendVoices(voices: PersonVoice[]): Promise<void> {
    this.streams.push(voices);
  }
}
