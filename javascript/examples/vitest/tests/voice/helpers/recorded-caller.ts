/**
 * A caller who plays saved clips for its lines, so a run pays for no speech
 * synthesis and every run hears the same voice.
 *
 * A line's clip is `caller-clips/<its words, joined by dashes>.wav`, PCM16 mono
 * at 24 kHz. To add a line, save a clip under that name.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { UserSimulatorAgentAdapter, voice } from "@langwatch/scenario";

const CLIPS = resolve(dirname(fileURLToPath(import.meta.url)), "caller-clips");
const WAV_HEADER_BYTES = 44;

export class RecordedCaller extends UserSimulatorAgentAdapter {
  readonly voice = "recorded";

  async call(): Promise<never> {
    throw new Error("RecordedCaller only speaks the lines of a script");
  }

  async voiceifyText(line: string) {
    const name = line
      .toLowerCase()
      .replace(/[^a-z]+/g, "-")
      .replace(/^-|-$/g, "");
    const wav = readFileSync(resolve(CLIPS, `${name}.wav`));
    const data = new Uint8Array(wav.subarray(WAV_HEADER_BYTES));
    return voice.createAudioMessage(
      new voice.AudioChunk({ data, transcript: line }),
      "user",
    );
  }
}
