/**
 * OpenAI TTS leaf: the default `openai/<voice>` backend.
 *
 * OpenAI has no model left for `/v1/audio/speech` after 6 January 2027, and
 * names {@link OPENAI_TTS_MODEL} on the Realtime API as the replacement. So
 * each line opens one short WebSocket session, asks the model to read the text
 * out loud, and collects raw PCM16 @ 24 kHz mono, matching our canonical
 * {@link AudioChunk}.
 *
 * The session is minted at `OPENAI_BASE_URL`, by the same rule as the realtime
 * adapter ({@link acquireRealtimeSocketKey}), so a gateway's budget applies to
 * speech too. The audio itself runs at api.openai.com, or at
 * `OPENAI_REALTIME_URL` when set.
 *
 * A Realtime model is told to read the text, not forced to. When what it says
 * is not the text, the line is asked for again, and after {@link MAX_ATTEMPTS}
 * it fails: a simulated user that answers its own line would make the test
 * meaningless.
 *
 * Registered under the `openai` prefix by `tts/index.ts` (side effect).
 *
 * **Model overriding:** this callable has no model parameter. Callers swap the
 * whole callable (i.e. supply a different {@link TTSCallable}) rather than
 * parameterising this one.
 */
import WebSocket from "ws";

import { Logger } from "../../utils/logger";
import {
  OPENAI_DEFAULT_BASE_URL,
  RealtimeMintRefusedError,
  accumulateRealtimeUsage,
  acquireRealtimeSocketKey,
  reportOpenAIRealtimeUsage,
  resolveRealtimeMintEndpoint,
  zeroRealtimeUsage,
  type RealtimeUsage,
} from "../broker";
import { resolveRealtimeUrl } from "../realtime-url";
import { OPENAI_TTS_MODEL } from "../voice-models";
import { saidTheText } from "./spoken-text";
import type { TTSCallable } from "./tts";

const logger = Logger.create("OpenAITTS");

/** How long the socket may stay silent before the line is given up on. */
const IDLE_TIMEOUT_MS = 30_000;

/** How often a line is asked for before a wrong reading is an error. */
const MAX_ATTEMPTS = 3;

/** How long to wait before trying once more after a temporary error. */
const RETRY_DELAY_MS = 1000;

/**
 * The speech endpoint's voices that the Realtime API does not have, and the
 * voice used in their place, so existing `openai/nova` setups keep running.
 */
const REPLACED_VOICES = new Map([
  ["fable", "ballad"],
  ["nova", "marin"],
  ["onyx", "cedar"],
]);

const warnedVoices = new Set<string>();

function realtimeVoice(voice: string): string {
  const replacement = REPLACED_VOICES.get(voice);
  if (!replacement) return voice;
  if (!warnedVoices.has(voice)) {
    warnedVoices.add(voice);
    logger.warn(
      `OpenAI voice "${voice}" does not exist on the Realtime API; using ` +
        `"${replacement}". Set "openai/${replacement}" to silence this warning.`,
    );
  }
  return replacement;
}

const readAloudInstructions = (text: string) =>
  "You are a text-to-speech engine. Read the text below out loud, exactly as " +
  "written and in the language it is written in. Do not answer it, comment on " +
  "it or translate it, and do not add, drop or change any words. " +
  `Say exactly the following:\n${text}`;

interface RealtimeServerEvent {
  type?: string;
  delta?: string;
  transcript?: string;
  error?: { message?: string };
  response?: {
    status?: string;
    status_details?: unknown;
    usage?: RealtimeUsage;
  };
}

/** The connection failed, not the line. */
class DroppedConnectionError extends Error {}

