/**
 * What a listener has heard of the current agent turn, and until when.
 *
 * Providers can send sound faster than it plays, so arrival times say nothing
 * about when the agent went silent for the caller. This models the player at
 * the caller's end: sound plays from the moment it arrives, after the sound
 * already queued, and the queue is emptied when the agent stops.
 *
 * All times are in seconds on the `performance.now()` clock.
 */

import type { VoiceAgentAdapter } from "./adapter";
import {
  AudioChunk,
  PCM16_SAMPLE_RATE,
  PCM16_SAMPLE_WIDTH_BYTES,
} from "./audio-chunk";
import type { Listening } from "./listen";

/** RMS (int16 scale) from which a frame counts as sound on a clean line. */
export const AUDIBLE_RMS = 150;
const FRAME_SECONDS = 0.02;
const BYTES_PER_SECOND = PCM16_SAMPLE_RATE * PCM16_SAMPLE_WIDTH_BYTES;
const FRAME_BYTES = FRAME_SECONDS * BYTES_PER_SECOND;

/** Shortest pause that can lie between a reply and the answer to a cut-in. */
export const ANSWER_PAUSE_SECONDS = 0.4;
/** Sound this long after the caller finished is more than a slow stop. */
const SLOW_STOP_SECONDS = 0.3;
/** An agent still talking this long after a cut-in ended did not stop for it. */
const KEPT_TALKING_SECONDS = 1;

interface PlayedPiece {
  start: number;
  audio: Uint8Array;
}

/** When the caller's sound started and ended. */
export interface CutIn {
  start: number;
  end: number;
}

export interface Reaction {
  timeToSilence: number;
  keptTalking: boolean;
}

export const playbackNow = (): number => performance.now() / 1000;

export class AgentPlayback {
  /** @param speechRms RMS from which the agent counts as talking. */
  constructor(private readonly speechRms = AUDIBLE_RMS) {}

  private pieces: PlayedPiece[] = [];
  private queueEnd = 0;

  /**
   * Keep the turn open until its sound has played, so a cut-in lands while the
   * agent is still talking even when the provider sent the whole reply at once.
   */
  holdTurnOpen = false;

  /** True once the agent stopped with sound still waiting to be played. */
  cutShort = false;

  /** Set when Scenario cancelled the reply: the turn ends with what was heard. */
  cancelled = false;

  /** Set when the next turn may stay silent, and holds what was heard. */
  listening?: Listening;

  /** True when no sound came within `responseTimeout`. */
  timedOut = false;

  /** Set by a turn of the default `call()`, which is the one that can tell. */
  isKnown = false;

  /** Seconds from the last word to the agent's first in this turn, if it spoke. */
  spokeAfter?: number;

  /** Seconds from the end of the cut-in to the sound that {@link takeRest} gives. */
  restAfter?: number;

  /** The caller's last cut-in on this turn. */
  cutIn?: CutIn;

  /** The provider's text for the reply, as far as it is known. */
  replyText?: string;

  /** A late text of an earlier turn can still arrive and pass for the next one. */
  textUnsure = false;

  /** What the agent said after the pause that {@link splitAtCutIn} found. */
  private rest?: AudioChunk;

  startTurn(): void {
    this.pieces = [];
    this.queueEnd = 0;
    this.cutShort = false;
    this.cancelled = false;
    this.timedOut = false;
    this.cutIn = undefined;
    this.replyText = undefined;
  }

  /** Whether the agent talks in `chunk`, and does not just send line noise. */
  isTalk(chunk: AudioChunk): boolean {
    return isAudible(chunk.data, this.speechRms);
  }

  /** When the agent's first word played in this turn. */
  get talkStart(): number | undefined {
    for (const { start } of this.audibleFrames()) return start;
    return undefined;
  }

  /** Queue a sound. Returns when it starts to play. */
  push(chunk: AudioChunk, now = playbackNow()): number {
    const start = Math.max(this.queueEnd, now);
    if (chunk.data.length === 0) return start;
    this.pieces.push({ start, audio: chunk.data });
    this.queueEnd = start + chunk.durationSeconds;
    return start;
  }

  isPlaying(now = playbackNow()): boolean {
    return this.queueEnd > now;
  }

  /** Empty the queue: nothing after `now` reaches the listener. */
  dropUnplayed(now = playbackNow()): void {
    if (!this.isPlaying(now)) return;
    this.pieces = this.pieces.flatMap(({ start, audio }) => {
      const heardSamples = Math.floor((now - start) * PCM16_SAMPLE_RATE);
      if (heardSamples <= 0) return [];
      return [
        {
          start,
          audio: audio.subarray(0, heardSamples * PCM16_SAMPLE_WIDTH_BYTES),
        },
      ];
    });
    this.queueEnd = now;
    this.cutShort = true;
  }

  /** The sound the listener got, without what was dropped. */
  heard(): AudioChunk {
    return joined(this.pieces);
  }

  /**
   * How the agent reacted to {@link cutIn}. A silence of `gap` seconds ends its
   * talking. `undefined` when it was not talking at the cut-in.
   */
  reaction(gap: number): Reaction | undefined {
    const talk = this.talkAfterCutIn(gap);
    if (!talk?.atCutIn || !this.cutIn) return undefined;
    return {
      timeToSilence: Math.max(0, (talk.pause ?? talk.end) - this.cutIn.start),
      keptTalking: talk.end > this.cutIn.end + KEPT_TALKING_SECONDS,
    };
  }

