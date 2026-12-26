/** Covers specs/eve-addon.feature: the conversation between the simulated user and an eve agent. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createOpenAI } from "@ai-sdk/openai";
import type { EveEvalContext } from "eve/evals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { langwatchReporter } from "../reporter";
import { simulateUser, type Interaction } from "../simulate-user";

const LINES = ["where is my order", "it is A-1001", "cancel it then"];

let models: Server;
let modelsUrl: string;
let langwatch: Server;
let modelRequests: { model: string; messages: unknown[]; tools?: unknown[] }[];
let statuses: string[];
let undecided: boolean;
let events: {
  type: string;
  messages?: {
    role: string;
    content?: string;
    trace_id?: string;
    toolCallId?: string;
    toolCalls?: { id: string }[];
  }[];
}[];
let holdModel: boolean;
let modelAborted: boolean;

const listen = async (server: Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

/** Plays the user and the judge: the judge decides once the user asked to cancel. */
function complete(body: { messages: { role: string }[]; tools?: any[] }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const tool = (name: string, args: unknown) => ({
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "call", type: "function", function: { name, arguments: JSON.stringify(args) } },
    ],
  });
  const tools = new Map(body.tools?.map((entry) => [entry.function.name, entry.function]));
  if (tools.has("make_verdict"))
    return !undecided && JSON.stringify(body.messages).includes("cancel it then")
      ? tool("make_verdict", {})
      : tool("continue_test", {});
  if (tools.has("finish_test")) {
    if (undecided) return { role: "assistant", content: "I am not sure." };
    const { properties } = tools.get("finish_test").parameters.properties.criteria;
    return tool("finish_test", {
      criteria: Object.fromEntries(
        Object.keys(properties).map((key, index) => [
          key,
          { requirement: key, reasoning: "seen", status: statuses[index] ?? "passed" },
        ]),
      ),
      reasoning: "The order was cancelled.",
    });
  }
  const said = body.messages.filter(({ role }) => role === "assistant").length;
  return { role: "assistant", content: LINES[Math.min(said, LINES.length - 1)] };
}

let model: ReturnType<ReturnType<typeof createOpenAI>["chat"]>;

