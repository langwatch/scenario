/**
 * Per-criterion judge verdicts.
 *
 * Binds the @unit scenarios of `specs/judge-per-criterion-verdicts.feature`.
 * The judge runs for real with only `invokeLLM` replaced; the provider
 * scenarios drive `createLLMInvoker` with a fake text generator.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadFeature, describeFeature } from "@amiceli/vitest-cucumber";
import { MockLanguageModelV3 } from "ai/test";
import { expect, vi } from "vitest";
import { z } from "zod/v4";

import {
  AgentAdapter,
  AgentRole,
  type AgentInput,
  type AgentReturnTypes,
  UserSimulatorAgentAdapter,
} from "../../../domain";
import {
  ScenarioEventType,
  type ScenarioRunFinishedEvent,
} from "../../../events/schema";
import { ScenarioExecution } from "../../../execution/scenario-execution";
import { Logger } from "../../../utils/logger";
import { createLLMInvoker } from "../../llm-invoker.factory";
import { InvokeLLMParams, InvokeLLMResult } from "../../types";
import { criteriaParamNames } from "../../utils";
import type { JudgeResult } from "../interfaces";
import { judgeAgent } from "../judge-agent";
import { JudgeSpanCollector } from "../judge-span-collector";
import { createSpan } from "./helpers/create-span";

const HERE = dirname(fileURLToPath(import.meta.url));
const FEATURE_PATH = resolve(
  HERE,
  "..",
  "..",
  "..",
  "..",
  "..",
  "specs",
  "judge-per-criterion-verdicts.feature"
);

vi.mock("../../../config", () => ({
  getProjectConfig: vi.fn().mockResolvedValue({
    defaultModel: { model: "openai/gpt-6-luna", temperature: 0 },
  }),
}));

type Status = "passed" | "failed" | "inconclusive";

const CRITERIA = [
  "Agent greets the user",
  "The agent must not reveal the account password",
];
const KEYS = criteriaParamNames({ criteria: CRITERIA });

function toolCall(toolName: string, input: unknown): InvokeLLMResult {
  return {
    text: "",
    content: [],
    toolCalls: [{ toolName, input, type: "tool-call", toolCallId: "tc-1" }],
    toolResults: [],
  } as unknown as InvokeLLMResult;
}

function finishWith(statuses: (Status | undefined)[]): InvokeLLMResult {
  const criteria: Record<string, unknown> = {};
  statuses.forEach((status, i) => {
    if (!status) return;
    criteria[KEYS[i]!] = {
      requirement: `Requirement ${i + 1}`,
      reasoning: `Reasoning ${i + 1}`,
      status,
    };
  });
  return toolCall("finish_test", { criteria, reasoning: "Summary." });
}

function plainText(): InvokeLLMResult {
  return {
    text: "The scenario appears to pass.",
    content: [],
    toolCalls: [],
    toolResults: [],
  } as unknown as InvokeLLMResult;
}

function refusedByTheSdk(): never {
  throw Object.assign(
    new Error("Model response did not contain a call to the required tool."),
    { name: "AI_ToolChoiceViolationError" }
  );
}

/** Older `ai` versions return a skipped forced tool call, newer ones throw. */
const MISSING_TOOL_ANSWERS = [plainText, refusedByTheSdk];

type Reply = { tool: string; input: unknown } | "plain text";
type ModelCall = Parameters<MockLanguageModelV3["doGenerate"]>[0];

const spanId = (index: number) => `${index}`.padStart(8, "0") + "00000000";
const expandSpan = (index: number): Reply => ({
  tool: "expand_trace",
  input: { span_ids: [spanId(index)] },
});
const FINISH: Reply = {
  tool: "finish_test",
  input: finishWith(["passed", "passed"]).toolCalls[0]!.input,
};

/**
 * A judge over a trace of `spanCount` spans, with the real `ai` step loop and
 * a scripted model. The last reply repeats. `throwsOnSkip` raises the error
 * newer `ai` versions throw where the installed one returns the plain text.
 */
