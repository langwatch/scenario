/**
 * Voice agent on an open line: the microphone never stops, as in a phone call,
 * and the model alone decides when to speak and when to stop.
 *
 * Works with a full duplex model (`gpt-live-*`, `gemini-live-duplex-*`), which
 * listens while it talks, and with a turn-taking model (`gpt-realtime-*`), which
 * stops as soon as its voice activity detection hears a sound.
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
/** The rate Google listens at. It speaks at 24 kHz, as OpenAI does. */
const GOOGLE_MICROPHONE_RATE = 16_000;

const FORMAT = { type: "audio/pcm", rate: RATE };

interface ServerEvent {
  /** OpenAI. */
  type?: string;
  delta?: string;
  /** Google. */
  event_type?: string;
  data?: string;
  delegation?: { id: string };
  error?: { message?: string };
}

/** Where the APIs differ. */
interface Protocol {
  url: (model: string) => string;
  headers: () => Record<string, string>;
  voice: string;
  open: (init: Required<OpenLineAgentInit>) => object;
  ready: string;
  microphone: (frame: Buffer) => object;
  sound: string;
  /** The server heard the caller, so sound that did not play yet is dropped. */
  callerSpoke?: string;
  close?: object;
}

const openai = {
  url: (path: string) =>
    (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/^http/, "ws") + path,
  headers: () => ({ Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }),
  voice: "marin",
};

const gptLive: Protocol = {
  ...openai,
  url: () => openai.url("/live/sessions"),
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
  microphone: (frame) => ({
    type: "session.input_audio.append",
    audio: frame.toString("base64"),
  }),
  sound: "session.output_audio.delta",
  close: { type: "session.close" },
};

const gptRealtime: Protocol = {
  ...openai,
  url: (model) => openai.url(`/realtime?model=${encodeURIComponent(model)}`),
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
  microphone: (frame) => ({
    type: "input_audio_buffer.append",
    audio: frame.toString("base64"),
  }),
  sound: "response.output_audio.delta",
  callerSpoke: "input_audio_buffer.speech_started",
};

const geminiDuplex: Protocol = {
  url: () =>
    `${process.env.GEMINI_LIVE_URL ?? "wss://generativelanguage.googleapis.com"}/v1beta/interactions/live`,
  headers: () => ({
    "x-goog-api-key": process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? "",
  }),
  voice: "Fola",
  open: ({ model, instructions, voice }) => ({
    event_type: "interaction.create",
    model,
    store: false,
    system_instruction: instructions,
    generation_config: {
      speech_config: [{ voice }],
      audio_config: { input_stream: `audio/pcm;rate=${GOOGLE_MICROPHONE_RATE}` },
    },
  }),
  ready: "interaction.created",
  microphone: (frame) => ({
    event_type: "input.audio.append",
    data: resample(frame, GOOGLE_MICROPHONE_RATE).toString("base64"),
  }),
  sound: "output.audio.append",
  close: { event_type: "interaction.complete" },
};

function protocolOf(model: string): Protocol {
  if (model.includes("gemini-live-duplex")) return geminiDuplex;
  return model.includes("gpt-live") ? gptLive : gptRealtime;
}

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
    this.protocol = protocolOf(init.model);
    this.init = { voice: this.protocol.voice, ...init };
  }

  async connect(): Promise<void> {
    const { url, headers, open, ready } = this.protocol;
    const socket = new WebSocket(url(this.init.model), { headers: headers() });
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
        const type = event.type ?? event.event_type;
        if (type === ready) {
          clearTimeout(timer);
          resolve();
        } else if (type === "error") fail(new Error(event.error?.message));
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
    const type = event.type ?? event.event_type;
    if (type === this.protocol.sound) {
      this.onSound(Buffer.from(event.delta ?? event.data ?? "", "base64"));
    } else if (type === this.protocol.callerSpoke) {
      this.inbox = [];
      this.agentStoppedTalking();
    } else if (type === "session.delegation.created") {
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
        this.send(this.protocol.microphone(this.nextFrame()));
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

/** PCM16 at `rate`, with samples in between read off a straight line. */
function resample(frame: Buffer, rate: number): Buffer {
  const last = frame.length / 2 - 1;
  const out = Buffer.alloc(Math.round((frame.length / 2) * (rate / RATE)) * 2);
  for (let i = 0; i < out.length / 2; i++) {
    const at = (i * RATE) / rate;
    const left = frame.readInt16LE(Math.floor(at) * 2);
    const right = frame.readInt16LE(Math.min(last, Math.floor(at) + 1) * 2);
    out.writeInt16LE(Math.round(left + (right - left) * (at % 1)), i * 2);
  }
  return out;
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
