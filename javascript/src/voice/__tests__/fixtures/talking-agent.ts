/**
 * In-memory agent that talks in real time and reacts when it is spoken over.
 *
 * The first `sendAudio` of a turn starts a reply; one that arrives while the
 * reply is still being heard is a cut-in and goes to `stopsAfter`.
 */
import { AgentRole } from "../../../domain/agents";
import { VoiceAgentAdapter } from "../../adapter";
import { AudioChunk, PCM16_SAMPLE_RATE, silentChunk } from "../../audio-chunk";
import { AdapterCapabilities } from "../../capabilities";

const PIECE_SECONDS = 0.1;

export interface TalkingAgentOptions {
  /** Length of every reply in seconds. */
  replySeconds: number;
  /** Seconds between the cut-in and the last sound. Unset: the agent talks on. */
  stopsAfter?: number;
  /** Seconds between the last sound and the answer to the cut-in. */
  answersAfter?: number;
  /** Silence that ends a turn, in seconds. Default: 0.25. */
  tailSilence?: number;
  /** Send the whole reply at once, as many providers do. */
  sendsAllAtOnce?: boolean;
  /** Seconds before the first reply starts. */
  startsAfter?: number;
  queuesCallerSound?: boolean;
  nativeCancel?: boolean;
  /** The reply goes on after the native cancel, as it can on a phone line. */
  talksPastCancel?: boolean;
  hearsWhileTalking?: boolean;
  /** Text the provider reports for the whole reply. */
  transcript?: string;
  /** Send silence between the last sound and the answer, as a phone line does. */
  quietFrames?: boolean;
  /** Text the provider reports for the answer, 0.2 seconds after its sound. */
  answerTranscript?: string;
  /** Sets `responseMaxDuration`. */
  maxDuration?: number;
  /** Ends the call right after its answer to the cut-in. */
  hangsUpAfterAnswer?: boolean;
  /** Rejects the cut-in as a dropped connection would. */
  dropsOnCutIn?: boolean;
}

export function tone(seconds: number, transcript?: string): AudioChunk {
  const samples = new Int16Array(Math.round(seconds * PCM16_SAMPLE_RATE));
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.round(4000 * Math.sin((i / PCM16_SAMPLE_RATE) * 440 * 2 * Math.PI));
  }
  return new AudioChunk({ data: new Uint8Array(samples.buffer), transcript });
}

export class TalkingAgent extends VoiceAgentAdapter {
  override role = AgentRole.AGENT;
  readonly capabilities: AdapterCapabilities;
  override readonly hearsWhileTalking: boolean;
  override readonly dropsCancelledReply: boolean;
  callerSoundPlayed?: () => Promise<void>;
  override transcriptGraceWait = 0;
  lastAgentTranscript: string | null = null;

  readonly sent: AudioChunk[] = [];
  readonly sentAt: number[] = [];
  cancels = 0;

  private queue: AudioChunk[] = [];
  private waiter: ((chunk: AudioChunk) => void) | null = null;
  private pacer: ReturnType<typeof setInterval> | undefined;
  private talkingUntil = 0;

  constructor(private readonly options: TalkingAgentOptions) {
    super();
    this.responseTailSilence = options.tailSilence ?? 0.25;
    this.responseMaxDuration = options.maxDuration ?? this.responseMaxDuration;
    if (options.answerTranscript) this.transcriptGraceWait = 1;
    this.dropsCancelledReply = !options.talksPastCancel;
    this.hearsWhileTalking = options.hearsWhileTalking ?? true;
    if (options.queuesCallerSound) {
      this.callerSoundPlayed = async () => {
        const end = this.sentAt.at(-1)! + this.sent.at(-1)!.durationSeconds * 1000;
        await new Promise((resolve) => setTimeout(resolve, end - performance.now()));
      };
    }
    this.capabilities = new AdapterCapabilities({
      interruption: options.nativeCancel ?? false,
      nativeVad: true,
      inputFormats: ["pcm16/24000"],
      outputFormats: ["pcm16/24000"],
    });
  }

  async connect(): Promise<void> {}

  override isConnected(): boolean {
    return !this.agentHungUp;
  }

  async disconnect(): Promise<void> {
    clearInterval(this.pacer);
  }

  async sendAudio(chunk: AudioChunk): Promise<void> {
    const cutIn = performance.now() < this.talkingUntil;
    if (cutIn && this.options.dropsOnCutIn) throw new Error("connection dropped");
    this.sent.push(chunk);
    this.sentAt.push(performance.now());
    const { startsAfter, stopsAfter, answersAfter } = this.options;
    if (!cutIn && startsAfter !== undefined) {
      this.talkingUntil = Infinity;
      setTimeout(() => this.startReply(), startsAfter * 1000);
      return;
    }
    if (!cutIn) return this.startReply();
    if (stopsAfter === undefined) return;
    setTimeout(() => {
      this.stop();
      if (answersAfter !== undefined) {
        if (this.options.quietFrames) {
          const quiet = () => this.deliver(silentChunk(PIECE_SECONDS));
          this.pacer = setInterval(quiet, PIECE_SECONDS * 1000);
        }
        setTimeout(() => this.startAnswer(), answersAfter * 1000);
        if (this.options.hangsUpAfterAnswer) {
          const end = answersAfter + this.options.replySeconds + 0.1;
          setTimeout(() => (this.agentHungUp = true), end * 1000);
        }
      }
    }, stopsAfter * 1000);
  }

  override async interrupt(): Promise<void> {
    this.cancels += 1;
    if (!this.options.talksPastCancel) this.stop();
  }

  receiveAudio(timeout: number): Promise<AudioChunk> {
    const next = this.queue.shift();
    if (next) return Promise.resolve(next);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new Error("receiveAudio timed out"));
      }, timeout * 1000);
      this.waiter = (chunk) => {
        clearTimeout(timer);
        this.waiter = null;
        resolve(chunk);
      };
    });
  }

  private startAnswer(): void {
    clearInterval(this.pacer);
    const { answerTranscript, replySeconds } = this.options;
    this.startReply(answerTranscript, replySeconds + 0.2);
  }

  /** Providers send the text on its own event, after the first sound. */
  private startReply(text = this.options.transcript, textAfter = 0.05): void {
    const { replySeconds, sendsAllAtOnce } = this.options;
    if (text) setTimeout(() => (this.lastAgentTranscript = text), textAfter * 1000);
    this.talkingUntil = performance.now() + replySeconds * 1000;
    let left = Math.round(replySeconds / PIECE_SECONDS);
    const sendPiece = () => {
      if (left-- > 0) this.deliver(tone(PIECE_SECONDS));
      else clearInterval(this.pacer);
    };
    if (sendsAllAtOnce) {
      while (left > 0) sendPiece();
      return;
    }
    sendPiece();
    this.pacer = setInterval(sendPiece, PIECE_SECONDS * 1000);
  }

  private stop(): void {
    clearInterval(this.pacer);
    this.queue = [];
    this.talkingUntil = 0;
    this.agentStoppedTalking();
  }

  private deliver(chunk: AudioChunk): void {
    if (this.waiter) this.waiter(chunk);
    else this.queue.push(chunk);
  }
}