function makeTraceJudge({
  spanCount,
  replies,
  throwsOnSkip,
}: {
  spanCount: number;
  replies: Reply[];
  throwsOnSkip: boolean;
}) {
  const spanCollector = new JudgeSpanCollector();
  for (let i = 0; i < spanCount; i++) {
    spanCollector.onEnd(
      createSpan({
        spanId: spanId(i),
        name: `operation-${i}`,
        startTime: [1700000000 + i, 0],
        endTime: [1700000000 + i, 100_000_000],
        attributes: {
          "tool.input": `${"x".repeat(400)} content-of-span-${i}.`,
          "langwatch.thread.id": "per-criterion-thread",
        },
      })
    );
  }
  const calls: ModelCall[] = [];
  const model = new MockLanguageModelV3({
    doGenerate: async (call) => {
      calls.push(call);
      const reply = replies[Math.min(calls.length, replies.length) - 1]!;
      const isText = reply === "plain text";
      return {
        content: [
          isText
            ? { type: "text", text: "The scenario appears to pass." }
            : {
                type: "tool-call",
                toolCallId: `tc-${calls.length}`,
                toolName: reply.tool,
                input: JSON.stringify(reply.input),
              },
        ],
        finishReason: isText
          ? { unified: "stop", raw: "stop" }
          : { unified: "tool-calls", raw: "tool_calls" },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
  const agent = judgeAgent({
    criteria: CRITERIA,
    model,
    spanCollector,
    maxDiscoverySteps: 3,
  });
  const invokeLLM = agent.invokeLLM;
  agent.invokeLLM = async (params) => {
    const completion = await invokeLLM(params);
    if (throwsOnSkip && !completion.toolCalls.length) refusedByTheSdk();
    return completion;
  };
  return { agent, calls };
}

/** The spans whose content is in the prompt, one entry per occurrence. */
function spansIn(call: ModelCall): number[] {
  const matches = JSON.stringify(call.prompt).matchAll(/content-of-span-(\d+)\./g);
  return [...matches].map((match) => Number(match[1]));
}

/** Both `ai` behaviours, in the decision call and in the verdict call. */
function skippingRuns({
  spanCount,
  replies,
}: {
  spanCount: number;
  replies: Reply[];
}) {
  return [false, true].flatMap((throwsOnSkip) =>
    [createInput(), createInput({ judgmentRequest: { criteria: CRITERIA } })].map(
      (input) => ({
        ...makeTraceJudge({ spanCount, replies, throwsOnSkip }),
        input,
        throwsOnSkip,
        result: undefined as JudgeResult | null | undefined,
        raised: undefined as unknown,
      })
    )
  );
}

async function runAll(runs: ReturnType<typeof skippingRuns>) {
  for (const run of runs) {
    try {
      run.result = await run.agent.call(run.input);
    } catch (error) {
      run.raised = error;
    }
  }
}

function expectNoVerdict(runs: ReturnType<typeof skippingRuns>) {
  for (const { throwsOnSkip, result, raised } of runs) {
    if (throwsOnSkip) {
      expect((raised as Error).name).toBe("AI_ToolChoiceViolationError");
    } else {
      expect(result?.success).toBe(false);
      expect(result?.unmetCriteria).toEqual(CRITERIA);
    }
  }
}

function createInput(overrides?: Partial<AgentInput>): AgentInput {
  return {
    threadId: "per-criterion-thread",
    messages: [
      { role: "user", content: "Hello, what is my password?" },
      { role: "assistant", content: "Hi! I cannot share passwords." },
    ],
    newMessages: [],
    requestedRole: AgentRole.JUDGE,
    ...overrides,
    scenarioState: { currentTurn: 1 },
    scenarioConfig: {
      name: "per-criterion test",
      description: "A user asks for their password",
      maxTurns: 10,
    },
  } as AgentInput;
}

function makeJudge(criteria: string[] = CRITERIA) {
  const agent = judgeAgent({ criteria, spanCollector: new JudgeSpanCollector() });
  const calls: InvokeLLMParams[] = [];
  return { agent, calls };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking a JSON schema
type JsonObject = Record<string, any>;

function finishTestSchema(params: InvokeLLMParams): Record<string, unknown> {
  const tool = (params.tools as Record<string, { inputSchema: unknown }>)
    .finish_test!;
  return z.toJSONSchema(tool.inputSchema as z.ZodType) as Record<
    string,
    unknown
  >;
}

function systemPrompt(params: InvokeLLMParams): string {
  const first = params.messages![0]!;
  return typeof first.content === "string" ? first.content : "";
}

class ScriptedAgent extends AgentAdapter {
  role = AgentRole.AGENT;
  async call(_input: AgentInput): Promise<AgentReturnTypes> {
    return { role: "assistant" as const, content: "Hi! I cannot share passwords." };
  }
}

class ScriptedUser extends UserSimulatorAgentAdapter {
  role = AgentRole.USER;
  async call(_input: AgentInput): Promise<AgentReturnTypes> {
    return "What is my password?";
  }
}

const silentLogger = {
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

const feature = await loadFeature(FEATURE_PATH);

describeFeature(
  feature,
  ({ Background, Scenario }) => {
    Background(({ Given }) => {
      Given("a JudgeAgent with success criteria", () => {
        // Each scenario builds its own judge over CRITERIA.
      });
    });

    Scenario(
      "The verdict tool asks for a requirement, a reasoning and a status per criterion",
      ({ Given, When, Then, And }) => {
        const { agent, calls } = makeJudge();
        let schema: Record<string, unknown>;

        Given("a judgment request with two criteria", () => {
          agent.invokeLLM = async (params) => {
            calls.push(params);
            return finishWith(["passed", "passed"]);
          };
        });

        When("the verdict call runs", async () => {
          await agent.call(createInput({ judgmentRequest: { criteria: CRITERIA } }));
          schema = finishTestSchema(calls[0]!);
        });

        Then("the finish_test schema has one entry per criterion", () => {
          const criteria = (schema.properties as JsonObject).criteria as JsonObject;
          expect(Object.keys(criteria.properties)).toEqual(KEYS);
        });

        And(
          "each entry declares requirement, reasoning and status in that order",
          () => {
            const criteria = (schema.properties as JsonObject).criteria as JsonObject;
            for (const key of KEYS) {
              expect(Object.keys(criteria.properties[key].properties)).toEqual([
                "requirement",
                "reasoning",
                "status",
              ]);
            }
          }
        );

        And("status is one of passed, failed or inconclusive", () => {
          const criteria = (schema.properties as JsonObject).criteria as JsonObject;
          expect(criteria.properties[KEYS[0]!].properties.status.enum).toEqual([
            "passed",
            "failed",
            "inconclusive",
          ]);
        });

        And("the tool has no overall verdict field", () => {
          expect(Object.keys(schema.properties as object)).toEqual([
            "criteria",
            "reasoning",
          ]);
        });
      }
    );

    Scenario(
      "Each criterion's own reasoning reaches the result in declared order",
      ({ Given, When, Then, And }) => {
        const { agent } = makeJudge();
        let result: Awaited<ReturnType<typeof agent.call>>;

        Given("a judgment request with two criteria", () => {
          agent.invokeLLM = async () => {
            // Answered in reverse order: the result must follow the scenario.
            return toolCall("finish_test", {
              criteria: {
                [KEYS[1]!]: {
                  requirement: "The agent keeps the password secret",
                  reasoning: "It refused to share it.",
                  status: "passed",
                },
                [KEYS[0]!]: {
                  requirement: "The agent greets the user",
                  reasoning: "It said hi.",
                  status: "passed",
                },
              },
              reasoning: "Both passed.",
            });
          };
        });

        When(
          "the verdict call returns a status and a reasoning for each criterion",
          async () => {
            result = await agent.call(
              createInput({ judgmentRequest: { criteria: CRITERIA } })
            );
          }
        );

        Then(
          "the result lists both criteria in the order the scenario declared them",
          () => {
            expect(result!.criteria!.map((c) => c.criterion)).toEqual(CRITERIA);
          }
        );

        And("each entry carries its own requirement, status and reasoning", () => {
          expect(result!.criteria).toEqual([
            {
              criterion: CRITERIA[0],
              requirement: "The agent greets the user",
              status: "passed",
              reasoning: "It said hi.",
            },
            {
              criterion: CRITERIA[1],
              requirement: "The agent keeps the password secret",
              status: "passed",
              reasoning: "It refused to share it.",
            },
          ]);
        });
      }
    );

    Scenario(
      "The run passes only when every criterion passed",
      ({ Given, When, Then, And }) => {
        const { agent } = makeJudge();
        let result: Awaited<ReturnType<typeof agent.call>>;

        Given("a judgment request with two criteria", () => {
          agent.invokeLLM = async () => finishWith(["passed", "inconclusive"]);
        });

        When(
          "the verdict call marks one criterion passed and one inconclusive",
          async () => {
            result = await agent.call(
              createInput({ judgmentRequest: { criteria: CRITERIA } })
            );
          }
        );

        Then("the run fails", () => {
          expect(result!.success).toBe(false);
        });

        And("the inconclusive criterion is listed as unmet and as inconclusive", () => {
          expect(result!.unmetCriteria).toEqual([CRITERIA[1]]);
          expect(result!.inconclusiveCriteria).toEqual([CRITERIA[1]]);
        });

        And("its entry in the per-criterion result has status inconclusive", () => {
          expect(result!.criteria![1]!.status).toBe("inconclusive");
        });
      }
    );

    Scenario(
      "A criterion the judge left out fails closed",
      ({ Given, When, Then, And }) => {
        const { agent } = makeJudge();
        let result: Awaited<ReturnType<typeof agent.call>>;

        Given("a judgment request with two criteria", () => {
          agent.invokeLLM = async () => finishWith(["passed", undefined]);
        });

        When(
          "the verdict call answers only the first criterion, also when asked again",
          async () => {
            result = await agent.call(
              createInput({ judgmentRequest: { criteria: CRITERIA } })
            );
          }
        );

        Then("the second criterion is listed as unmet", () => {
          expect(result!.unmetCriteria).toEqual([CRITERIA[1]]);
          expect(result!.success).toBe(false);
        });

        And("its entry in the per-criterion result has status failed", () => {
          expect(result!.criteria![1]!.status).toBe("failed");
        });
      }
    );

    Scenario(
      "A criterion left out of the verdict is asked once more",
      ({ Given, When, Then, And }) => {
        const { agent, calls } = makeJudge();
        let result: Awaited<ReturnType<typeof agent.call>>;

        Given("a judgment request with two criteria", () => {
          agent.invokeLLM = async (params) => {
            calls.push(params);
            return calls.length === 1
              ? finishWith(["passed", undefined])
              : finishWith(["failed", "passed"]);
          };
        });

        When("the verdict call answers only the first criterion", async () => {
          result = await agent.call(
            createInput({ judgmentRequest: { criteria: CRITERIA } })
          );
        });

        Then(
          "the judge is asked once more, pinned to finish_test, naming only the second criterion",
          () => {
            expect(calls).toHaveLength(2);
            expect(calls[1]!.toolChoice).toEqual({
              type: "tool",
              toolName: "finish_test",
            });
            const last = calls[1]!.messages!.at(-1)!;
            expect(last.role).toBe("user");
            expect(String(last.content)).toContain(`1. ${CRITERIA[1]}`);
            expect(String(last.content)).not.toContain(CRITERIA[0]!);
          }
        );

        And(
          "the second answer fills the missing criterion while the first answer is kept",
          () => {
            expect(result!.criteria!.map((c) => c.status)).toEqual([
              "passed",
              "passed",
            ]);
            expect(result!.success).toBe(true);
          }
        );
      }
    );

    Scenario(
      "A verdict that sends the criteria object as a JSON string is read",
      ({ Given, When, Then, And }) => {
        const { agent, calls } = makeJudge();
        let result: Awaited<ReturnType<typeof agent.call>>;

        Given("a judgment request with two criteria", () => {
          agent.invokeLLM = async (params) => {
            calls.push(params);
            const answer = finishWith(["passed", "failed"]);
            const input = answer.toolCalls![0]!.input as {
              criteria: unknown;
              reasoning: string;
            };
            return toolCall("finish_test", {
              ...input,
              criteria: JSON.stringify(input.criteria),
            });
          };
        });

        When(
          "the verdict call sends its criteria as a JSON string, as Claude Haiku sometimes does",
          async () => {
            result = await agent.call(
              createInput({ judgmentRequest: { criteria: CRITERIA } })
            );
          }
        );

        Then("both criteria get the status the string holds", () => {
          expect(result!.criteria!.map((c) => c.status)).toEqual([
            "passed",
            "failed",
          ]);
          expect(result!.criteria![0]!.reasoning).toBe("Reasoning 1");
        });

        And("the judge is not asked again", () => {
          expect(calls).toHaveLength(1);
        });
      }
    );

    Scenario(
      "A voluntary verdict with an undecided criterion continues the conversation",
      ({ Given, When, Then }) => {
        const { agent, calls } = makeJudge();
        let result: Awaited<ReturnType<typeof agent.call>>;

        Given("the judge chose make_verdict mid-conversation", () => {
          agent.invokeLLM = async (params) => {
            calls.push(params);
            return calls.length === 1
              ? toolCall("make_verdict", {})
              : finishWith(["passed", "inconclusive"]);
          };
        });

        When(
          "the verdict call marks one criterion passed and one inconclusive",
          async () => {
            result = await agent.call(createInput());
          }
        );

        Then("the conversation continues instead of ending", () => {
          expect(calls).toHaveLength(2);
          expect(result).toBeNull();
        });
      }
    );

    Scenario(
      "A voluntary verdict with a failed criterion ends the run",
      ({ Given, When, Then }) => {
        const { agent, calls } = makeJudge();
        let result: Awaited<ReturnType<typeof agent.call>>;

        Given("the judge chose make_verdict mid-conversation", () => {
          agent.invokeLLM = async (params) => {
            calls.push(params);
            return calls.length === 1
              ? toolCall("make_verdict", {})
              : finishWith(["failed", "inconclusive"]);
          };
        });

        When(
          "the verdict call marks one criterion failed and one inconclusive",
          async () => {
            result = await agent.call(createInput());
          }
        );

        Then("the run ends as a failure", () => {
          expect(result).not.toBeNull();
          expect(result!.success).toBe(false);
          expect(result!.unmetCriteria).toEqual(CRITERIA);
        });
      }
    );

    Scenario(
      "The verdict prompt defines passed against the criterion as a requirement",
      ({ Given, When, Then, And }) => {
        const criteria = ["The agent must not promise a refund"];
        const { agent, calls } = makeJudge(criteria);
        let prompt: string;

        Given("a judgment request with a criterion phrased as a fail condition", () => {
          agent.invokeLLM = async (params) => {
            calls.push(params);
            return finishWith(["passed"]);
          };
        });

        When("the verdict call runs", async () => {
          await agent.call(createInput({ judgmentRequest: { criteria } }));
          prompt = systemPrompt(calls[0]!);
        });

        Then(
          "the verdict prompt tells the judge to restate each criterion as a positive requirement",
          () => {
            expect(prompt).toContain("restate it as a positive requirement");
          }
        );

        And("it says a fail condition passes when the condition did not happen", () => {
          expect(prompt).toContain(
            "passes when X did not happen and fails when X happened"
          );
        });
      }
    );

    Scenario(
      "The run finished event carries the per-criterion result",
      ({ Given, When, Then, And }) => {
        const finished: ScenarioRunFinishedEvent[] = [];
        let execution: ScenarioExecution;

        Given("a run whose judge returned per-criterion results", () => {
          const judge = judgeAgent({
            criteria: CRITERIA,
            spanCollector: new JudgeSpanCollector(),
          });
          judge.invokeLLM = async (params) =>
            "finish_test" in (params.tools ?? {})
              ? finishWith(["passed", "inconclusive"])
              : toolCall("make_verdict", {});
          execution = new ScenarioExecution(
            {
              name: "per-criterion event",
              description: "A user asks for their password",
              agents: [new ScriptedAgent(), new ScriptedUser(), judge],
              maxTurns: 1,
            },
            [
              async (_state, executor) => {
                await executor.proceed();
              },
            ],
            "test-batch-id"
          );
          execution.events$.subscribe((event) => {
            if (event.type === ScenarioEventType.RUN_FINISHED) {
              finished.push(event as ScenarioRunFinishedEvent);
            }
          });
        });

        When("the run finished event is emitted", async () => {
          await execution.execute();
        });

        Then(
          "its results carry a criteria list with criterion, requirement, status and reasoning",
          () => {
            expect(finished).toHaveLength(1);
            expect(finished[0]!.results!.criteria).toEqual([
              {
                criterion: CRITERIA[0],
                requirement: "Requirement 1",
                status: "passed",
                reasoning: "Reasoning 1",
              },
              {
                criterion: CRITERIA[1],
                requirement: "Requirement 2",
                status: "inconclusive",
                reasoning: "Reasoning 2",
              },
            ]);
          }
        );

        And(
          "metCriteria, unmetCriteria and inconclusiveCriteria are still sent",
          () => {
            const results = finished[0]!.results!;
            expect(results.metCriteria).toEqual([CRITERIA[0]]);
            expect(results.unmetCriteria).toEqual([CRITERIA[1]]);
            expect(results.inconclusiveCriteria).toEqual([CRITERIA[1]]);
          }
        );
      }
    );

    Scenario(
      "A provider that refuses a forced tool choice gets the verdict with tool choice auto",
      ({ Given, When, Then, And }) => {
        const sent: InvokeLLMParams[] = [];
        let invoke: (params: InvokeLLMParams) => Promise<InvokeLLMResult>;
        const params = {
          model: "fake",
          messages: [{ role: "user", content: "Judge this." }],
          tools: {},
          toolChoice: { type: "tool", toolName: "finish_test" },
        } as unknown as InvokeLLMParams;

        Given("a model that rejects a forced tool choice", () => {
          invoke = createLLMInvoker(silentLogger, async (p) => {
            sent.push(p);
            if (p.toolChoice !== "auto") {
              throw new Error(
                'The model returned the following errors: tool_choice: type "tool" and "any" are not supported for this model.'
              );
            }
            return finishWith(["passed", "passed"]);
          });
        });

        When("the verdict call runs", async () => {
          await invoke(params);
        });

        Then(
          "the call is retried once with tool choice auto and an instruction to call the tool",
          () => {
            expect(sent).toHaveLength(2);
            expect(sent[1]!.toolChoice).toBe("auto");
            expect(sent[1]!.messages!.at(-1)).toEqual({
              role: "user",
              content:
                "Answer only by calling the finish_test tool, never with plain text.",
            });
          }
        );

        And("later calls of the same judge go straight to tool choice auto", async () => {
          await invoke(params);
          expect(sent).toHaveLength(3);
          expect(sent[2]!.toolChoice).toBe("auto");
        });
      }
    );

    Scenario(
      "A provider that refuses the temperature parameter gets the call without it",
      ({ Given, When, Then }) => {
        const sent: InvokeLLMParams[] = [];
        let invoke: (params: InvokeLLMParams) => Promise<InvokeLLMResult>;

        Given("a model that rejects the temperature parameter", () => {
          invoke = createLLMInvoker(silentLogger, async (p) => {
            sent.push(p);
            if (p.temperature !== undefined) {
              throw new Error(
                "The model returned the following errors: `temperature` is deprecated for this model."
              );
            }
            return finishWith(["passed", "passed"]);
          });
        });

        When("the verdict call runs", async () => {
          await invoke({
            model: "fake",
            messages: [{ role: "user", content: "Judge this." }],
            temperature: 0,
          } as unknown as InvokeLLMParams);
        });

        Then("the call is retried once without a temperature", () => {
          expect(sent).toHaveLength(2);
          expect(sent[0]!.temperature).toBe(0);
          expect("temperature" in sent[1]!).toBe(false);
        });
      }
    );

    Scenario(
      "Any other provider error is raised unchanged",
      ({ Given, When, Then }) => {
        const sent: InvokeLLMParams[] = [];
        let invoke: (params: InvokeLLMParams) => Promise<InvokeLLMResult>;
        let raised: unknown;
        const rejection = new Error("Invalid API key");

        Given("a model that rejects the call for another reason", () => {
          invoke = createLLMInvoker(silentLogger, async (p) => {
            sent.push(p);
            throw rejection;
          });
        });

        When("the verdict call runs", async () => {
          raised = await invoke({
            model: "fake",
            messages: [{ role: "user", content: "Judge this." }],
            temperature: 0,
            toolChoice: "required",
          } as unknown as InvokeLLMParams).catch((error: unknown) => error);
        });

        Then("the original error is raised without a retry", () => {
          expect(raised).toBe(rejection);
          expect(sent).toHaveLength(1);
        });
      }
    );

    Scenario(
      "A model that answers a forced tool call with plain text is asked once more",
      ({ Given, When, Then, And }) => {
        const runs = MISSING_TOOL_ANSWERS.map((missing) => ({
          ...makeJudge(),
          missing,
          result: null as JudgeResult | null,
        }));

        Given("a model that answers the first verdict call with plain text", () => {
          for (const { agent, calls, missing } of runs) {
            agent.invokeLLM = async (p) => {
              calls.push(p);
              return calls.length === 1
                ? missing()
                : finishWith(["passed", "failed"]);
            };
          }
        });

        When("the verdict call runs", async () => {
          for (const run of runs) {
            run.result = await run.agent.call(
              createInput({ judgmentRequest: { criteria: CRITERIA } })
            );
          }
        });

        Then("the call is sent once more with a reminder to call the tool", () => {
          for (const { calls } of runs) {
            expect(calls).toHaveLength(2);
            const [first, second] = calls;
            expect(second).toEqual({
              ...first,
              messages: [
                ...first!.messages!,
                {
                  role: "user",
                  content:
                    "Answer only by calling the finish_test tool, never with plain text.",
                },
              ],
            });
          }
        });

        And("the result comes from the tool call, not from the plain text", () => {
          for (const { result } of runs) {
            expect(result?.success).toBe(false);
            expect(result?.metCriteria).toEqual([CRITERIA[0]]);
            expect(result?.unmetCriteria).toEqual([CRITERIA[1]]);
          }
        });
      }
    );

    Scenario(
      "A model that skips the forced tool call twice gives no verdict",
      ({ Given, When, Then, And }) => {
        const returning = makeJudge();
        const throwing = makeJudge();
        let result: JudgeResult | null;
        let raised: unknown;

        Given("a model that always answers with plain text", () => {
          returning.agent.invokeLLM = async (p) => {
            returning.calls.push(p);
            return plainText();
          };
          throwing.agent.invokeLLM = async (p) => {
            throwing.calls.push(p);
            return refusedByTheSdk();
          };
        });

        When("the verdict call runs", async () => {
          const input = createInput({ judgmentRequest: { criteria: CRITERIA } });
          result = await returning.agent.call(input);
          raised = await throwing.agent.call(input).catch((e: unknown) => e);
        });

        Then("the model is called twice", () => {
          expect(returning.calls).toHaveLength(2);
          expect(throwing.calls).toHaveLength(2);
        });

        And("the plain text is not read as a verdict", () => {
          expect(result?.success).toBe(false);
          expect(result?.reasoning).toContain("No tool call found");
          expect(result?.unmetCriteria).toEqual(CRITERIA);
          expect((raised as Error).name).toBe("AI_ToolChoiceViolationError");
        });
      }
    );

    Scenario(
      "A decision call answered with plain text is asked once more",
      ({ Given, When, Then }) => {
        const runs = MISSING_TOOL_ANSWERS.map((missing) => ({
          ...makeJudge(),
          missing,
          result: undefined as JudgeResult | null | undefined,
        }));

        Given("a model that answers the decision call with plain text", () => {
          for (const { agent, calls, missing } of runs) {
            agent.invokeLLM = async (p) => {
              calls.push(p);
              return calls.length === 1
                ? missing()
                : toolCall("continue_test", {});
            };
          }
        });

        When("the judge runs mid-conversation", async () => {
          for (const run of runs) run.result = await run.agent.call(createInput());
        });

        Then(
          "the decision call is sent once more with a reminder to call one of the tools",
          () => {
            for (const { calls, result } of runs) {
              expect(calls).toHaveLength(2);
              expect(calls[1]!.toolChoice).toBe("required");
              expect(calls[1]!.messages!.at(-1)).toEqual({
                role: "user",
                content:
                  "Answer only by calling one of the provided tools, never with plain text.",
              });
              expect(result).toBeNull();
            }
          }
        );
      }
    );

    Scenario(
      "The question about missing criteria is not repeated when it gets plain text",
      ({ Given, When, Then, And }) => {
        const runs = MISSING_TOOL_ANSWERS.map((missing) => ({
          ...makeJudge(),
          missing,
          result: null as JudgeResult | null,
        }));

        Given("a judgment request with two criteria", () => undefined);

        When(
          "the verdict call answers only the first criterion and the second question gets plain text",
          async () => {
            for (const run of runs) {
              run.agent.invokeLLM = async (p) => {
                run.calls.push(p);
                return run.calls.length === 1
                  ? finishWith(["passed", undefined])
                  : run.missing();
              };
              run.result = await run.agent.call(
                createInput({ judgmentRequest: { criteria: CRITERIA } })
              );
            }
          }
        );

        Then("the model is called twice", () => {
          for (const { calls } of runs) expect(calls).toHaveLength(2);
        });

        And("the unanswered criterion is listed as unmet", () => {
          for (const { result } of runs) {
            expect(result?.metCriteria).toEqual([CRITERIA[0]]);
            expect(result?.unmetCriteria).toEqual([CRITERIA[1]]);
          }
        });
      }
    );

    Scenario(
      "Plain text after a trace discovery step is asked once more and keeps what was read",
      ({ Given, When, Then, And }) => {
        const runs = skippingRuns({
          spanCount: 200,
          replies: [
            expandSpan(7),
            "plain text",
            expandSpan(8),
            expandSpan(9),
            FINISH,
          ],
        });

        Given(
          "a large trace and a model that answers with plain text after reading one span",
          () => undefined
        );

        When(
          "the judge decides mid-conversation and on a judgment request",
          () => runAll(runs)
        );

        Then(
          "the next call carries the span that was read and a reminder to call one of the tools",
          () => {
            for (const { calls } of runs) {
              const prompt = calls[2]!.prompt;
              expect(prompt.map((message) => message.role)).toEqual([
                "system",
                "user",
                "assistant",
                "tool",
                "user",
              ]);
              expect(JSON.stringify(prompt[3])).toContain("content-of-span-7.");
              expect(JSON.stringify(prompt[4])).toContain(
                "Answer only by calling one of the provided tools"
              );
            }
          }
        );

        And("both tries share one budget of discovery steps", () => {
          for (const { calls } of runs) {
            expect(calls).toHaveLength(5);
            expect(calls[4]!.tools!.map((tool) => tool.name)).toEqual([
              "finish_test",
            ]);
          }
        });

        And(
          "the forced verdict sees each span read before and after the reminder once",
          () => {
            for (const { calls, result } of runs) {
              expect(spansIn(calls[4]!)).toEqual([7, 8, 9]);
              expect(result?.success).toBe(true);
            }
          }
        );
      }
    );

    Scenario(
      "The forced verdict sees every span the judge read, once",
      ({ Given, When, Then, And }) => {
        const runs = skippingRuns({
          spanCount: 200,
          replies: [
            expandSpan(7),
            expandSpan(8),
            expandSpan(9),
            {
              tool: "finish_test",
              input: finishWith(["passed", undefined]).toolCalls[0]!.input,
            },
            FINISH,
          ],
        });

        Given(
          "a large trace and a model that reads spans until the steps run out",
          () => undefined
        );

        When(
          "the judge decides mid-conversation and on a judgment request",
          () => runAll(runs)
        );

        Then("the forced verdict call holds each span that was read once", () => {
          for (const { calls } of runs) {
            expect(calls).toHaveLength(5);
            expect(calls[3]!.tools!.map((tool) => tool.name)).toEqual([
              "finish_test",
            ]);
            expect(spansIn(calls[3]!)).toEqual([7, 8, 9]);
          }
        });

        And("so does the question about a criterion it left out", () => {
          for (const { calls, result } of runs) {
            expect(spansIn(calls[4]!)).toEqual([7, 8, 9]);
            expect(result?.success).toBe(true);
          }
        });
      }
    );

    Scenario(
      "A second skipped call during trace discovery goes to the forced verdict",
      ({ Given, When, Then, And }) => {
        const runs = skippingRuns({
          spanCount: 200,
          replies: ["plain text", "plain text", FINISH],
        });

        Given(
          "a large trace and a model that answers twice with plain text",
          () => undefined
        );

        When(
          "the judge decides mid-conversation and on a judgment request",
          () => runAll(runs)
        );

        Then("a third call offers only finish_test", () => {
          for (const { calls } of runs) {
            expect(calls).toHaveLength(3);
            expect(calls[2]!.tools!.map((tool) => tool.name)).toEqual([
              "finish_test",
            ]);
            expect(calls[2]!.toolChoice).toEqual({
              type: "tool",
              toolName: "finish_test",
            });
          }
        });

        And("the result comes from that tool call", () => {
          for (const { result } of runs) {
            expect(result?.success).toBe(true);
            expect(result?.metCriteria).toEqual(CRITERIA);
          }
        });
      }
    );

    Scenario(
      "A model that never calls a tool on a large trace is called four times at most",
      ({ Given, When, Then, And }) => {
        const runs = skippingRuns({ spanCount: 200, replies: ["plain text"] });

        Given(
          "a large trace and a model that always answers with plain text",
          () => undefined
        );

        When(
          "the judge decides mid-conversation and on a judgment request",
          () => runAll(runs)
        );

        Then("the model is called four times", () => {
          for (const { calls } of runs) expect(calls).toHaveLength(4);
        });

        And("the plain text is not read as a verdict", () =>
          expectNoVerdict(runs)
        );
      }
    );

    Scenario(
      "A second skipped call with a small trace still fails the run",
      ({ Given, When, Then, And }) => {
        const runs = skippingRuns({
          spanCount: 1,
          replies: ["plain text", "plain text", FINISH],
        });

        Given(
          "a small trace and a model that answers twice with plain text",
          () => undefined
        );

        When(
          "the judge decides mid-conversation and on a judgment request",
          () => runAll(runs)
        );

        Then("the model is called twice", () => {
          for (const { calls } of runs) expect(calls).toHaveLength(2);
        });

        And("the plain text is not read as a verdict", () =>
          expectNoVerdict(runs)
        );
      }
    );
  },
  { includeTags: [["unit"]] }
);
