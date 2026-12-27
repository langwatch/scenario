/**
 * Voice agent on an open line: the microphone never stops, as in a phone call,
 * and the model alone decides when to speak and when to stop.
 *
 * Works with a full duplex model (`gpt-live-*`), which listens while it talks,
 * and with a turn-taking model (`gpt-realtime-*`), which stops as soon as its
 * voice activity detection hears a sound.
 */
import { AgentRole, voice } from "@langwatch/scenario";
import { WebSocket } from "ws";

const RATE = voice.PCM16_SAMPLE_RATE;
const FRAME_MS = 20;
const FRAME_BYTES = (RATE * 2 * FRAME_MS) / 1000;
/** RMS (int16 scale) from which a frame counts as sound. */
const AUDIBLE_RMS = 150;
/** Pauses up to this long are passed on, longer ones end the turn. */
const PAUSE_MS = 300;
const CONNECT_TIMEOUT_MS = 30_000;

const FORMAT = { type: "audio/pcm", rate: RATE };

interface ServerEvent {
  type: string;
  delta?: string;
  delegation?: { id: string };
  error?: { message?: string };
}

/** Where the two APIs differ. */
interface Protocol {
  path: (model: string) => string;
  open: (init: Required<OpenLineAgentInit>) => object;
  ready: string;
  microphone: string;
  sound: string;
  /** The server heard the caller, so sound that did not play yet is dropped. */
  callerSpoke?: string;
  close?: object;
}

const fullDuplex: Protocol = {
  path: () => "/live/sessions",
  open: ({ model, instructions, voice }) => ({
    type: "session.start",
    session: {
      model,
      instructions,
      delegation: { type: "client" },
      store: false,
      audio: { format: FORMAT, output: { voice } },
    },
  }),
  ready: "session.started",
  microphone: "session.input_audio.append",
  sound: "session.output_audio.delta",
  close: { type: "session.close" },
};

const turnTaking: Protocol = {
  path: (model) => `/realtime?model=${encodeURIComponent(model)}`,
  open: ({ instructions, voice }) => ({
    type: "session.update",
    session: {
      type: "realtime",
      instructions,
      reasoning: { effort: "none" },
      audio: {
        input: {
          format: FORMAT,
          turn_detection: { type: "server_vad", silence_duration_ms: 300 },
        },
        output: { format: FORMAT, voice },
      },
    },
  }),
  ready: "session.updated",
  microphone: "input_audio_buffer.append",
  sound: "response.output_audio.delta",
  callerSpoke: "input_audio_buffer.speech_started",
};

export interface OpenLineAgentInit {
  model: string;
  instructions: string;
  voice?: string;
}

export class OpenLineAgent extends voice.VoiceAgentAdapter {
  override role = AgentRole.AGENT;
  override responseTailSilence = 0.8;
  override readonly capabilities = new voice.AdapterCapabilities({
    interruption: false,
    nativeVad: true,
    inputFormats: ["pcm16/24000"],
    outputFormats: ["pcm16/24000"],
  });

  private readonly init: Required<OpenLineAgentInit>;
  private readonly protocol: Protocol;
  private socket?: WebSocket;
  private failure?: Error;
  private microphone?: ReturnType<typeof setInterval>;
  private clip?: { sound: Buffer; sent: () => void };
  private inbox: voice.AudioChunk[] = [];
  private wake?: () => void;
  private lastSoundAt = 0;

  constructor(init: OpenLineAgentInit) {
    super();
    this.init = { voice: "marin", ...init };
    this.protocol = init.model.includes("gpt-live") ? fullDuplex : turnTaking;
  }

