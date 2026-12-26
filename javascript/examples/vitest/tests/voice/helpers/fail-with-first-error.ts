import type { StepTest } from "@amiceli/vitest-cucumber";
import type { TestContext } from "vitest";

const KEYWORDS = ["Given", "When", "Then", "And", "But"] as const;

/**
 * Makes every step after a failed one fail with that same error.
 *
 * vitest-cucumber runs the remaining steps after a failure. Without this, a
 * model call refused in `When` also shows up as an empty recording in `Then`,
 * and the examples gate reads that as a second, unrelated failure.
 */
export function failWithFirstError(steps: StepTest): StepTest {
  let failed: { step: string; error: unknown } | null = null;

  const wrapped = { ...steps };
  for (const keyword of KEYWORDS) {
    wrapped[keyword] = (step, run) =>
      steps[keyword](step, async (context: TestContext, ...params: unknown[]) => {
        // A retry runs the failed step again.
        if (failed && failed.step !== step) throw failed.error;
        failed = null;
        try {
          await run(context, ...params);
        } catch (error) {
          failed = { step, error };
          throw error;
        }
      });
  }
  return wrapped;
}
