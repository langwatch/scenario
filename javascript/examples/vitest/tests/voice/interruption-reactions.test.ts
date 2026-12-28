/**
 * E2E demo: does the agent react well when the caller speaks over it?
 *
 * One call, four cut-ins: a "yes, yes" that must not stop the agent, then a
 * question, a correction and a stop that must. `cancel: false` keeps Scenario
 * out of it, so only the caller's sound reaches the agent.
 *
 * The same script runs on a full duplex model and on a turn-taking model. The
 * second stops for every sound, so it fails the "yes, yes" by design.
 *
 * Runs only with `SCENARIO_LIVE_INTERRUPTIONS=1` and an `OPENAI_API_KEY` that may
 * use both models, because every run is a paid call of about 1.5 minutes per
 * model: about 0.08 USD on gpt-live-1.2 and 0.16 USD on gpt-realtime-2.1. The
 * caller's lines are saved clips. Set `OPENAI_BASE_URL` to go through a gateway.
 * Binds `@e2e @ts-interruption-reactions-demo`.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import scenario, { type ScenarioResult } from "@langwatch/scenario";
import { expect } from "vitest";

import { OpenLineAgent } from "./helpers/open-line-agent";
import { RecordedCaller } from "./helpers/recorded-caller";
import { saveDemoRecording } from "./helpers/save-demo-recording";

const HERE = dirname(fileURLToPath(import.meta.url));
const feature = await loadFeature(
  resolve(HERE, "../../../../../specs/voice-agents.feature"),
);

const INSTRUCTIONS = `You are Scout, who answers the phone at ACME Trading.
Wait for the caller to speak first. Read every list aloud in full, one supplier at
a time, without asking if you should go on. You know only this:
- Contoso, in Bruges, sells paper. Phone 555 0101. Open 8 to 4.
- Fabrikam, in Antwerp, sells paint. Phone 555 0102. Open 9 to 5.
- Litware, in Ghent, sells lamps. Phone 555 0103. Open 10 to 6.
- Northwind, in Leuven, sells coffee. Phone 555 0104. Open 7 to 3.
- Tailspin, in Mechelen, sells toys. Phone 555 0105. Open 9 to 6.
- Proseware, in Ostend, sells software. Phone 555 0106. Open 8 to 5.
- Wingtip, in Hasselt, sells shoes. Phone 555 0107. Open 10 to 5.`;

/** Slowest acceptable stop, from the caller's first sound to the agent's last. */
const MAX_SECONDS_TO_STOP = 2;

async function callAgent(model: string): Promise<ScenarioResult> {
  return scenario.run({
    name: `interruption reactions (${model})`,
    description: "A caller speaks over an agent that reads out supplier details.",
    agents: [
      new OpenLineAgent({ model, instructions: INSTRUCTIONS }),
      new RecordedCaller(),
      scenario.judgeAgent({
        criteria: [
          'After "Which of them is in Ghent?" the agent says Litware and does not go on to other suppliers',
          "After the correction the agent gives the opening hours of Litware and does not go on with the phone numbers",
        ],
      }),
    ],
    script: [
      scenario.user("Hi Scout, please read me all our suppliers and what they sell."),
      scenario.interrupt({ cancel: false, after: 3, content: "Yes, yes." }),

      scenario.user("Please read me the whole list again, with the towns."),
      scenario.interrupt({
        cancel: false,
        after: 3,
        content: "Wait. Which of them is in Ghent?",
      }),
      scenario.agent(),

      scenario.user("Now read me the phone numbers of all suppliers."),
      scenario.interrupt({
        cancel: false,
        after: 3,
        content: "No, sorry, I meant the opening hours of Litware.",
      }),
      scenario.agent(),

      scenario.user("And now read me everything you know about each supplier."),
      scenario.interrupt({ cancel: false, after: 3, content: "Okay, stop, please." }),
      scenario.judge(),
    ],
  });
}

describeFeature(
  feature,
  ({ ScenarioOutline }) => {
    const enabled =
      process.env.SCENARIO_LIVE_INTERRUPTIONS === "1" && process.env.OPENAI_API_KEY;
    const Bind = enabled ? ScenarioOutline : ScenarioOutline.skip;

    Bind(
      "Demo: how an agent reacts when the caller speaks over it",
      ({ Given, When, Then, And }, { model, keeps_talking }) => {
        let call: Promise<ScenarioResult> | undefined;
        let result: ScenarioResult;
        const cutIns = () =>
          (result.timeline ?? []).filter((event) => event.type === "user_interrupt");

        Given("a voice agent on <model> that reads out a list", () => {});

        When("the caller says yes, asks, corrects and stops it with cancel: false", async () => {
          // A failed step is tried again, which must not pay for a second call.
          call ??= callAgent(model);
          result = await call;
          const name = String(model).split("/").pop()!.replace(/\W/g, "_");
          saveDemoRecording(result.audio, `interruption_reactions_${name}`, {
            downsampleHz: 8000,
          });
          console.table(
            cutIns().map(({ timeToSilence, keptTalking }, i) => ({
              cutIn: ["yes, yes", "question", "correction", "stop"][i],
              timeToSilence: timeToSilence?.toFixed(2),
              keptTalking,
            })),
          );
        });

        Then("the agent keeps talking through the yes: <keeps_talking>", () => {
          expect(cutIns()[0]?.keptTalking).toBe(keeps_talking === "true");
        });

        And("it falls silent in time for the question, the correction and the stop", () => {
          expect(cutIns()).toHaveLength(4);
          for (const { timeToSilence } of cutIns().slice(1)) {
            expect(timeToSilence).toBeLessThan(MAX_SECONDS_TO_STOP);
          }
        });

        And("its answers fit what the caller asked last", () => {
          expect(result.success, result.reasoning).toBe(true);
        });
      },
    );
  },
  { includeTags: ["ts-interruption-reactions-demo"] },
);