beforeEach(async () => {
  modelRequests = [];
  statuses = [];
  undecided = false;
  events = [];
  holdModel = false;
  modelAborted = false;
  models = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      modelRequests.push(JSON.parse(text));
      if (holdModel) {
        response.on("close", () => (modelAborted = true));
        return;
      }
      const message = complete(JSON.parse(text));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: "x",
          object: "chat.completion",
          created: 1,
          model: "fake",
          choices: [{ index: 0, message, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  langwatch = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      if (request.url?.startsWith("/api/scenario-events")) events.push(JSON.parse(text));
      else events.push({ type: request.url ?? "" });
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  modelsUrl = await listen(models);
  model = createOpenAI({ baseURL: modelsUrl, apiKey: "none" }).chat("fake");
  vi.stubEnv("LANGWATCH_ENDPOINT", await listen(langwatch));
  vi.stubEnv("LANGWATCH_API_KEY", "test-key");
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("@langwatch/scenario/eve/options")];
  langwatchReporter();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const server of [models, langwatch]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

const approval = {
  interactionId: "i1",
  status: "open",
  request: { prompt: "Cancel A-1001?", options: [{ id: "approve" }, { id: "deny" }] },
  call: { callId: "c1", name: "cancel_order" },
} as unknown as Interaction;

/** An eve eval context with an agent that answers every message. */
function fakeEval({
  askOn,
  settled = { status: "completed", output: { id: "A-1001" } },
  asksForever = false,
}: { askOn?: number; settled?: object; asksForever?: boolean } = {}) {
  const sent: { via: "open" | "session" | "respond"; value: unknown; options?: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const scores: { score: number; label?: string; gate?: boolean }[] = [];
  const controller = new AbortController();
  const turn = (interactions: Interaction[] = [], answered = false) => {
    const id = String(sent.length).padStart(32, "a");
    const isOpen = interactions.length > 0;
    const cancel = { callId: "c1", name: "cancel_order", input: {} };
    const made = {
      // Like eve, which does not announce that a turn goes on after an answer.
      events: answered ? [] : [{ type: "turn.started", data: { trace: { traceId: id } } }],
      interactions,
      toolCalls: isOpen
        ? [{ ...cancel, status: "pending" }]
        : answered
          ? [{ ...cancel, ...settled }]
          : [
              {
                callId: `l${sent.length}`,
                name: "lookup",
                input: { q: 1 },
                output: { ok: true },
                status: "completed",
              },
            ],
      reply: isOpen ? undefined : `reply ${sent.length}`,
      session,
      expectOk: () => made,
    };
    return made;
  };
  const session = {
    async send(value: unknown) {
      sent.push({ via: "session", value });
      return turn(sent.length === askOn ? [approval] : []);
    },
    async respond(value: unknown, options?: unknown) {
      sent.push({ via: "respond", value, options });
      return turn(asksForever ? [approval] : [], true);
    },
  };
  const t = {
    abortSignal: controller.signal,
    async send(value: unknown) {
      sent.push({ via: "open", value });
      return turn(sent.length === askOn ? [approval] : []);
    },
    score({ score }: { score: number }) {
      const entry: (typeof scores)[number] = { score };
      scores.push(entry);
      const handle = {
        label: (label: string) => ((entry.label = label), handle),
        gate: () => ((entry.gate = true), handle),
      };
      return handle;
    },
  };
  return { t: t as unknown as EveEvalContext, sent, scores, controller };
}

const lastSnapshot = () =>
  events.filter(({ type }) => type === "SCENARIO_MESSAGE_SNAPSHOT").at(-1)?.messages;

const goal = "find order A-1001, then cancel it";

describe("given a goal that needs more than one message", () => {
  /** @scenario One eve session holds the whole conversation */
  it("continues the session of the first message and gates on each criterion", async () => {
    const { t, sent, scores } = fakeEval();
    const result = await simulateUser(t, { goal, model, criteria: ["was cancelled", "was polite"] });

    expect(sent).toEqual([
      { via: "open", value: LINES[0] },
      { via: "session", value: LINES[1] },
      { via: "session", value: LINES[2] },
    ]);
    expect(result.success).toBe(true);
    expect(result.turns).toHaveLength(3);
    expect(scores).toEqual([
      { score: 1, label: "was cancelled", gate: true },
      { score: 1, label: "was polite", gate: true },
    ]);
  });

  /** @scenario Replies open the agent's own trace */
  it("puts eve's trace id on each reply", async () => {
    await simulateUser(fakeEval().t, { goal, model });

    const replies = lastSnapshot()?.filter(({ role }) => role !== "user");
    expect(new Set(replies?.map(({ trace_id }) => trace_id))).toEqual(
      new Set(["1", "2", "3"].map((n) => n.padStart(32, "a"))),
    );
  });
});

describe("given the judge does not accept the conversation", () => {
  /** @scenario A criterion that did not pass fails the eval */
  it("gates each criterion with score 0", async () => {
    statuses = ["failed", "inconclusive"];
    const { t, scores } = fakeEval();
    const result = await simulateUser(t, { goal, model, criteria: ["was cancelled", "was polite"] });

    expect(result.success).toBe(false);
    expect(scores).toEqual([
      { score: 0, label: "was cancelled", gate: true },
      { score: 0, label: "was polite", gate: true },
    ]);
  });
});

describe("given the judge does not decide", () => {
  /** @scenario The conversation ends without a verdict */
  it("fails the eval after the last message", async () => {
    undecided = true;
    const { t, sent, scores } = fakeEval();
    const result = await simulateUser(t, { goal, model, maxTurns: 2 });

    expect(sent).toHaveLength(2);
    expect(result.success).toBe(false);
    expect(scores).toEqual([{ score: 0, label: "conversation finished", gate: true }]);
  });
});

describe("given a persona and a second model", () => {
  /** @scenario The judge has its own model */
  it("gives the persona to the user and the second model to the judge", async () => {
    const judgeModel = createOpenAI({ baseURL: modelsUrl, apiKey: "none" }).chat("judge");
    await simulateUser(fakeEval().t, { goal, model, judgeModel, persona: "in a hurry" });

    const judged = modelRequests.filter((request) => request.model === "judge");
    const said = modelRequests.filter((request) => request.model === "fake");
    expect(judged.length).toBeGreaterThan(0);
    expect(judged.every(({ tools }) => tools)).toBe(true);
    expect(said).toHaveLength(3);
    expect(said.every(({ tools }) => !tools)).toBe(true);
    expect(JSON.stringify(said[0]!.messages)).toContain("in a hurry");
  });
});

describe("given eve writes its report as JSON to stdout", () => {
  /** @scenario stdout stays free for eve's own report */
  it("prints nothing there", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const log = vi.spyOn(console, "log").mockReturnValue(undefined);
    try {
      await simulateUser(fakeEval().t, { goal, model });
      expect(stdout).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    } finally {
      stdout.mockRestore();
      log.mockRestore();
    }
  });
});

describe("given the agent asks for an approval", () => {
  /** @scenario The agent asks for an approval and there is no handler */
  it("fails with the question and the options", async () => {
    const { t, sent } = fakeEval({ askOn: 2 });

    await expect(simulateUser(t, { goal, model })).rejects.toThrow(
      'The agent waits for an answer for the tool "cancel_order": "Cancel A-1001?". ' +
        "Options: approve, deny. Pass onInteraction to simulateUser to answer it.",
    );
    expect(sent).toHaveLength(2);
  });

  /** @scenario The agent asks for an approval and the caller has a handler */
  it("answers and goes on", async () => {
    const { t, sent } = fakeEval({ askOn: 2 });
    const onInteraction = vi.fn(() => ({ optionId: "approve" }));
    const result = await simulateUser(t, { goal, model, onInteraction });

    expect(onInteraction).toHaveBeenCalledExactlyOnceWith(approval, expect.anything());
    expect(sent.map(({ via }) => via)).toEqual(["open", "session", "respond", "session"]);
    expect(sent[2]!.value).toEqual([{ interactionId: "i1", optionId: "approve" }]);
    expect(result.success).toBe(true);
    expect(lastSnapshot()?.map(({ role }) => role)).toEqual([
      ...["user", "assistant", "tool", "assistant"],
      ...["user", "assistant", "tool", "assistant"],
      ...["user", "assistant", "tool", "assistant"],
    ]);
  });

  /** @scenario What happens after an answer stays in the same trace */
  it("shows the approved call once, with the trace of its turn", async () => {
    const { t, sent } = fakeEval({ askOn: 2 });
    await simulateUser(t, { goal, model, onInteraction: () => ({ optionId: "approve" }) });

    const messages = lastSnapshot() ?? [];
    const second = messages.slice(5, 8);
    expect(second[0]?.toolCalls?.map(({ id }) => id)).toEqual(["c1"]);
    expect(second[1]?.toolCallId).toBe("c1");
    expect(messages.filter(({ toolCallId }) => toolCallId === "c1")).toHaveLength(1);
    expect(new Set(second.map(({ trace_id }) => trace_id))).toEqual(
      new Set(["2".padStart(32, "a")]),
    );
    expect(sent[2]!.options).toEqual({ headers: expect.anything() });
  });

  /** @scenario The judge sees that a call failed */
  it("sends the failure as the call's result", async () => {
    const { t } = fakeEval({ askOn: 2, settled: { status: "failed", output: "card expired" } });
    await simulateUser(t, { goal, model, onInteraction: () => ({ optionId: "approve" }) });

    const result = lastSnapshot()?.find(({ toolCallId }) => toolCallId === "c1");
    expect(result?.content).toContain("failed");
    expect(result?.content).toContain("card expired");
  });

  /** @scenario The agent never stops asking */
  it("gives up after 20 rounds of answers", async () => {
    const { t, sent } = fakeEval({ askOn: 1, asksForever: true });

    await expect(
      simulateUser(t, { goal, model, onInteraction: () => ({ optionId: "approve" }) }),
    ).rejects.toThrow("The agent still asks for answers after 20 rounds.");
    expect(sent.filter(({ via }) => via === "respond")).toHaveLength(20);
  });
});

describe("given eve's time limit fires", () => {
  /** @scenario eve's time limit stops the conversation */
  it("aborts the model request and sends nothing more", async () => {
    const { t, sent, controller } = fakeEval();
    holdModel = true;
    const run = simulateUser(t, { goal, model });
    run.catch(() => undefined);
    await vi.waitFor(() => expect(modelRequests).toHaveLength(1));
    controller.abort(new Error("Eval timed out"));

    await expect(run).rejects.toThrow("Eval timed out");
    await vi.waitFor(() => expect(modelAborted).toBe(true));
    expect(sent).toEqual([]);
    expect(modelRequests).toHaveLength(1);
  });
});

describe("given the reporter has redact on", () => {
  /** @scenario A redacted run */
  it("sends no conversation, unless the call turns redact off", async () => {
    langwatchReporter({ redact: true });
    await simulateUser(fakeEval().t, { goal, model });
    expect(events).toEqual([]);

    await simulateUser(fakeEval().t, { goal, model, redact: false });
    expect(events).not.toEqual([]);
  });
});