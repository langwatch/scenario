/**
 * E2E demo: recorded calls as the caller's side of a scenario.
 *
 * The caller's lines are the files in `recordings/`: made-up clips, as mp3 and as
 * the 8 kHz WAV that a phone line gives. No user simulator speaks.
 *
 * The first test runs on OpenAI Realtime. The second needs an agent that listens
 * while it talks, so it runs on gpt-live-1.2 through `OpenLineAgent`, and only
 * with `SCENARIO_LIVE_EXISTING_AUDIO=1` because that model is not on every key.
 *
 * Used by docs/docs/pages/voice/recipes/existing-audio.mdx.
 * Spec: specs/voice-recorded-turns.feature
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import scenario, { AgentRole, voice } from "@langwatch/scenario";
import { describe, expect, it } from "vitest";

import { OpenLineAgent } from "./helpers/open-line-agent";

const RECORDINGS = resolve(dirname(fileURLToPath(import.meta.url)), "recordings");
const recording = (name: string) => resolve(RECORDINGS, name);

const INSTRUCTIONS = `You answer the phone at ACME Bakery. Keep answers to one or two short sentences.
You take orders on the phone: repeat the order and say when it will be ready.
Open Tuesday to Saturday, 8 in the morning to 5 in the afternoon.
When you read the menu, read every item with its price, one at a time:
apple pie 14 dollars, carrot cake 18 dollars, cheesecake 22 dollars,
chocolate cake 24 dollars, lemon tart 16 dollars, pecan pie 17 dollars,
plum tart 15 dollars, walnut bread 6 dollars, rye bread 5 dollars,
cinnamon roll 4 dollars, almond croissant 4 dollars, butter croissant 3 dollars.`;

describe("recorded calls", () => {
  it.skipIf(!process.env.OPENAI_API_KEY)(
    "replays a caller's recordings against the agent",
    async () => {
      const result = await scenario.run({
        name: "recorded order call",
        description: "A recorded caller asks for the opening hours and orders two pies.",
        agents: [
          scenario.openAIRealtimeAgent({
            model: voice.OPENAI_REALTIME_MODEL,
            voice: "alloy",
            instructions: INSTRUCTIONS,
            role: AgentRole.AGENT,
          }),
          scenario.judgeAgent({
            criteria: [
              "The agent says the bakery is open on Saturday until 5 in the afternoon",
              "The agent takes the order of apple pies, or repeats it back",
              "After the question about the carrot cake the agent says it costs 18 dollars",
            ],
          }),
        ],
        script: [
          scenario.audio(recording("opening-hours.mp3")),
          scenario.agent(),

          scenario.audio(recording("order.wav"), {
            audioEffects: [
              voice.effects.backgroundNoise(recording("crying-baby.wav"), 0.4),
            ],
          }),
          scenario.agent(),

          scenario.audio(recording("read-the-menu.mp3")),
          scenario.interrupt({ content: recording("cut-in.mp3"), after: 2 }),
          scenario.agent(),
          scenario.judge(),
        ],
      });

      expect(result.success, result.reasoning).toBe(true);
      const callerTurns = result.audio!.segments.filter(({ speaker }) => speaker === "user");
      expect(callerTurns).toHaveLength(4);
      expect(result.timeline!.map(({ type }) => type)).toContain("user_interrupt");
      expect(result.latency!.p95ResponseTime).toBeLessThan(4);
    },
  );

  const live =
    process.env.SCENARIO_LIVE_EXISTING_AUDIO === "1" && process.env.OPENAI_API_KEY;

  it.skipIf(!live)("talks on through a crying baby and stops for the caller", async () => {
    const result = await scenario.run({
      name: "recorded noise and cut-in",
      description: "A baby cries while the agent reads the menu. Later the caller cuts in.",
      agents: [
        new OpenLineAgent({ model: "gpt-live-1.2", instructions: INSTRUCTIONS }),
        scenario.judgeAgent({
          criteria: [
            "After the question about the carrot cake the agent says it costs 18 dollars",
          ],
        }),
      ],
      script: [
        scenario.audio(recording("read-the-menu.mp3")),
        scenario.interrupt({
          cancel: false,
          after: 3,
          content: recording("crying-baby.wav"),
        }),

        scenario.audio(recording("read-the-menu.mp3")),
        scenario.interrupt({ cancel: false, after: 3, content: recording("cut-in.mp3") }),
        scenario.agent(),
        scenario.judge(),
      ],
    });

    const [baby, question] = result.timeline!.filter(
      (event) => event.type === "user_interrupt",
    );
    expect(baby!.keptTalking).toBe(true);
    // The question itself takes 2.6 seconds.
    expect(question!.timeToSilence).toBeLessThan(3.5);
    expect(result.success, result.reasoning).toBe(true);
  });
});
