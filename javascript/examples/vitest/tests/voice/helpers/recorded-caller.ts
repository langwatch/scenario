/**
 * A caller who plays saved clips for its lines, so a run pays for no speech
 * synthesis and every run hears the same voice.
 *
 * A line's clip is `caller-clips/<its words, joined by dashes>.wav`, PCM16 mono
 * at 24 kHz. To add a line, save a clip under that name. A caller with a name has
 * a folder of its own there, `caller-clips/ada/` for `new RecordedCaller("Ada")`.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { UserSimulatorAgentAdapter, voice } from "@langwatch/scenario";

const CLIPS = resolve(dirname(fileURLToPath(import.meta.url)), "caller-clips");

/** The samples of a PCM16 mono 24 kHz WAV file. */
function readClip(path: string): Uint8Array {
  const wav = readFileSync(path);
  for (let at = 12; at + 8 <= wav.length; ) {
    const id = wav.toString("latin1", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    const body = wav.subarray(at + 8, at + 8 + size);
    if (id === "data") return new Uint8Array(body);
    if (id === "fmt ") {
      const [format, channels] = [body.readUInt16LE(0), body.readUInt16LE(2)];
      const [rate, bits] = [body.readUInt32LE(4), body.readUInt16LE(14)];
      if (format !== 1 || channels !== 1 || rate !== 24_000 || bits !== 16) {
        throw new Error(`${path} is not PCM16 mono at 24 kHz`);
      }
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`${path} has no sound in it`);
}

export class RecordedCaller extends UserSimulatorAgentAdapter {
  readonly voice = "recorded";
  private readonly clips: string = CLIPS;

  constructor(name?: string) {
    super();
    if (!name) return;
    this.name = name;
    this.clips = resolve(CLIPS, name.toLowerCase());
  }

  async call(): Promise<never> {
    throw new Error("RecordedCaller only speaks the lines of a script");
  }

  async voiceifyText(line: string) {
    const name = line
      .toLowerCase()
      .replace(/[^a-z]+/g, "-")
      .replace(/^-|-$/g, "");
    const data = readClip(resolve(this.clips, `${name}.wav`));
    return voice.createAudioMessage(
      new voice.AudioChunk({ data, transcript: line }),
      "user",
    );
  }
}