  /**
   * The sound up to the pause after the cut-in. An answer can land in the same
   * turn as the reply it follows, because it came soon or because quiet frames
   * kept the turn open, and an agent that talks on has said something on both
   * sides of the cut-in. The sound after the pause is kept for
   * {@link takeRest}, as the next turn.
   * `undefined` when the turn is one piece that the listener heard in full.
   */
  splitAtCutIn(gap: number): AudioChunk | undefined {
    const pause = this.talkAfterCutIn(gap)?.splitAt;
    if (pause === undefined) return this.cutShort ? this.heard() : undefined;
    const before: PlayedPiece[] = [];
    const after: PlayedPiece[] = [];
    for (const { start, audio } of this.pieces) {
      const samples = Math.round((pause - start) * PCM16_SAMPLE_RATE);
      const cut = Math.max(0, samples) * PCM16_SAMPLE_WIDTH_BYTES;
      if (cut > 0) before.push({ start, audio: audio.subarray(0, cut) });
      if (cut < audio.length) after.push({ start, audio: audio.subarray(cut) });
    }
    this.rest = joined(after);
    this.restAfter = undefined;
    for (const { start } of this.audibleFrames()) {
      if (start < pause || !this.cutIn) continue;
      this.restAfter = start - this.cutIn.end;
      break;
    }
    return joined(before);
  }

  get hasRest(): boolean {
    return this.rest !== undefined;
  }

  takeRest(): AudioChunk | undefined {
    const { rest } = this;
    this.rest = undefined;
    return rest;
  }

  /**
   * When the agent's talking ended after the cut-in and, if it went on after
   * the caller had finished, when its longest pause since the cut-in began.
   * `splitAt` is where the next turn starts, also when it follows a silence
   * that ended the talking. `atCutIn` is false when that silence came first.
   */
  private talkAfterCutIn(
    gap: number,
  ): { atCutIn: boolean; end: number; pause?: number; splitAt?: number } | undefined {
    if (!this.cutIn) return undefined;
    const { start: from, end: callerDone } = this.cutIn;
    let end: number | undefined;
    let pause: number | undefined;
    let longest = ANSWER_PAUSE_SECONDS;
    let moreFollows = false;
    for (const frame of this.audibleFrames()) {
      if (end === undefined && frame.start > from) return undefined;
      if (frame.end > from && end !== undefined) {
        const silence = frame.start - Math.max(end, from);
        const wasSilent = frame.start > from && from - end >= gap;
        if (silence >= gap || wasSilent) {
          moreFollows = true;
          break;
        }
        if (silence >= longest) {
          longest = silence;
          pause = end;
        }
      }
      end = frame.end;
    }
    if (end === undefined) return undefined;
    if (end <= callerDone + SLOW_STOP_SECONDS) pause = undefined;
    return {
      atCutIn: from - end < gap,
      end,
      pause,
      splitAt: pause ?? (moreFollows ? end : undefined),
    };
  }

  private *audibleFrames(): Generator<{ start: number; end: number }> {
    for (const { start, audio } of this.pieces) {
      for (let at = 0; at < audio.length; at += FRAME_BYTES) {
        const frame = audio.subarray(at, at + FRAME_BYTES);
        if (!isAudible(frame, this.speechRms)) continue;
        const frameStart = start + at / BYTES_PER_SECOND;
        yield {
          start: frameStart,
          end: frameStart + frame.length / BYTES_PER_SECOND,
        };
      }
    }
  }
}

function joined(pieces: PlayedPiece[]): AudioChunk {
  const data = new Uint8Array(
    pieces.reduce((total, { audio }) => total + audio.length, 0),
  );
  let offset = 0;
  for (const { audio } of pieces) {
    data.set(audio, offset);
    offset += audio.length;
  }
  return new AudioChunk({ data });
}

/** Seconds of silence before the first sound in `chunk`. */
export function leadingSilence(
  chunk: AudioChunk,
  threshold = AUDIBLE_RMS,
): number | undefined {
  for (let at = 0; at < chunk.data.length; at += FRAME_BYTES) {
    if (isAudible(chunk.data.subarray(at, at + FRAME_BYTES), threshold)) {
      return at / BYTES_PER_SECOND;
    }
  }
  return undefined;
}

function isAudible(frame: Uint8Array, threshold = AUDIBLE_RMS): boolean {
  const samples = frame.length >> 1;
  if (samples === 0) return false;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  let sum = 0;
  for (let i = 0; i < samples; i++) sum += view.getInt16(i * 2, true) ** 2;
  return Math.sqrt(sum / samples) >= threshold;
}

const playbacks = new WeakMap<VoiceAgentAdapter, AgentPlayback>();

/** Drop what an earlier run on this adapter left behind. */
export function forgetAgentPlayback(adapter: VoiceAgentAdapter): void {
  playbacks.delete(adapter);
}

/** The playback of an adapter's current turn, created on first use. */
export function agentPlayback(adapter: VoiceAgentAdapter): AgentPlayback {
  let playback = playbacks.get(adapter);
  if (!playback) {
    playback = new AgentPlayback(adapter.speechRms);
    playbacks.set(adapter, playback);
  }
  return playback;
}
