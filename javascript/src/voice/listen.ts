/**
 * Listens to an agent that may or may not speak, while people talk and after.
 *
 * A normal agent turn waits for an answer and takes silence for a failure.
 * Here silence is a result, so the agent is heard from the first word of the
 * people until it has been quiet for long enough.
 */
import type { VoiceAgentAdapter } from "./adapter";
import { type AgentPlayback, leadingSilence, playbackNow } from "./agent-playback";
import type { AudioChunk } from "./audio-chunk";
import { sleep } from "./utils";

const POLL_SECONDS = 0.25;
/** Longest an agent is heard for, so one that never stops cannot hang a run. */
const MAX_SECONDS = 60;
/** An agent that said "mm-hm" while people talked can still answer after them. */
const ANSWER_AFTER_HUM_SECONDS = 3;

/** What to listen for, and what was heard. */
export interface Listening {
  /** Seconds after the last word in which the agent can start to speak. */
  seconds: number;
  /** Seconds from the last word to the agent's first, negative if it was sooner. */
  spokeAfter?: number;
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
  onSpeech: () => void;
}): Promise<void> {
  const startedAt = playbackNow();
  // Without a new sound, the last word was a cut-in on the turn before.
  let lastWordAt = soundSeconds > 0 ? undefined : (playback.cutIn?.end ?? startedAt);
  playback.startTurn();
  let failure: { error: unknown } | undefined;
  let spokeFrom: number | undefined;
  let spokeUntil = 0;
  const sending = send().then(
    () => void (lastWordAt ??= playbackNow()),
    (error: unknown) => void (failure = { error }),
  );
  const isOver = (): boolean => {
    if (failure) return true;
    if (lastWordAt === undefined) return false;
    const now = playbackNow();
    const { seconds } = listening;
    if (now - lastWordAt > seconds + MAX_SECONDS) return true;
    if (playback.isPlaying(now)) return false;
    if (spokeUntil > lastWordAt) return now - spokeUntil >= adapter.responseTailSilence;
    // An adapter can send faster than the sound plays for the agent.
    const quietSince = Math.max(lastWordAt, startedAt + soundSeconds);
    const wait = spokeFrom === undefined ? seconds : Math.min(seconds, ANSWER_AFTER_HUM_SECONDS);
    return now - quietSince >= wait;
  };
  do {
    const chunk = await nextSound(adapter);
    if (!chunk) continue;
    const isTalk = playback.isTalk(chunk);
    // Quiet frames are kept only as pauses between words.
    const isPause = playbackNow() - spokeUntil < adapter.responseTailSilence;
    if (!isTalk && !(spokeFrom !== undefined && isPause)) continue;
    const start = playback.push(chunk);
    if (!isTalk) continue;
    if (spokeFrom === undefined) {
      spokeFrom = start + leadingSilence(chunk);
      onSpeech();
    }
    spokeUntil = start + chunk.durationSeconds;
  } while (!isOver());
  await sending;
  if (failure) throw failure.error;
  if (spokeFrom !== undefined) {
    listening.spokeAfter = spokeFrom - (lastWordAt ?? startedAt);
  } else if (!adapter.isConnected() && !adapter.agentHungUp) {
    throw new Error("The connection to the agent closed while the call was going on");
  }
}

/** The next sound, or `undefined` when there was none for a moment. */
async function nextSound(adapter: VoiceAgentAdapter): Promise<AudioChunk | undefined> {
  const askedAt = playbackNow();
  try {
    const chunk = await adapter.receiveAudio(POLL_SECONDS);
    if (chunk.data.length > 0) return chunk;
  } catch (error) {
    // Adapters throw when no sound came in time. One that throws sooner has a
    // real error, unless the agent hung up on purpose.
    const cameTooSoon = playbackNow() - askedAt < POLL_SECONDS / 2;
    if (cameTooSoon && !adapter.agentHungUp) throw error;
  }
  await sleep(Math.max(0, POLL_SECONDS - (playbackNow() - askedAt)) * 1000);
  return undefined;
}
