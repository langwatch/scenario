/**
 * Several people in one call: their lines laid out in time, mixed into one
 * sound, and labelled for whoever reads the conversation afterwards.
 *
 * The labels stay out of the sound's own transcript, so an agent under test is
 * never told who speaks.
 */
import type { ModelMessage } from "ai";

import type { VoiceAgentAdapter } from "./adapter";
import {
  AudioChunk,
  PCM16_SAMPLE_RATE,
  PCM16_SAMPLE_WIDTH_BYTES,
} from "./audio-chunk";
import { createAudioMessage, extractTranscript } from "./messages";

/** Pause between two people who take turns. */
const TURN_PAUSE_SECONDS = 0.5;

/** One person's sound within a stretch of talk. */
export interface PersonVoice {
  /** The name of the user simulator who speaks. */
  user: string;
  /** Seconds from the start of the stretch until this person starts. */
  startsAt: number;
  /** The sound, with the words as its transcript. */
  audio: AudioChunk;
}

/** One line of a `users()` step. */
export interface PersonLine {
  /** The `name` of the user simulator who says it. */
  user: string;
  says: string;
  /**
   * Seconds from the start of the line before until this one starts. Use it to
   * let people talk at the same time. Default: 0.5 s after that line ends.
   */
  after?: number;
}

/** A line before it has its place in time. */
export interface VoicedLine {
  user: string;
  audio: AudioChunk;
  after?: number;
}

/** What the people said, by the message that carries it. */
const voicesByMessage = new WeakMap<ModelMessage, PersonVoice[]>();

/** Each person's sound in a message made by {@link groupMessage}. */
export function voicesOf(message: ModelMessage | undefined): PersonVoice[] | undefined {
  return message && voicesByMessage.get(message);
}

/** Puts lines one after another, or `after` seconds into the line before. */
export function layOut(lines: VoicedLine[]): PersonVoice[] {
  const voices: PersonVoice[] = [];
  for (const { user, audio, after } of lines) {
    const previous = voices.at(-1);
    let startsAt = 0;
    if (previous) {
      const next = previous.audio.durationSeconds + TURN_PAUSE_SECONDS;
      startsAt = previous.startsAt + (after ?? next);
    }
    voices.push({ user, startsAt, audio });
  }
  return voices;
}

/** All voices in one sound, as one microphone in the room hears them. */
export function mix(voices: PersonVoice[]): AudioChunk {
  const tracks = voices.map(({ startsAt, audio: { data } }) => ({
    from: Math.round(startsAt * PCM16_SAMPLE_RATE),
    length: Math.floor(data.length / PCM16_SAMPLE_WIDTH_BYTES),
    samples: new DataView(data.buffer, data.byteOffset, data.byteLength),
  }));
  const total = Math.max(0, ...tracks.map(({ from, length }) => from + length));
  const sum = new Int32Array(total);
  for (const { from, length, samples } of tracks) {
    for (let at = 0; at < length; at++) {
      const sample = samples.getInt16(at * PCM16_SAMPLE_WIDTH_BYTES, true);
      sum[from + at] = (sum[from + at] ?? 0) + sample;
    }
  }
  const data = new Uint8Array(total * PCM16_SAMPLE_WIDTH_BYTES);
  const out = new DataView(data.buffer);
  sum.forEach((sample, at) => {
    const clipped = Math.max(-32768, Math.min(32767, sample));
    out.setInt16(at * PCM16_SAMPLE_WIDTH_BYTES, clipped, true);
  });
  const words = voices.flatMap(({ audio }) => audio.transcript ?? []);
  return new AudioChunk({ data, transcript: words.join(" ") || undefined });
}

/** The user message for a stretch of talk. Its text says who spoke when. */
export function groupMessage(voices: PersonVoice[]): ModelMessage {
  const text = voices
    .map(({ user, startsAt, audio }) => {
      const endsAt = startsAt + audio.durationSeconds;
      const time = `${startsAt.toFixed(1)} s to ${endsAt.toFixed(1)} s`;
      return `${user} [${time}]: ${audio.transcript ?? "(a sound without words)"}`;
    })
    .join("\n");
  const message = createAudioMessage(
    new AudioChunk({ data: mix(voices).data, transcript: text }),
    "user",
  );
  voicesByMessage.set(message, voices);
  return message;
}

/** The words of a user message without names and times, shortened when long. */
export function wordsOf(message: ModelMessage | undefined): string | undefined {
  const text = message && (extractTranscript(message) ?? message.content);
  if (typeof text !== "string") return undefined;
  const lines = text
    .split("\n")
    .map((line) => line.replace(/^.+? \[[\d.]+ s to [\d.]+ s\]: /, ""));
  const words = lines.length > 2 ? [lines[0], "...", lines.at(-1)] : lines;
  return words.join(" ") || undefined;
}

/** Sends a stretch of talk: a stream per person where the adapter has them. */
export async function sendUserSound(
  adapter: VoiceAgentAdapter,
  sound: AudioChunk,
  voices?: PersonVoice[],
): Promise<void> {
  if (!voices) return adapter.sendAudio(sound);
  if (adapter.sendVoices) return adapter.sendVoices(voices);
  return adapter.sendAudio(mix(voices));
}
