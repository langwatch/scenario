/**
 * Script steps for a call with several people: who says what, and whether the
 * agent answers or stays silent.
 */
import type { ScenarioExecutionLike, ScriptStep } from "../domain";
import type { PersonLine } from "../voice/group-call";

/** Seconds of silence that count as "the agent said nothing". */
const SILENCE_SECONDS = 4;

/** The part of the executor these steps drive. */
interface GroupCallExecutor {
  peopleTalk(lines: PersonLine[]): Promise<void>;
  checkAnswer(check: { expects: "answer" | "silence"; seconds?: number }): Promise<void>;
}

/**
 * Let several people talk, each with the voice of the user simulator of that
 * name. The agent hears one stream with all voices, or one stream per person
 * where the adapter has `sendVoices`. It is not told who speaks.
 *
 * The next step decides what is expected of the agent: {@link answer},
 * {@link noAnswer}, or `agent()`.
 *
 * ```ts
 * users([
 *   { user: "Ada", says: "Scout, how many people signed up?" },
 *   { user: "Ben", says: "I need more coffee.", after: 0.3 },
 * ]),
 * ```
 */
export const users = (lines: PersonLine[]): ScriptStep => {
  if (lines.length === 0) throw new Error("users() needs at least one line");
  lines.forEach(({ after }) => requireSeconds("users(): `after`", after));
  return (_state, executor) => groupCall(executor).peopleTalk(lines);
};

/**
 * The agent answers what was said last. The run goes on either way and fails at
 * its end when the agent said nothing within `within` seconds.
 *
 * Sound while people still talk counts as an answer. The step then still waits
 * for more, `within` seconds or 3 by default, because it can be an "mm-hm".
 *
 * @param options.within Seconds from the last word to the agent's first sound.
 *                       Default: `responseTimeout` of the adapter.
 */
export const answer = ({ within }: { within?: number } = {}): ScriptStep => {
  requireSeconds("answer(): `within`", within);
  return (_state, executor) =>
    groupCall(executor).checkAnswer({ expects: "answer", seconds: within });
};

/**
 * The agent stays silent, for example while people talk to each other. Sound
 * during their talk counts too. The run goes on either way and fails at its end
 * when the agent spoke.
 *
 * @param options.seconds How long to listen after the last word. Default: 4.
 */
export const noAnswer = ({
  seconds = SILENCE_SECONDS,
}: { seconds?: number } = {}): ScriptStep => {
  requireSeconds("noAnswer(): `seconds`", seconds);
  return (_state, executor) =>
    groupCall(executor).checkAnswer({ expects: "silence", seconds });
};

function requireSeconds(what: string, seconds = 0): void {
  if (Number.isFinite(seconds) && seconds >= 0) return;
  throw new RangeError(`${what} is a number of seconds from 0 up`);
}

function groupCall(executor: ScenarioExecutionLike): GroupCallExecutor {
  return executor as ScenarioExecutionLike & GroupCallExecutor;
}
