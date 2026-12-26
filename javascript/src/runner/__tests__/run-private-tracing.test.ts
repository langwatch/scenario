/**
 * Covers specs/run-inside-a-host-framework.feature: a run with `tracing: "private"` keeps out of
 * the process-wide OpenTelemetry setup, and can be stopped and bounded in time by its host.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { createOpenAI } from "@ai-sdk/openai";
import { context, propagation, trace, type Span } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { judgeSpanCollector } from "../../agents/judge/judge-span-collector";
import { userSimulatorAgent } from "../../agents/user-simulator-agent";
import { AgentRole, type AgentAdapter, type ScenarioConfig } from "../../domain";
import { EventBus } from "../../events/event-bus";
import * as setup from "../../tracing/setup";
import { run } from "../run";

vi.mock("../../config/get-project-config", () => ({
  getProjectConfig: vi.fn().mockResolvedValue(null),
}));

const TRACE_ID = /^(?!0{32})[0-9a-f]{32}$/;

const agent = (call: AgentAdapter["call"] = async () => "ok"): AgentAdapter => ({
  role: AgentRole.AGENT,
  call,
});

const user = (): AgentAdapter => ({
  role: AgentRole.USER,
  call: async () => ({ role: "user", content: "hi" }),
});

const scenario = (
  agents: AgentAdapter[],
  turns = 1
): ScenarioConfig => ({
  name: "private tracing",
  description: "a run inside a host framework",
  agents,
  script: [
    async (_state, executor) => {
      for (let turn = 0; turn < turns; turn++) {
        await executor.user();
        await executor.agent();
      }
      await executor.succeed();
    },
  ],
});

const traceIds = (messages: unknown[]) =>
  messages.map((message) => (message as { traceId?: string }).traceId);

function disableGlobals() {
  trace.disable();
  context.disable();
  propagation.disable();
}

describe("given a run with private tracing", () => {
  beforeEach(() => {
    vi.stubEnv("LANGWATCH_API_KEY", "");
    disableGlobals();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    disableGlobals();
  });

  /** @scenario "A private run does not register a global provider" */
  it("leaves the globals free for another library", async () => {
    await run(scenario([agent(), user()]), { tracing: "private" });

    expect(trace.getTracer("probe").startSpan("probe").isRecording()).toBe(false);
    expect(trace.setGlobalTracerProvider(new TracerProvider())).toBe(true);
    expect(
      context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
    ).toBe(true);
    expect(
      propagation.setGlobalPropagator({ inject() {}, extract: (c) => c, fields: () => [] })
    ).toBe(true);
  });

  describe("when another library registered a provider", () => {
    let exporter: InMemorySpanExporter;
    let provider: TracerProvider & { addSpanProcessor?: () => void };
    beforeEach(() => {
      exporter = new InMemorySpanExporter();
      provider = new TracerProvider({
        spanProcessors: [new SimpleSpanProcessor({ exporter })],
      });
      trace.setGlobalTracerProvider(provider);
      context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    });

    /** @scenario "A private run does not touch the provider that is already there" */
    it("sends it nothing and adds nothing to it", async () => {
      const addSpanProcessor = vi.fn();
      provider.addSpanProcessor = addSpanProcessor;

      await run(scenario([agent(), user()]), { tracing: "private" });

      expect(exporter.getFinishedSpans()).toEqual([]);
      expect(addSpanProcessor).not.toHaveBeenCalled();
    });

    /** @scenario "A private run joins the trace that is active" */
    it("continues the active trace", async () => {
      const { hostTraceId, messages } = await trace
        .getTracer("host")
        .startActiveSpan("host", async (span: Span) => {
          const result = await run(scenario([agent(), user()]), { tracing: "private" });
          span.end();
          return { hostTraceId: span.spanContext().traceId, messages: result.messages };
        });

      expect(new Set(traceIds(messages))).toEqual(new Set([hostTraceId]));
    });
  });

  /** @scenario "Messages of a private run carry real trace ids" */
  it("stamps every message with the run's one trace id", async () => {
    const { messages } = await run(scenario([agent(), user()], 2), { tracing: "private" });

    expect(messages).toHaveLength(4);
    const [first, ...rest] = traceIds(messages);
    expect(first).toMatch(TRACE_ID);
    expect(new Set([first, ...rest]).size).toBe(1);
  });

  /** @scenario "The agent under test receives the trace context of a private run" */
  it("hands the agent a traceparent of the run's trace", async () => {
    const headers: (Record<string, string> | undefined)[] = [];
    const { messages } = await run(
      scenario([
        agent(async (input) => {
          headers.push(input.propagationHeaders);
          return "ok";
        }),
        user(),
      ]),
      { tracing: "private" }
    );

    expect(headers[0]?.traceparent).toMatch(
      new RegExp(`^00-${traceIds(messages)[0]}-[0-9a-f]{16}-01$`)
    );
  });

  /** @scenario "A reply that names its own trace keeps it" */
  it("keeps the trace id an agent puts on its reply", async () => {
    const own = "0af7651916cd43dd8448eb211c80319c";
    const { messages } = await run(
      scenario([
        agent(async () => ({ role: "assistant", content: "ok", traceId: own })),
        user(),
      ]),
      { tracing: "private" }
    );

    expect(traceIds(messages)[0]).toMatch(TRACE_ID);
    expect(traceIds(messages)[0]).not.toBe(own);
    expect(traceIds(messages)[1]).toBe(own);
  });

  /** @scenario "Model calls of a private run are part of its trace" */
  it("records the simulator's model call in the run's trace", async () => {
    const onEnd = vi.spyOn(judgeSpanCollector, "onEnd");
    const model = createOpenAI({
      apiKey: "test",
      fetch: async () =>
        Response.json({
          id: "1",
          object: "chat.completion",
          created: 0,
          model: "m",
          choices: [
            { index: 0, finish_reason: "stop", message: { role: "assistant", content: "hi" } },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
    }).chat("m");

    const { messages } = await run(
      scenario([agent(), userSimulatorAgent({ model })]),
      { tracing: "private" }
    );

    const modelSpans = onEnd.mock.calls
      .map(([span]) => span)
      .filter((span) => span.name.startsWith("ai.generateText"));
    expect(modelSpans.length).toBeGreaterThan(0);
    for (const span of modelSpans)
      expect(span.spanContext().traceId).toBe(traceIds(messages)[0]);
  });
});

describe("given a private run with a LangWatch API key", () => {
  let server: Server;
  let endpoint: string;
  let traces: { token: string | undefined; body: string }[];
  beforeEach(async () => {
    disableGlobals();
    traces = [];
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        if (request.url === "/api/otel/v1/traces")
          traces.push({
            token: request.headers.authorization,
            body: gunzipSync(Buffer.concat(chunks)).toString("hex"),
          });
        response.writeHead(200, { "content-type": "application/json" });
        response.end("{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const privateRun = (apiKey: string) =>
    run(scenario([agent(), user()]), { tracing: "private", langwatch: { endpoint, apiKey } });

  /** @scenario "A private run sends its spans to LangWatch" */
  it("has sent them when it returns", async () => {
    const { messages } = await privateRun("key-1");

    expect(traces.map(({ token }) => token)).toEqual(["Bearer key-1"]);
    expect(traces[0]!.body).toContain(traceIds(messages)[0]);
  });

  /** @scenario "Private runs at the same time stay apart" */
  it("sends each run's spans with its own key only", async () => {
    const results = await Promise.all([privateRun("key-1"), privateRun("key-2")]);
    const [first, second] = results.map(({ messages }) => traceIds(messages)[0]!);

    expect(first).not.toBe(second);
    for (const [key, own, other] of [
      ["key-1", first, second],
      ["key-2", second, first],
    ]) {
      const sent = traces.filter(({ token }) => token === `Bearer ${key}`);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toContain(own);
      expect(sent[0]!.body).not.toContain(other);
    }
  });
});

describe("given a run without the tracing option", () => {
  /** @scenario "The default does not change" */
  it("initializes tracing as before", async () => {
    const initialize = vi
      .spyOn(setup, "ensureTracingInitialized")
      .mockImplementation(() => undefined);

    await run(scenario([agent(), user()]));

    expect(initialize).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

describe("given a host that limits the run", () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = undefined;
  });

  /** @scenario "An aborted run stops calling models" */
  it("aborts the pending model request and calls no other agent", async () => {
    const controller = new AbortController();
    const requestAborted = vi.fn();
    const model = createOpenAI({
      apiKey: "test",
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            requestAborted();
            reject(init.signal?.reason as Error);
          });
          controller.abort(new Error("eval timed out"));
        }),
    }).chat("m");
    const called = vi.fn().mockResolvedValue("ok");

    await expect(
      run(scenario([agent(called), userSimulatorAgent({ model })]), {
        tracing: "private",
        abortSignal: controller.signal,
      })
    ).rejects.toMatchObject({ cause: { message: "eval timed out" } });

    expect(requestAborted).toHaveBeenCalledTimes(1);
    expect(called).not.toHaveBeenCalled();
  });

  /** @scenario "A run aborted during its last call does not succeed" */
  it("rejects when the last agent answers after the abort", async () => {
    const controller = new AbortController();
    const late = agent(async () => {
      controller.abort(new Error("eval timed out"));
      return "ok";
    });

    await expect(
      run(scenario([late, user()]), { tracing: "private", abortSignal: controller.signal })
    ).rejects.toMatchObject({ cause: { message: "eval timed out" } });
  });

  /** @scenario "A run aborted by a script step does not succeed" */
  it("rejects when a step of the script succeeds after the abort", async () => {
    const controller = new AbortController();
    const config: ScenarioConfig = {
      ...scenario([agent(), user()]),
      script: [
        async (_state, executor) => {
          controller.abort(new Error("eval timed out"));
          await executor.succeed();
        },
      ],
    };

    await expect(
      run(config, { tracing: "private", abortSignal: controller.signal })
    ).rejects.toThrow("eval timed out");
  });

  /** @scenario "A report timeout that is not a wait is refused" */
  it.each([-1, Number.NaN])("refuses %s before it calls anything", async (reportTimeoutMs) => {
    const called = vi.fn().mockResolvedValue("ok");

    await expect(
      run(scenario([agent(called), user()]), { tracing: "private", reportTimeoutMs })
    ).rejects.toThrow("reportTimeoutMs must be 0 or more");
    expect(called).not.toHaveBeenCalled();
  });

  /** @scenario "The wait for LangWatch has a limit that timers can hold" */
  it.each([
    { reportTimeoutMs: Infinity, aborted: false, waits: 2_147_483_647 },
    { reportTimeoutMs: Infinity, aborted: true, waits: 5_000 },
    { reportTimeoutMs: 100, aborted: true, waits: 100 },
  ])("waits $waits ms at most", async ({ reportTimeoutMs, aborted, waits }) => {
    const drain = vi.spyOn(EventBus.prototype, "drain");
    const controller = new AbortController();
    const answers = agent(async () => {
      if (aborted) controller.abort(new Error("eval timed out"));
      return "ok";
    });
    await run(scenario([answers, user()]), {
      tracing: "private",
      reportTimeoutMs,
      abortSignal: controller.signal,
      langwatch: { endpoint: "http://127.0.0.1:1", apiKey: "" },
    }).catch(() => undefined);

    expect(drain).toHaveBeenCalledExactlyOnceWith(waits);
    drain.mockRestore();
  });

  /** @scenario "A signal that already fired starts nothing" */
  it("rejects before it calls anything", async () => {
    const called = vi.fn().mockResolvedValue("ok");

    await expect(
      run(scenario([agent(called)], 0), {
        tracing: "private",
        abortSignal: AbortSignal.abort(new Error("too late")),
      })
    ).rejects.toThrow("too late");
    expect(called).not.toHaveBeenCalled();
  });

  /** @scenario "Waiting for LangWatch at the end of a run is bounded" */
  it("returns its result although LangWatch never answers", async () => {
    server = createServer(() => undefined);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    const startedAt = Date.now();
    const result = await run(scenario([agent(), user()]), {
      tracing: "private",
      reportTimeoutMs: 200,
      langwatch: { endpoint: `http://127.0.0.1:${port}`, apiKey: "test" },
    });

    expect(result.success).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });
});
