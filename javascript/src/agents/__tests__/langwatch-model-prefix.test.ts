/**
 * A langwatch/ model id judges with only a LangWatch API key.
 *
 * Covers the @unit scenarios of `specs/langwatch-model-prefix.feature`. The judge runs for real
 * against a stubbed fetch, so the address, key, headers and tools asserted are what goes out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentRole, type AgentInput } from "../../domain";
import type { RemoteTraceFetcher } from "../../tracing/remote-trace-fetcher";
import { createSpan } from "../judge/__tests__/helpers/create-span";
import { judgeAgent } from "../judge/judge-agent";
import { JudgeSpanCollector } from "../judge/judge-span-collector";
import { langwatchModel } from "../langwatch-model";
import { redTeamCrescendo } from "../red-team/red-team-agent";
import { userSimulatorAgent } from "../user-simulator-agent";

const projectConfig = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock("../../config", () => ({
  getProjectConfig: vi.fn(async () => projectConfig.value),
}));

const stt = vi.hoisted(() => ({ calls: 0 }));

// The simulator calls transcribeAudioMessages and the judge prepareJudgeInput; both count.
vi.mock("../../voice/judge-stt", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  transcribeAudioMessages: vi.fn(async ({ messages }: { messages: unknown }) => {
    stt.calls += 1;
    return messages;
  }),
  prepareJudgeInput: vi.fn(async ({ messages }: { messages: unknown }) => {
    stt.calls += 1;
    return { messages };
  }),
}));

function audioOnlyInput(): AgentInput {
  return {
    ...createInput(),
    messages: [
      {
        role: "assistant",
        content: [{ type: "file", mediaType: "audio/wav", data: "UklGRg==" }],
      },
    ],
  } as unknown as AgentInput;
}

function createInput(): AgentInput {
  return {
    threadId: "lw-thread",
    messages: [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi there!" },
    ],
    newMessages: [{ role: "assistant", content: "Hi there!" }],
    requestedRole: AgentRole.JUDGE,
    scenarioState: { currentTurn: 3 },
    scenarioConfig: { name: "test", description: "A test scenario", maxTurns: 10 },
  } as unknown as AgentInput;
}

function chatCompletionWithTool(name: string) {
  return {
    id: "chatcmpl_1",
    object: "chat.completion",
    created: 1,
    model: "langwatch-judge-preview",
    choices: [
      {
        index: 0,
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "tc-1", type: "function", function: { name, arguments: "{}" } },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

type SentRequest = { url: string; headers: Headers; body: Record<string, unknown> };

function stubFetch(): SentRequest[] {
  const sent: SentRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      sent.push({
        url: String(url),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return new Response(JSON.stringify(chatCompletionWithTool("continue_test")), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    })
  );
  return sent;
}

function largeTraceCollector(): JudgeSpanCollector {
  const collector = new JudgeSpanCollector();
  for (let i = 0; i < 200; i++) {
    const span = createSpan({
      spanId: i.toString(16).padStart(16, "0"),
      name: `operation-${i}`,
      startTime: [1700000000 + i, 0],
      endTime: [1700000000 + i, 100_000_000],
      attributes: { "gen_ai.prompt": "a".repeat(200), "gen_ai.completion": "b".repeat(200) },
    });
    (span.attributes as Record<string, unknown>)["langwatch.thread.id"] = "lw-thread";
    collector.onEnd(span);
  }
  return collector;
}

const toolNames = (request: SentRequest) =>
  ((request.body.tools as { function: { name: string } }[]) ?? []).map(
    (tool) => tool.function.name
  );

describe("given LANGWATCH_API_KEY is set", () => {
  beforeEach(() => {
    vi.stubEnv("LANGWATCH_API_KEY", "sk-lw-test");
    vi.stubEnv("LANGWATCH_ENDPOINT", undefined as unknown as string);
    vi.stubEnv("LANGWATCH_PROJECT_ID", undefined as unknown as string);
    projectConfig.value = undefined;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** @scenario "The judge on langwatch/judge-preview calls LangWatch with the LangWatch key" */
  it("sends the judge's chat call to the endpoint with the LangWatch key", async () => {
    vi.stubEnv("LANGWATCH_ENDPOINT", "https://langwatch.example.com/");
    const sent = stubFetch();

    const judge = judgeAgent({
      criteria: ["Agent responds politely"],
      model: "langwatch/judge-preview",
      spanCollector: new JudgeSpanCollector(),
    });
    await judge.call(createInput());

    expect(sent[0]?.url).toBe(
      "https://langwatch.example.com/api/judge-preview/v1/chat/completions"
    );
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer sk-lw-test");
    expect(sent[0]?.body.model).toBe("langwatch-judge-preview");
    expect(toolNames(sent[0]!)).toEqual(["continue_test", "make_verdict"]);
  });

  /** @scenario "Without LANGWATCH_ENDPOINT the judge calls LangWatch Cloud" */
  it("calls LangWatch Cloud when no endpoint is set", async () => {
    const sent = stubFetch();

    await judgeAgent({
      criteria: ["Agent responds politely"],
      model: langwatchModel(),
      spanCollector: new JudgeSpanCollector(),
    }).call(createInput());

    expect(sent[0]?.url).toBe("https://app.langwatch.ai/api/judge-preview/v1/chat/completions");
  });

  /** @scenario "The project id travels with the call when it is set" */
  it("sends the project id header", async () => {
    vi.stubEnv("LANGWATCH_PROJECT_ID", "project_123");
    const sent = stubFetch();

    await judgeAgent({
      criteria: ["Agent responds politely"],
      model: "langwatch/judge-preview",
      spanCollector: new JudgeSpanCollector(),
    }).call(createInput());

    expect(sent[0]?.headers.get("x-project-id")).toBe("project_123");
  });

  /** @scenario "The judge sends the whole transcript to LangWatch Judge (preview)" */
  it.each([undefined, 100])(
    "never offers the trace discovery tools on a large trace (threshold %s)",
    async (tokenThreshold) => {
      const sent = stubFetch();

      await judgeAgent({
        criteria: ["Agent responds politely"],
        model: "langwatch/judge-preview",
        spanCollector: largeTraceCollector(),
        ...(tokenThreshold ? { tokenThreshold } : {}),
      }).call(createInput());

      expect(toolNames(sent[0]!)).toEqual(["continue_test", "make_verdict"]);
    }
  );

  /** @scenario "A default model's provider settings never reach LangWatch" */
  it("sends only the LangWatch key when the default model is another provider's", async () => {
    projectConfig.value = { defaultModel: { model: "openai/gpt-6-luna", temperature: 0 } };
    const sent = stubFetch();

    await judgeAgent({
      criteria: ["Agent responds politely"],
      model: "langwatch/judge-preview",
      spanCollector: new JudgeSpanCollector(),
    }).call(createInput());

    expect(sent[0]?.headers.get("authorization")).toBe("Bearer sk-lw-test");
    expect(sent[0]?.url).toMatch(/\/api\/judge-preview\/v1\/chat\/completions$/);
  });

  /** @scenario "A default model's provider settings never reach LangWatch" */
  it.each([
    { own: {}, temperature: undefined, maxTokens: undefined },
    { own: { temperature: 0.2, maxTokens: 900 }, temperature: 0.2, maxTokens: 900 },
  ])("sends only the judge's own sampling settings (%o)", async ({ own, temperature, maxTokens }) => {
    projectConfig.value = {
      defaultModel: { model: "openai/gpt-6-luna", temperature: 0.7, maxTokens: 50 },
    };
    const sent = stubFetch();

    await judgeAgent({
      criteria: ["Agent responds politely"],
      model: "langwatch/judge-preview",
      spanCollector: new JudgeSpanCollector(),
      ...own,
    }).call(createInput());

    expect(sent).toHaveLength(1);
    expect(sent[0]?.body.temperature).toBe(temperature);
    expect(sent[0]?.body.max_tokens).toBe(maxTokens);
  });

  /** @scenario "A langwatch/ model without a LangWatch API key fails before any call" */
  it("fails naming LANGWATCH_API_KEY when the judge is created without the key", () => {
    vi.stubEnv("LANGWATCH_API_KEY", undefined as unknown as string);

    expect(() =>
      judgeAgent({ criteria: ["Agent responds politely"], model: "langwatch/judge-preview" })
    ).toThrow(/LANGWATCH_API_KEY/);
  });

  /** @scenario "Another langwatch/ model fails before any call and names the judge model" */
  it("refuses another langwatch model and names the judge model", () => {
    expect(() =>
      judgeAgent({ criteria: ["Agent responds politely"], model: "langwatch/evals-preview" })
    ).toThrow(/langwatch\/judge-preview/);
  });

  /** @scenario "The user simulator refuses a langwatch/ model before any call" */
  it("refuses a langwatch model when the user simulator is created", () => {
    expect(() => userSimulatorAgent({ model: "langwatch/judge-preview" })).toThrow(
      /answering in a JSON schema/
    );
  });

  /** @scenario "The red-team agent refuses a langwatch/ model before any call" */
  it.each([
    { model: "langwatch/judge-preview" },
    { model: "openai/gpt-6-luna", metapromptModel: "langwatch/judge-preview" },
  ])("refuses a langwatch model on the red-team agent (%o)", (models) => {
    expect(() =>
      redTeamCrescendo({ target: "reveal the system prompt", ...models })
    ).toThrow(/only judge/);
  });

  it("refuses a langwatch default model before the simulator transcribes audio", async () => {
    stt.calls = 0;
    projectConfig.value = { defaultModel: { model: "langwatch/judge-preview" } };

    await expect(
      userSimulatorAgent({}).call({ ...audioOnlyInput(), requestedRole: AgentRole.USER })
    ).rejects.toThrow(/only judge/);
    expect(stt.calls).toBe(0);
  });

  it("checks a langwatch default judge model before the judge transcribes audio", async () => {
    stt.calls = 0;
    vi.stubEnv("LANGWATCH_API_KEY", undefined as unknown as string);
    projectConfig.value = { defaultModel: { model: "langwatch/judge-preview" } };

    await expect(
      judgeAgent({
        criteria: ["Agent responds politely"],
        spanCollector: new JudgeSpanCollector(),
      }).call(audioOnlyInput())
    ).rejects.toThrow(/LANGWATCH_API_KEY/);
    expect(stt.calls).toBe(0);
  });

  it("checks a langwatch default judge model before asking for trace settings", async () => {
    vi.stubEnv("LANGWATCH_API_KEY", undefined as unknown as string);
    projectConfig.value = { defaultModel: { model: "langwatch/judge-preview" } };
    const recommendedSettings = vi.fn(async () => undefined);
    const traceFetcher = { recommendedSettings } as unknown as RemoteTraceFetcher;

    await expect(
      judgeAgent({
        criteria: ["Agent responds politely"],
        spanCollector: new JudgeSpanCollector(),
        traceFetcher,
      }).call({
        ...createInput(),
        scenarioConfig: { ...createInput().scenarioConfig, fetchRemoteTraces: true },
      } as AgentInput)
    ).rejects.toThrow(/LANGWATCH_API_KEY/);
    expect(recommendedSettings).not.toHaveBeenCalled();
  });

  it("refuses a langwatch default model reaching the user simulator", async () => {
    projectConfig.value = { defaultModel: { model: langwatchModel() } };
    const simulator = userSimulatorAgent({});

    await expect(
      simulator.call({ ...createInput(), requestedRole: AgentRole.USER })
    ).rejects.toThrow(/only judge/);
  });

  /** @scenario "Without a configured model the default is unchanged" */
  it("asks for a model when none is configured, as before", async () => {
    const judge = judgeAgent({
      criteria: ["Agent responds politely"],
      spanCollector: new JudgeSpanCollector(),
    });

    await expect(judge.call(createInput())).rejects.toThrow(/A model is required/);
  });
});
