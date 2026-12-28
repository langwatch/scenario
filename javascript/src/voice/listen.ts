/**
 * Listens to an agent that may or may not speak, while people talk and after.
 *
 * A normal agent turn waits for an answer and takes silence for a failure.
 * Here silence is a result, so the agent is heard from the first word of the
 * people until it has been quiet for long enough.
 */
import type { VoiceAgentAdapter } from "./adapter";
import {
  type AgentPlayback,
  ANSWER_PAUSE_SECONDS,
  leadingSilence,
  playbackNow,
} from "./agent-playback";
import type { AudioChunk } from "./audio-chunk";
import { sleep } from "./utils";

const POLL_SECONDS = 0.25;
const MIN_POLL_SECONDS = 0.02;
/** A timer can fire this much before its time. */
const CLOCK_SLACK_SECONDS = 0.005;
/** Longest an agent is heard for, so one that never stops cannot hang a run. */
const MAX_SECONDS = 60;

/** What to listen for, and what was heard. */
export interface Listening {
  /** Seconds after the last word in which the agent can start to speak. */
  seconds: number;
  /** The same, when it already made a sound while people talked. */
  secondsAfterHum: number;
  /** The words that the adapter put on its sound. */
  transcript?: string;
}

/**
 * Sends the people's sound with `send`, if there is any, and puts what the
 * agent says into `playback`. Ends when the agent finished speaking, or did not
 * speak within `listening.seconds` of the last word.
 */
export async function listen({
  adapter,
  playback,
  listening,
  soundSeconds,
  send,
  onSpeech,
}: {
  adapter: VoiceAgentAdapter;
  playback: AgentPlayback;
  listening: Listening;
  /** Length of the people's sound, 0 when all of it was heard already. */
  soundSeconds: number;
  send: () => Promise<void>;
  /** The agent's first sound starts `inSeconds` from now. */
  onSpeech: (inSeconds: number) => void;
}): Promise<void> {
  const startedAt = playbackNow();
  // Without a new sound, the last word was a cut-in on the turn before.
  let lastWordAt = soundSeconds > 0 ? undefined : (playback.cutIn?.end ?? startedAt);
  playback.startTurn();
  let failure: { error: unknown } | undefined;
  let spokeFrom: number | undefined;
  /** Start of the talk since the agent's last pause. */
  let talkFrom = 0;
  let spokeUntil = 0;
  const words: string[] = [];
  const sending = send().then(
    // An adapter can send faster than the sound plays for the agent.
    () => void (lastWordAt ??= Math.max(playbackNow(), startedAt + soundSeconds)),
    (error: unknown) => void (failure = { error }),
  );

  /** When to stop if no more sound comes. */
  const endsAt = (): number => {
    if (failure) return 0;
    if (lastWordAt === undefined) return Infinity;
    if (spokeFrom === undefined) return lastWordAt + listening.seconds;
    const talkEnds = spokeUntil + adapter.responseTailSilence;
    // What began while people talked can be an "mm-hm" before the answer.
    if (talkFrom >= lastWordAt) return talkEnds;
    return Math.max(talkEnds, lastWordAt + listening.secondsAfterHum);
  };
  const isOver = (): boolean => {
    const now = playbackNow();
    const last = (lastWordAt ?? Infinity) + listening.seconds + MAX_SECONDS;
    return now >= last || (now >= endsAt() && !playback.isPlaying(now));
  };

  try {
    do {
      const left = Math.max(MIN_POLL_SECONDS, endsAt() - playbackNow());
      const chunk = await nextSound(adapter, Math.min(POLL_SECONDS, left));
      if (!chunk) continue;
      const silence = leadingSilence(chunk, adapter.speechRms);
      const isTalk = silence !== undefined;
      if (isTalk && spokeFrom === undefined) {
        const from = playbackNow() + silence;
        if (from > endsAt()) break;
        spokeFrom = from;
        onSpeech(silence);
      }
      // Quiet frames are kept only as pauses between words.
      const isPause =
        spokeFrom !== undefined && playbackNow() - spokeUntil < adapter.responseTailSilence;
      if (!isTalk && !isPause) continue;
      const start = playback.push(chunk);
      if (chunk.transcript) words.push(chunk.transcript);
      if (!isTalk) continue;
      if (start - spokeUntil >= ANSWER_PAUSE_SECONDS) talkFrom = start;
      spokeUntil = start + chunk.durationSeconds;
    } while (!isOver());
  } finally {
    await sending;
  }
  if (failure) throw failure.error;
  if (!adapter.isConnected() && !adapter.agentHungUp) {
    throw new Error("The connection to the agent closed while the call was going on");
  }
  listening.transcript = words.join(" ") || undefined;
  if (spokeFrom !== undefined) playback.spokeAfter = spokeFrom - (lastWordAt ?? startedAt);
}

/** The next sound, or `undefined` when there was none for a moment. */
async function nextSound(
  adapter: VoiceAgentAdapter,
  seconds: number,
): Promise<AudioChunk | undefined> {
  const askedAt = playbackNow();
  try {
    const chunk = await adapter.receiveAudio(seconds);
    if (chunk.data.length > 0) return chunk;
  } catch (error) {
    // Adapters throw when no sound came in time, each with an error of its own.
    // One that throws sooner has a real error, unless the agent hung up.
    const cameTooSoon = playbackNow() - askedAt < seconds - CLOCK_SLACK_SECONDS;
    if (cameTooSoon && !adapter.agentHungUp) throw error;
  }
  await sleep(Math.max(0, seconds - (playbackNow() - askedAt)) * 1000);
  return undefined;
}