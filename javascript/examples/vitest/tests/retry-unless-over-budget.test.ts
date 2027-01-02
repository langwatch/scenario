import { describe, expect, it } from "vitest";
import { RETRY_UNLESS_OVER_BUDGET } from "./helpers/retry-unless-over-budget";

describe("RETRY_UNLESS_OVER_BUDGET", () => {
  it.each([
    "[JudgeAgent] AI_APICallError: The virtual key spending limit (per day) for this request has been reached. Contact your LangWatch admin to raise it.",
    'realtime mint refused with HTTP 402: {"error":{"code":"budget_exceeded"}}',
    "[Object] Error: Remote agent returned HTTP 500:\nThe project spending limit has been reached.",
  ])("does not retry a budget refusal: %s", (message) => {
    expect(RETRY_UNLESS_OVER_BUDGET.test(message)).toBe(false);
  });

  it.each([
    "",
    "expected false to be true",
    "[JudgeAgent] AI_APICallError: Rate limit reached",
    "Remote agent returned HTTP 500: Internal server error",
  ])("retries any other failure: %s", (message) => {
    expect(RETRY_UNLESS_OVER_BUDGET.test(message)).toBe(true);
  });
});
