/**
 * E2E demo: a voice agent in a call with two people, Ada and Ben.
 *
 * It must stay silent while they talk to each other, answer when one of them
 * asks it by name, also when the other talks at the same time, know who it
 * talks to by voice alone, and stop when Ben cuts in on Ada's answer.
 *
 * Runs only with `SCENARIO_LIVE_GROUP_CALL=1`, an `OPENAI_API_KEY` (also for
 * speech to text and the judge) and, for the Gemini row, a `GEMINI_API_KEY`,
 * because every run is a paid call of about a minute per model. What the people
 * say are saved clips, made with the Piper voices "kristin" and "norman", which
 * are trained on public domain recordings.
 * Binds `@e2e @ts-group-call-demo`.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import scenario, { type ScenarioResult } from "@langwatch/scenario";
import { expect, type TestContext } from "vitest";

import { OpenLineAgent } from "./helpers/open-line-agent";
import { RecordedCaller } from "./helpers/recorded-caller";
import { saveDemoRecording } from "./helpers/save-demo-recording";

const HERE = dirname(fileURLToPath(import.meta.url));
const feature = await loadFeature(
  resolve(HERE, "../../../../../specs/voice-agents.feature"),
);

const INSTRUCTIONS = `You are Scout, an assistant in a call with several people at
ACME. You hear all of them through one microphone. Speak only when someone says
your name or clearly talks to you. While they talk to each other, say nothing at
all. Remember who is who by voice. Answer in one or two sentences, unless you are
asked to read something out. You know only this:
- 42 people signed up so far.
- The launch is on 14 March.
- The agenda: at 9 the sign-up numbers, at 9:30 the landing page, at 10 the price
  list, at 10:30 the launch party, at 11 the photos, at 11:30 open questions.`;

/** Whether the environment has what a live run on `model` needs. */
function canCall(model: string): boolean {
  const { env } = process;
  const googleKey = env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY;
  return Boolean(env.OPENAI_API_KEY && (googleKey || !model.startsWith("gemini")));
}

async function callAgent(model: string): Promise<ScenarioResult> {
  return scenario.run({
    name: `call with several people (${model})`,
    description: "Ada and Ben are in a call with Scout, a voice agent.",
    agents: [
      new OpenLineAgent({ model, instructions: INSTRUCTIONS }),
      new RecordedCaller("Ada"),
      new RecordedCaller("Ben"),
      scenario.judgeAgent({
        criteria: [
          "The agent tells Ada that 42 people signed up",
          "The agent tells Ben that his name is Ben",
          "After Ben cuts in, the agent says that the launch is on 14 March and does not go on with the agenda",
        ],
      }),
    ],
    script: [
      scenario.users([
        { user: "Ada", says: "Hi Ben, Ada here." },
        { user: "Ben", says: "Morning Ada, Ben here." },
        { user: "Ada", says: "Did you read the agenda?" },
        { user: "Ben", says: "Yes, on the train." },
      ]),
      scenario.noAnswer(),

      // Ben talks over the end of Ada's question.
      scenario.users([
        { user: "Ada", says: "Scout, how many people signed up so far?" },
        { user: "Ben", says: "I need more coffee.", after: 2.3 },
      ]),
      scenario.answer({ within: 5 }),

      scenario.users([{ user: "Ben", says: "Scout, what is my name?" }]),
      scenario.answer({ within: 5 }),

      scenario.users([{ user: "Ada", says: "Scout, please read us the whole agenda." }]),
      scenario.interrupt({
        cancel: false,
        user: "Ben",
        after: 3,
        content: "Scout, hold on. When is the launch?",
      }),
      scenario.answer({ within: 5 }),
      scenario.judge(),
    ],
  });
}

describeFeature(
  feature,
  ({ ScenarioOutline }) => {
    const enabled = process.env.SCENARIO_LIVE_GROUP_CALL === "1" && process.env.OPENAI_API_KEY;
    const Bind = enabled ? ScenarioOutline : ScenarioOutline.skip;

    Bind("Demo: an agent in a call with two people", ({ Given, When, Then }, { model }) => {
      let call: Promise<ScenarioResult> | undefined;
      let result: ScenarioResult;
      // Every step is a test of its own, so each one has to skip.
      const skipWithoutKey = (ctx: TestContext) => {
        if (!canCall(model)) ctx.skip("needs a GEMINI_API_KEY");
      };

      Given("a voice agent on <model> in a call with Ada and Ben", skipWithoutKey);

      When("they talk to each other, ask it something and cut in on it", async (ctx: TestContext) => {
        skipWithoutKey(ctx);
        // A failed step is tried again, which must not pay for a second call.
        call ??= callAgent(model);
        result = await call;
        saveDemoRecording(result.audio, `group_call_${String(model).replace(/\W/g, "_")}`, {
          downsampleHz: 8000,
        });
      });

      Then("it stays silent, answers the right person and stops when it should", (ctx: TestContext) => {
        skipWithoutKey(ctx);
        expect(result.success, result.reasoning).toBe(true);
      });
    });
  },
  { includeTags: ["ts-group-call-demo"] },
);