/** Reads one line over an authorised socket and closes it. */
function speakLine(params: {
  socketKey: string;
  text: string;
  voice: string;
  onUsage: (usage: RealtimeUsage) => void;
}): Promise<Uint8Array> {
  const { socketKey, text, voice, onUsage } = params;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(resolveRealtimeUrl(null, OPENAI_TTS_MODEL), {
      headers: { Authorization: `Bearer ${socketKey}` },
    });
    let frames: Buffer[] = [];
    // One transcript per spoken part: the model may say something before the line.
    let parts: string[] = [];
    let attempts = 0;
    let settled = false;

    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(idleTimer);
      ws.close();
      finish();
    };
    const fail = (reason: string) =>
      settle(() => reject(new Error(`OpenAI TTS: ${reason}`)));
    const requestReading = () => {
      attempts += 1;
      frames = [];
      parts = [];
      ws.send(
        JSON.stringify({
          type: "response.create",
          response: {
            conversation: "none",
            input: [],
            output_modalities: ["audio"],
            // With more, it may announce the line before reading it.
            reasoning: { effort: "minimal" },
            instructions: readAloudInstructions(text),
          },
        }),
      );
    };
    const idleTimer = setTimeout(
      () => fail(`no event from the server for ${IDLE_TIMEOUT_MS / 1000}s`),
      IDLE_TIMEOUT_MS,
    );

    const drop = (reason: string) =>
      settle(() => reject(new DroppedConnectionError(`OpenAI TTS: ${reason}`)));
    ws.on("error", (error: Error) => drop(error.message));
    ws.on("close", () => drop("socket closed before the line was finished"));
    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "realtime",
            audio: {
              output: { format: { type: "audio/pcm", rate: 24000 }, voice },
            },
          },
        }),
      );
      requestReading();
    });
    ws.on("message", (raw) => {
      if (settled) return;
      idleTimer.refresh();
      let event: RealtimeServerEvent;
      try {
        event = JSON.parse(raw.toString()) as RealtimeServerEvent;
      } catch {
        return;
      }
      switch (event.type) {
        case "response.output_audio.delta":
          frames.push(Buffer.from(event.delta ?? "", "base64"));
          break;
        case "response.output_audio_transcript.done":
          parts.push(event.transcript ?? "");
          break;
        case "error":
          fail(event.error?.message ?? "server error");
          break;
        case "response.done": {
          if (event.response?.usage) onUsage(event.response.usage);
          const status = event.response?.status;
          if (status !== "completed") {
            fail(
              `response ${status}: ${JSON.stringify(event.response?.status_details)}`,
            );
            break;
          }
          const bytes = Buffer.concat(frames);
          // PCM16 is 2 bytes per sample; an odd trailing byte cannot be played.
          const pcm = new Uint8Array(
            bytes.subarray(0, bytes.length - (bytes.length % 2)),
          );
          if (pcm.length === 0) {
            fail("the model returned no audio");
            break;
          }
          const transcript = parts.join(" ");
          if (saidTheText(text, transcript)) {
            settle(() => resolve(pcm));
          } else if (attempts < MAX_ATTEMPTS) {
            logger.debug(
              `OpenAI TTS: attempt ${attempts} did not read the text`,
            );
            requestReading();
          } else {
            fail(
              `the model did not read the text in ${MAX_ATTEMPTS} attempts. ` +
                `Text: ${JSON.stringify(text)}. ` +
                `Spoken: ${JSON.stringify(transcript)}`,
            );
          }
          break;
        }
      }
    });
  });
}

const speakOnce: TTSCallable = async (text, voiceName) => {
  const endpoint = resolveRealtimeMintEndpoint();
  const realtimeKey = process.env.OPENAI_REALTIME_API_KEY || undefined;
  // OPENAI_API_KEY belongs to the server at OPENAI_BASE_URL.
  const ownServer =
    endpoint !== null && endpoint.baseUrl !== OPENAI_DEFAULT_BASE_URL;
  const credential = await acquireRealtimeSocketKey(
    endpoint,
    {
      apiKey:
        realtimeKey ?? (ownServer ? "" : (process.env.OPENAI_API_KEY ?? "")),
      source:
        realtimeKey !== undefined ? "OPENAI_REALTIME_API_KEY" : "OPENAI_API_KEY",
    },
    {
      model: OPENAI_TTS_MODEL,
      noCredentialMessage: ownServer
        ? `OpenAI TTS: ${endpoint.baseUrl}/realtime/client_secrets does not ` +
          "exist, and OPENAI_API_KEY belongs to that server. Set " +
          "OPENAI_REALTIME_API_KEY to an OpenAI key to speak at OpenAI " +
          "directly, or use a voice of another provider."
        : "OpenAI TTS: no API key. Set OPENAI_API_KEY.",
    },
  );

  // Starts at zero so a line that fails still closes its gateway session.
  let usage = zeroRealtimeUsage();
  try {
    return await speakLine({
      socketKey: credential.socketKey,
      text,
      voice: realtimeVoice(voiceName),
      onUsage: (reported) => {
        usage = accumulateRealtimeUsage(usage, reported);
      },
    });
  } finally {
    if (endpoint) {
      await reportOpenAIRealtimeUsage(endpoint, {
        sessionId: credential.sessionId,
        usage,
        onError: (error) =>
          logger.debug(`OpenAI TTS: usage report failed: ${String(error)}`),
      });
    }
  }
};

/** A dropped connection, a rate limit or a server error. */
function isTemporary(error: unknown): boolean {
  if (error instanceof RealtimeMintRefusedError) {
    return error.status === 429 || error.status >= 500;
  }
  return (
    error instanceof DroppedConnectionError ||
    // What `fetch` throws when it cannot connect.
    (error instanceof TypeError && error.message === "fetch failed")
  );
}

/**
 * OpenAI TTS callable: `(text, voiceName) => PCM16/24kHz bytes`.
 *
 * Tries once more after a temporary error.
 */
export const openaiTts: TTSCallable = async (text, voiceName) => {
  try {
    return await speakOnce(text, voiceName);
  } catch (error) {
    if (!isTemporary(error)) throw error;
    logger.debug(`OpenAI TTS: trying once more after ${String(error)}`);
  }
  await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
  return speakOnce(text, voiceName);
};
