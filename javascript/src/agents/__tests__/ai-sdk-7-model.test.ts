/**
 * Covers specs/ai-sdk-7-models.feature with the real AI SDK 7 OpenAI provider; only the HTTP
 * endpoint is a stand-in.
 */
import { createOpenAI as createOpenAIForAiSdk6 } from "@ai-sdk/openai";
import { generateText, type ModelMessage } from "ai";
import { createOpenAI } from "ai-sdk-7-openai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentRole } from "../../domain";
import { run } from "../../runner";
import { toLanguageModel } from "../ai-sdk-7-model";
import { judgeAgent } from "../judge";
import { userSimulatorAgent } from "../user-simulator-agent";

vi.mock("../../config/get-project-config", () => ({
  getProjectConfig: vi.fn().mockResolvedValue(null),
}));

interface ChatRequest {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
}

const answer = (message: Record<string, unknown>) => ({
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 0,
  model: "test-model",
  choices: [
    {
      index: 0,
      finish_reason: message.tool_calls ? "tool_calls" : "stop",
      message: { role: "assistant", content: null, ...message },
    },
  ],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});

function aiSdk7Model(reply: (request: ChatRequest) => Record<string, unknown>) {
  const requests: ChatRequest[] = [];
  const provider = createOpenAI({
    apiKey: "test",
    baseURL: "http://model.test/v1",
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as ChatRequest;
      requests.push(request);
      return Response.json(answer(reply(request)));
    },
  });
  return { model: provider.chat("test-model"), requests };
}

const verdict = {
  criteria: {
    the_agent_greets_the_user: {
      requirement: "The agent greets the user",
      reasoning: "It said hello",
      status: "passed",
    },
  },
  reasoning: "The agent greeted the user",
};

describe("given a model from an AI SDK 7 provider", () => {
  beforeEach(() => {
    vi.stubEnv("LANGWATCH_API_KEY", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** @scenario "The user simulator talks through an AI SDK 7 model" */
  it("gives the user simulator its text", async () => {
    const { model } = aiSdk7Model(() => ({ content: "where is my order" }));
    const result = await run(
      {
        name: "simulator",
        description: "The user looks for an order",
        agents: [
          { role: AgentRole.AGENT, call: async () => "Which one?" },
          userSimulatorAgent({ model }),
        ],
        script: [
          async (_state, executor) => {
            await executor.user();
            await executor.succeed();
          },
        ],
      },
      { tracing: "private" }
    );

    expect(result.messages[0]).toMatchObject({
      role: "user",
      content: "where is my order",
    });
  });

  /** @scenario "The judge decides through an AI SDK 7 model" */
  it("gives the judge its tool calls", async () => {
    const { model } = aiSdk7Model(({ tools }) => {
      const names = tools?.map((tool) => tool.function.name) ?? [];
      const name = names.includes("finish_test") ? "finish_test" : names[0];
      return {
        tool_calls: [
          {
            id: "call-1",
            type: "function",
            function: { name, arguments: JSON.stringify(verdict) },
          },
        ],
      };
    });
    const result = await run(
      {
        name: "judge",
        description: "The agent greets the user",
        agents: [
          { role: AgentRole.AGENT, call: async () => "Hello!" },
          { role: AgentRole.USER, call: async () => "hi" },
          judgeAgent({ model, criteria: ["The agent greets the user"] }),
        ],
        script: [
          async (_state, executor) => {
            await executor.user("hi");
            await executor.agent();
            await executor.judge();
          },
        ],
      },
      { tracing: "private" }
    );

    expect(result.success).toBe(true);
    expect(result.metCriteria).toEqual(["The agent greets the user"]);
  });

  /** @scenario "Files in the conversation reach an AI SDK 7 model" */
  it("receives images as bytes and as a URL", async () => {
    const { model, requests } = aiSdk7Model(() => ({ content: "ok" }));
    const messages: ModelMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image", image: new Uint8Array([137, 80, 78, 71]), mediaType: "image/png" },
          { type: "image", image: new URL("https://img.test/a.png"), mediaType: "image/png" },
        ],
      },
    ];

    await generateText({ model: toLanguageModel(model), messages });

    expect(requests[0]?.messages[0]?.content).toEqual([
      { type: "text", text: "look" },
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw==" } },
      { type: "image_url", image_url: { url: "https://img.test/a.png" } },
    ]);
  });

  /** @scenario "Files returned by a tool reach an AI SDK 7 model" */
  it("receives a tool's image as an AI SDK 7 file part", async () => {
    const doGenerate = vi.fn().mockResolvedValue({
      content: [{ type: "text", text: "ok" }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: { inputTokens: {}, outputTokens: {} },
      warnings: [],
    });
    await generateText({
      model: toLanguageModel({
        specificationVersion: "v4",
        provider: "test",
        modelId: "test-model",
        supportedUrls: {},
        doGenerate,
      }),
      messages: [
        { role: "user", content: "show me" },
        {
          role: "assistant",
          content: [{ type: "tool-call", toolCallId: "1", toolName: "shot", input: {} }],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "1",
              toolName: "shot",
              output: {
                type: "content",
                value: [
                  { type: "text", text: "here" },
                  { type: "image-data", data: "iVBORw==", mediaType: "image/png" },
                ],
              },
            },
          ],
        },
      ],
    });

    const { prompt } = doGenerate.mock.calls[0]![0] as {
      prompt: { content: { output: { value: unknown[] } }[] }[];
    };
    expect(prompt[2]?.content[0]?.output.value).toEqual([
      expect.objectContaining({ type: "text", text: "here" }),
      {
        type: "file",
        data: { type: "data", data: "iVBORw==" },
        mediaType: "image/png",
      },
    ]);
  });
});

describe("given a model AI SDK 6 already takes", () => {
  /** @scenario "Models of AI SDK 5 and 6 are passed on unchanged" */
  it("returns the same value", () => {
    const model = createOpenAIForAiSdk6({ apiKey: "test" }).chat("gpt-6-luna");
    expect(model.specificationVersion).toBe("v3");
    expect(toLanguageModel(model)).toBe(model);
    expect(toLanguageModel("openai/gpt-6-luna")).toBe("openai/gpt-6-luna");
  });
});
