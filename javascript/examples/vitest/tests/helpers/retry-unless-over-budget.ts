/**
 * Matches the message of an error worth a retry: any, except a refusal by a
 * spending budget (HTTP 402). The gateway keeps refusing until the budget
 * resets, so a retry only adds the same failure again.
 *
 * A regular expression, as vitest accepts no function in its config file.
 */
export const RETRY_UNLESS_OVER_BUDGET =
  /^(?![\s\S]*(?:\b402\b|budget_exceeded|spending limit))/i;