  async connect(): Promise<void> {
    const { path, open, ready } = this.protocol;
    const baseUrl = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1";
    const socket = new WebSocket(
      baseUrl.replace(/^http/, "ws") + path(this.init.model),
      { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` } },
    );
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        fail(new Error("the agent did not open the session in time"));
        socket.terminate();
      }, CONNECT_TIMEOUT_MS);
      const fail = (error: Error) => {
        clearTimeout(timer);
        this.failure ??= error;
        this.clip?.sent();
        this.wake?.();
        reject(error);
      };
      socket.on("error", fail);
      socket.on("close", () => fail(new Error("the agent's connection closed")));
      socket.on("open", () => this.send(open(this.init)));
      socket.on("message", (raw) => {
        const event = JSON.parse(raw.toString()) as ServerEvent;
        if (event.type === ready) {
          clearTimeout(timer);
          resolve();
        } else if (event.type === "error") fail(new Error(event.error?.message));
        else this.onEvent(event);
      });
    });
    this.openMicrophone();
  }

  async disconnect(): Promise<void> {
    clearInterval(this.microphone);
    const { socket } = this;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const closed = new Promise((resolve) => socket.once("close", resolve));
    if (this.protocol.close) this.send(this.protocol.close);
    else socket.close();
    setTimeout(() => socket.close(), 2000).unref();
    await closed;
  }

  /** Plays the caller's sound into the microphone at speaking pace. */
  async sendAudio(chunk: voice.AudioChunk): Promise<void> {
    if (this.failure) throw this.failure;
    // Not listening means a new turn: what the agent said since is over.
    if (!this.wake) this.inbox = [];
    await new Promise<void>((sent) => {
      this.clip = { sound: Buffer.from(chunk.data), sent };
    });
    if (this.failure) throw this.failure;
  }

  async receiveAudio(timeout: number): Promise<voice.AudioChunk> {
    if (this.inbox.length === 0 && !this.failure) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeout * 1000);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = undefined;
    }
    const chunk = this.inbox.shift();
    if (chunk) return chunk;
    throw this.failure ?? new Error(`no sound for ${timeout} s`);
  }

  private onEvent(event: ServerEvent): void {
    if (event.type === this.protocol.sound) {
      this.onSound(Buffer.from(event.delta ?? "", "base64"));
    } else if (event.type === this.protocol.callerSpoke) {
      this.inbox = [];
      this.agentStoppedTalking();
    } else if (event.type === "session.delegation.created") {
      this.send({
        type: "session.commentary.append",
        delegation_id: event.delegation?.id,
        content: "There is nothing to look up. Answer from your instructions.",
      });
    }
  }

  /** An open line also carries silence, which would keep the turn open. */
  private onSound(sound: Buffer): void {
    if (rms(sound) >= AUDIBLE_RMS) this.lastSoundAt = Date.now();
    else if (Date.now() - this.lastSoundAt > PAUSE_MS) return;
    this.inbox.push(new voice.AudioChunk({ data: new Uint8Array(sound) }));
    this.wake?.();
  }

  private openMicrophone(): void {
    const openedAt = performance.now();
    let frames = 0;
    this.microphone = setInterval(() => {
      while (frames * FRAME_MS < performance.now() - openedAt) {
        frames += 1;
        this.send({
          type: this.protocol.microphone,
          audio: this.nextFrame().toString("base64"),
        });
      }
    }, FRAME_MS / 2);
  }

  private nextFrame(): Buffer {
    const frame = roomTone();
    if (this.clip) {
      const { sound, sent } = this.clip;
      sound.copy(frame, 0, 0, FRAME_BYTES);
      this.clip = { sound: sound.subarray(FRAME_BYTES), sent };
      if (this.clip.sound.length === 0) {
        this.clip = undefined;
        sent();
      }
    }
    return frame;
  }

  private send(event: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(event));
    }
  }
}

/** The faint noise of a quiet room. */
function roomTone(): Buffer {
  const frame = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i += 2) {
    frame.writeInt16LE(Math.round((Math.random() - 0.5) * 12), i);
  }
  return frame;
}

function rms(sound: Buffer): number {
  const samples = sound.length >> 1;
  let sum = 0;
  for (let i = 0; i < samples; i++) sum += sound.readInt16LE(i * 2) ** 2;
  return Math.sqrt(sum / Math.max(1, samples));
}
