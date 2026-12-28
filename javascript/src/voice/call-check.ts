/**
 * What answer() and noAnswer() check, in words for the result and the judge.
 */
import type { ModelMessage } from "ai";

import type { CriterionResult } from "../domain/core/execution";

/** What the script expects from the agent after the last word. */
export interface CallCheck {
  expects: "answer" | "silence";
  /** Longest wait for the agent's first sound. */
  seconds: number;
  /** Set when the script gave that time, so it has to be known. */
  hasLimit?: boolean;
}

/** What the agent did. */
export interface CallReaction {
  spoke: boolean;
  /** Seconds from the last word to the agent's first, when it is known. */
  spokeAfter?: number;
  /** The agent ended the call, so its silence says nothing. */
  leftCall?: boolean;
}

const NOTE_PREFIX = "[call] ";

/** A note for the judge, which reads text and cannot hear a silence. */
export function callNote(text: string): ModelMessage {
  return { role: "system", content: NOTE_PREFIX + text };
}

export function isCallNote({ role, content }: ModelMessage): boolean {
  return role === "system" && typeof content === "string" && content.startsWith(NOTE_PREFIX);
}

/** Compares what the agent did with what the script expects. */
export function checkReaction({
  check: { expects, seconds, hasLimit },
  reaction: { spoke, spokeAfter, leftCall },
  said,
}: {
  check: CallCheck;
  reaction: CallReaction;
  /** What people said before the check. */
  said?: string;
}): CriterionResult {
  const after = said ? ` after "${said}"` : "";
  const does = expects === "answer" ? "answers" : "stays silent";
  const isTimeMissing = spoke && spokeAfter === undefined && !!hasLimit;
  const inTime = spoke && !isTimeMissing && (spokeAfter ?? 0) <= seconds;
  const criterion = `The agent ${does}${after}`;
  const passed = expects === "answer" ? inTime : !spoke && !leftCall;
  return {
    criterion,
    requirement: criterion,
    status: passed ? "passed" : "failed",
    reasoning: describe(),
  };

  function describe(): string {
    if (!spoke && leftCall) return "The agent left the call and said nothing.";
    if (!spoke) return `The agent stayed silent for ${seconds} s.`;
    if (expects === "answer" && isTimeMissing) {
      return "The agent spoke, but its adapter does not tell when, so `within` cannot be checked.";
    }
    if (spokeAfter === undefined) return "The agent spoke.";
    const time = Math.abs(spokeAfter).toFixed(1);
    return spokeAfter < 0
      ? `The agent started to speak ${time} s before the last word ended.`
      : `The agent started to speak ${time} s after the last word.`;
  }
}
