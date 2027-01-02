/**
 * Unit tests for people who talk in one call: their place in time and the mix.
 * Spec: specs/voice-group-call.feature
 */
import { describe, expect, it } from "vitest";

import { AudioChunk } from "../audio-chunk";
import { groupMessage, layOut, mix, voicesOf } from "../group-call";
import { extractTranscript } from "../messages";

/** A sound in which every sample has the same value, so a mix can be read. */
function flat(seconds: number, sample: number, transcript?: string): AudioChunk {
  const samples = new Int16Array(Math.round(seconds * 24000)).fill(sample);
  return new AudioChunk({ data: new Uint8Array(samples.buffer), transcript });
}

function sampleAt({ data }: AudioChunk, seconds: number): number {
  return new DataView(data.buffer).getInt16(Math.round(seconds * 24000) * 2, true);
}

describe("people in one call", () => {
  it("speak one after another with a short pause", () => {
    const voices = layOut([
      { user: "Ada", audio: flat(1, 100, "Hi Ben.") },
      { user: "Ben", audio: flat(1, 200, "Morning.") },
    ]);
    const sound = mix(voices);

    expect(voices.map(({ startsAt }) => startsAt)).toEqual([0, 1.5]);
    expect(sound.durationSeconds).toBeCloseTo(2.5, 2);
    expect([0.5, 1.2, 2].map((at) => sampleAt(sound, at))).toEqual([100, 0, 200]);
    expect(sound.transcript).toBe("Hi Ben. Morning.");
  });

  it("speak at the same time with `after`", () => {
    const sound = mix(
      layOut([
        { user: "Ada", audio: flat(1, 20_000) },
        { user: "Ben", audio: flat(1, 20_000), after: 0.3 },
        { user: "Ada", audio: flat(0.2, -5_000), after: 0.8 },
      ]),
    );

    expect(sound.durationSeconds).toBeCloseTo(1.3, 2);
    // 40 000 does not fit in 16 bits.
    expect([0.1, 0.5, 1.05, 1.2].map((at) => sampleAt(sound, at))).toEqual([
      20_000, 32_767, 20_000, 15_000,
    ]);
  });

  it("are named with their times in the message", () => {
    const voices = layOut([
      { user: "Ada", audio: flat(1, 100, "Hi Ben.") },
      { user: "Ben", audio: flat(1, 200, "Morning."), after: 0.4 },
    ]);
    const message = groupMessage(voices);

    expect(extractTranscript(message)).toBe(
      "Ada [0.0 s to 1.0 s]: Hi Ben.\nBen [0.4 s to 1.4 s]: Morning.",
    );
    expect(voicesOf(message)).toEqual(voices);
  });
});
