import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { run, type RunOptions } from "../run";
import { AgentRole, type AgentAdapter, type AgentInput, type ScenarioConfig } from "../../domain";
import type { ScenarioEvent } from "../../events/schema";

// Mock the EventBus - must use function keyword for constructor
vi.mock("../../events/event-bus", () => ({
  EventBus: vi.fn().mockImplementation(function (this: unknown, config: unknown) {
    return {
      config,
      listen: vi.fn(),
      subscribeTo: vi.fn().mockReturnValue({ unsubscribe: vi.fn() }),
      drain: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

// Mock the tracing setup
vi.mock("../../tracing/setup", () => ({
  ensureTracingInitialized: vi.fn(),
}));

// Mock the project config loader
vi.mock("../../config/get-project-config", () => ({
  getProjectConfig: vi.fn().mockResolvedValue(null),
}));

// Mock the judge span collector
vi.mock("../../agents/judge/judge-span-collector", () => ({
  judgeSpanCollector: {
    clearSpansForThread: vi.fn(),
  },
}));

// Mock getLangWatchTracer
vi.mock("langwatch", () => ({
  getLangWatchTracer: vi.fn().mockReturnValue({
    startSpan: vi.fn().mockReturnValue({
      end: vi.fn(),
      spanContext: vi.fn().mockReturnValue({ traceId: "test-trace-id" }),
    }),
    withActiveSpan: vi.fn().mockImplementation(async (_name, _opts, _ctx, fn) => {
      const mockSpan = {
        setType: vi.fn(),
        setInput: vi.fn(),
        setOutput: vi.fn(),
        setMetrics: vi.fn(),
        spanContext: vi.fn().mockReturnValue({ traceId: "test-trace-id" }),
      };
      return fn(mockSpan);
    }),
  }),
}));

class TestAgent implements AgentAdapter {
  name = "TestAgent";
  role = AgentRole.AGENT;

  async call(_input: AgentInput): Promise<string> {
    return "Test response";
  }
}

class TestJudgeAgent implements AgentAdapter {
  name = "TestJudge";
  role = AgentRole.JUDGE;

  async call(_input: AgentInput) {
    return {
      success: true,
      reasoning: "Test passed",
      metCriteria: ["criterion1"],
      unmetCriteria: [],
    };
  }
}

function createScenarioConfig(name = "Test Scenario"): ScenarioConfig {
  return {
    name,
    description: `Scenario ${name}`,
    agents: [new TestAgent(), new TestJudgeAgent()],
    script: [
      async (_state: unknown, executor: { succeed: (msg: string) => Promise<unknown> }) => {
        await executor.succeed(`Success from ${name}`);
      },
    ],
  };
}

async function mockEventBusWithEventCapture() {
  const { EventBus } = await import("../../events/event-bus");
  const capturedEvents: ScenarioEvent[] = [];

  vi.mocked(EventBus).mockImplementation(function (this: unknown, config: unknown) {
    return {
      config,
      listen: vi.fn(),
      subscribeTo: vi.fn().mockImplementation((events$) => {
        const subscription = events$.subscribe((event: ScenarioEvent) => {
          capturedEvents.push(event);
        });
        return subscription;
      }),
      drain: vi.fn().mockResolvedValue(undefined),
    };
  });

  return { EventBus, capturedEvents };
}

describe("run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("runId", () => {
    it("includes runId in the result", async () => {
      const result = await run(createScenarioConfig());

      expect(result.runId).toBeDefined();
      expect(result.runId).toMatch(/^scenariorun_/);
    });

    it("generates unique runIds for each run", async () => {
      const config = createScenarioConfig();

      const result1 = await run(config);
      const result2 = await run(config);

      expect(result1.runId).not.toBe(result2.runId);
    });

    it("uses pre-assigned runId when provided in options", async () => {
      const result = await run(createScenarioConfig(), { runId: "scenariorun_custom123" });

      expect(result.runId).toBe("scenariorun_custom123");
    });

    it("emits pre-assigned runId in events", async () => {
      const { capturedEvents } = await mockEventBusWithEventCapture();

      await run(createScenarioConfig(), { runId: "scenariorun_preassigned" });

      const runStartedEvent = capturedEvents.find((e) => e.type === "SCENARIO_RUN_STARTED");
      expect(runStartedEvent?.scenarioRunId).toBe("scenariorun_preassigned");
    });

    it("generates a new runId when empty string is provided", async () => {
      const result = await run(createScenarioConfig(), { runId: "" });

      expect(result.runId).toMatch(/^scenariorun_/);
      expect(result.runId).not.toBe("");
    });
  });

  describe("batchRunId", () => {
    it("uses provided batchRunId from options", async () => {
      const { capturedEvents } = await mockEventBusWithEventCapture();

      await run(createScenarioConfig(), { batchRunId: "custom_batch_123" });

      const runStartedEvent = capturedEvents.find((e) => e.type === "SCENARIO_RUN_STARTED");
      expect(runStartedEvent?.batchRunId).toBe("custom_batch_123");
    });

    it("auto-generates batchRunId when not provided", async () => {
      const { capturedEvents } = await mockEventBusWithEventCapture();

      await run(createScenarioConfig());

      const runStartedEvent = capturedEvents.find((e) => e.type === "SCENARIO_RUN_STARTED");
      expect(runStartedEvent?.batchRunId).toBeDefined();
      expect(runStartedEvent?.batchRunId).toMatch(/^scenariobatch_/);
    });
  });

  describe("scenarioSetId", () => {
    it("defaults to 'default' when setId is not provided", async () => {
      const { capturedEvents } = await mockEventBusWithEventCapture();

      await run(createScenarioConfig());

      const runStartedEvent = capturedEvents.find((e) => e.type === "SCENARIO_RUN_STARTED");
      expect(runStartedEvent?.scenarioSetId).toBe("default");
    });

    it("defaults to 'default' when setId is empty string", async () => {
      const { capturedEvents } = await mockEventBusWithEventCapture();
      const config = createScenarioConfig();
      config.setId = "";

      await run(config);

      const runStartedEvent = capturedEvents.find((e) => e.type === "SCENARIO_RUN_STARTED");
      expect(runStartedEvent?.scenarioSetId).toBe("default");
    });

    it("uses provided setId on all events", async () => {
      const { capturedEvents } = await mockEventBusWithEventCapture();
      const config = createScenarioConfig();
      config.setId = "my-set";

      await run(config);

      for (const event of capturedEvents) {
        expect(event.scenarioSetId).toBe("my-set");
      }
    });
  });

  describe("langwatch config", () => {
    it("uses provided langwatch config for EventBus", async () => {
      const { EventBus } = await import("../../events/event-bus");

      const options: RunOptions = {
        langwatch: {
          endpoint: "https://custom.endpoint.com",
          apiKey: "custom-api-key",
        },
      };

      await run(createScenarioConfig(), options);

      expect(EventBus).toHaveBeenCalledWith({
        endpoint: "https://custom.endpoint.com",
        apiKey: "custom-api-key",
        projectId: undefined,
      });
    });

    it("uses cfg.langwatch when provided in ScenarioConfig (no options)", async () => {
      const { EventBus } = await import("../../events/event-bus");

      const cfg: ScenarioConfig = {
        ...createScenarioConfig(),
        langwatch: {
          endpoint: "https://cfg.endpoint.com",
          apiKey: "cfg-api-key",
        },
      };

      await run(cfg);

      expect(EventBus).toHaveBeenCalledWith({
        endpoint: "https://cfg.endpoint.com",
        apiKey: "cfg-api-key",
        projectId: undefined,
      });
    });

    it("options.langwatch takes priority over cfg.langwatch", async () => {
      const { EventBus } = await import("../../events/event-bus");

      const cfg: ScenarioConfig = {
        ...createScenarioConfig(),
        langwatch: {
          endpoint: "https://cfg.endpoint.com",
          apiKey: "cfg-api-key",
        },
      };
      const options: RunOptions = {
        langwatch: {
          endpoint: "https://options.endpoint.com",
          apiKey: "options-api-key",
        },
      };

      await run(cfg, options);

      expect(EventBus).toHaveBeenCalledWith({
        endpoint: "https://options.endpoint.com",
        apiKey: "options-api-key",
        projectId: undefined,
      });
    });

    it("passes projectId from cfg.langwatch to EventBus", async () => {
      const { EventBus } = await import("../../events/event-bus");

      const cfg: ScenarioConfig = {
        ...createScenarioConfig(),
        langwatch: {
          endpoint: "https://cfg.endpoint.com",
          apiKey: "cfg-api-key",
          projectId: "cfg-project-id",
        },
      };

      await run(cfg);

      expect(EventBus).toHaveBeenCalledWith({
        endpoint: "https://cfg.endpoint.com",
        apiKey: "cfg-api-key",
        projectId: "cfg-project-id",
      });
    });

    it("options.langwatch.projectId takes priority over cfg.langwatch.projectId", async () => {
      const { EventBus } = await import("../../events/event-bus");

      const cfg: ScenarioConfig = {
        ...createScenarioConfig(),
        langwatch: {
          endpoint: "https://cfg.endpoint.com",
          apiKey: "cfg-api-key",
          projectId: "cfg-project-id",
        },
      };
      const options: RunOptions = {
        langwatch: {
          endpoint: "https://options.endpoint.com",
          apiKey: "options-api-key",
          projectId: "options-project-id",
        },
      };

      await run(cfg, options);

      expect(EventBus).toHaveBeenCalledWith({
        endpoint: "https://options.endpoint.com",
        apiKey: "options-api-key",
        projectId: "options-project-id",
      });
    });
  });

  describe("tracing initialization", () => {
    it("calls ensureTracingInitialized once per run", async () => {
      const { ensureTracingInitialized } = await import("../../tracing/setup");

      await run(createScenarioConfig());

      expect(ensureTracingInitialized).toHaveBeenCalledTimes(1);
    });

    it("passes project config observability options to ensureTracingInitialized", async () => {
      const { ensureTracingInitialized } = await import("../../tracing/setup");
      const { getProjectConfig } = await import("../../config/get-project-config");
      const observabilityOptions = { serviceName: "test-service" };
      vi.mocked(getProjectConfig).mockResolvedValueOnce({
        headless: false,
        observability: observabilityOptions,
      });

      await run(createScenarioConfig());

      expect(ensureTracingInitialized).toHaveBeenCalledWith(observabilityOptions);
    });

    it("calls clearSpansForThread after scenario completes", async () => {
      const { judgeSpanCollector } = await import("../../agents/judge/judge-span-collector");

      await run(createScenarioConfig());

      expect(judgeSpanCollector.clearSpansForThread).toHaveBeenCalledTimes(1);
      expect(judgeSpanCollector.clearSpansForThread).toHaveBeenCalledWith(expect.any(String));
    });
  });

  describe("concurrency safety", () => {
    it("creates separate EventBus instances for concurrent runs", async () => {
      const { EventBus } = await import("../../events/event-bus");
      const eventBusConfigs: Array<{ endpoint: string; apiKey: string | undefined; projectId?: string }> = [];

      vi.mocked(EventBus).mockImplementation(function (this: unknown, config: { endpoint: string; apiKey: string | undefined; projectId?: string }) {
        eventBusConfigs.push(config);
        return {
          config,
          listen: vi.fn(),
          subscribeTo: vi.fn().mockReturnValue({ unsubscribe: vi.fn() }),
          drain: vi.fn().mockResolvedValue(undefined),
        };
      });

      await Promise.all([
        run(createScenarioConfig(), {
          langwatch: { endpoint: "https://api.example.com", apiKey: "project-a-key" },
        }),
        run(createScenarioConfig(), {
          langwatch: { endpoint: "https://api.example.com", apiKey: "project-b-key" },
        }),
        run(createScenarioConfig(), {
          langwatch: { endpoint: "https://api.example.com", apiKey: "project-c-key" },
        }),
      ]);

      expect(EventBus).toHaveBeenCalledTimes(3);

      const apiKeys = eventBusConfigs.map((c) => c.apiKey);
      expect(apiKeys).toContain("project-a-key");
      expect(apiKeys).toContain("project-b-key");
      expect(apiKeys).toContain("project-c-key");

      expect(apiKeys.filter((k) => k === "project-a-key")).toHaveLength(1);
      expect(apiKeys.filter((k) => k === "project-b-key")).toHaveLength(1);
      expect(apiKeys.filter((k) => k === "project-c-key")).toHaveLength(1);
    });

    it("isolates events between concurrent runs", async () => {
      const { EventBus } = await import("../../events/event-bus");
      const eventsByApiKey = new Map<string, ScenarioEvent[]>();

      vi.mocked(EventBus).mockImplementation(function (this: unknown, config: { endpoint: string; apiKey: string | undefined; projectId?: string }) {
        const events: ScenarioEvent[] = [];
        eventsByApiKey.set(config.apiKey ?? "", events);

        return {
          config,
          listen: vi.fn(),
          subscribeTo: vi.fn().mockImplementation((events$) => {
            const subscription = events$.subscribe((event: ScenarioEvent) => {
              events.push(event);
            });
            return subscription;
          }),
          drain: vi.fn().mockResolvedValue(undefined),
        };
      });

      await Promise.all([
        run(createScenarioConfig("Scenario-A"), {
          langwatch: { endpoint: "https://api.example.com", apiKey: "key-a" },
        }),
        run(createScenarioConfig("Scenario-B"), {
          langwatch: { endpoint: "https://api.example.com", apiKey: "key-b" },
        }),
      ]);

      const eventsA = eventsByApiKey.get("key-a") ?? [];
      const eventsB = eventsByApiKey.get("key-b") ?? [];

      expect(eventsA.length).toBeGreaterThanOrEqual(2);
      expect(eventsB.length).toBeGreaterThanOrEqual(2);

      const runStartedA = eventsA.find((e) => e.type === "SCENARIO_RUN_STARTED");
      const runStartedB = eventsB.find((e) => e.type === "SCENARIO_RUN_STARTED");

      expect(runStartedA?.metadata?.name).toBe("Scenario-A");
      expect(runStartedB?.metadata?.name).toBe("Scenario-B");
    });
  });

  describe("metadata", () => {
    it("includes user metadata in RUN_STARTED event", async () => {
      const { capturedEvents } = await mockEventBusWithEventCapture();

      const config = createScenarioConfig();
      config.metadata = { promptId: "abc-123", environment: "staging" };

      await run(config);

      const runStartedEvent = capturedEvents.find((e) => e.type === "SCENARIO_RUN_STARTED");
      expect(runStartedEvent?.metadata?.promptId).toBe("abc-123");
      expect(runStartedEvent?.metadata?.environment).toBe("staging");
    });

    it("preserves name and description over user metadata", async () => {
      const { capturedEvents } = await mockEventBusWithEventCapture();

      const config = createScenarioConfig("My Scenario");
      config.metadata = { name: "overridden", description: "overridden" };

      await run(config);

      const runStartedEvent = capturedEvents.find((e) => e.type === "SCENARIO_RUN_STARTED");
      expect(runStartedEvent?.metadata?.name).toBe("My Scenario");
      expect(runStartedEvent?.metadata?.description).toBe("Scenario My Scenario");
    });
  });

  describe("failure output", () => {
    class FailingJudgeAgent implements AgentAdapter {
      name = "FailingJudge";
      role = AgentRole.JUDGE;

      async call(_input: AgentInput) {
        return {
          success: false,
          reasoning: "The agent never stated the price",
          metCriteria: ["Agent greets the user"],
          unmetCriteria: ["Agent states the price", "Agent states the trial"],
        };
      }
    }

    function failingConfig(verbose?: boolean): ScenarioConfig {
      return {
        name: "pricing",
        description: "User asks about pricing",
        agents: [new TestAgent(), new FailingJudgeAgent()],
        verbose,
        script: [
          async (_state: unknown, executor: { judge: () => Promise<unknown> }) => {
            await executor.judge();
          },
        ],
      };
    }

    function printed(log: { mock: { calls: unknown[][] } }): string {
      return log.mock.calls.map((args) => args.join(" ")).join("\n");
    }

    it("prints the reasoning and unmet criteria without verbose", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      const result = await run(failingConfig());

      expect(result.success).toBe(false);
      const output = printed(log);
      expect(output).toContain("Scenario failed: pricing");
      expect(output).toContain("Reasoning: The agent never stated the price");
      expect(output).toContain(
        "Unmet criteria:\n- Agent states the price\n- Agent states the trial",
      );
      expect(output).not.toContain("Agent greets the user");
      expect(output).not.toContain("Assistant:");
    });

    it("adds met criteria and the conversation with verbose", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      await run(failingConfig(true));

      const output = printed(log);
      expect(output).toContain("Met criteria: Agent greets the user");
      expect(output).toContain("Reasoning: The agent never stated the price");
    });

    it("prints nothing for a passing scenario", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      await run(createScenarioConfig());

      expect(printed(log)).not.toContain("Scenario failed");
    });
  });

  describe("event delivery reliability", () => {
    it("posts RUN_FINISHED with status ERROR when the run fails", async () => {
      const { capturedEvents } = await mockEventBusWithEventCapture();

      const config = createScenarioConfig();
      config.script = [
        async () => {
          throw new Error("intentional run failure");
        },
      ];

      await expect(run(config)).rejects.toThrow("intentional run failure");

      const finished = capturedEvents.filter(
        (e) => e.type === "SCENARIO_RUN_FINISHED"
      );
      expect(finished).toHaveLength(1);
      expect(finished[0]).toMatchObject({ status: "ERROR" });
    });

    it("propagates the run's own error when the tracer's spans lack setStatus", async () => {
      // Regression: the run-root teardown in execute()'s finally stamps an
      // ERROR status on the run root when the run failed. The tracer double
      // mocked at the top of this file returns run-root spans that implement
      // only `end` + `spanContext` — no `setStatus` (real OTel spans have it;
      // minimal doubles and other tracer impls may not). Calling setStatus
      // unconditionally threw `setStatus is not a function` FROM the finally,
      // replacing the genuine failure. The teardown must feature-detect
      // setStatus and contain any throw, so the run still rejects with ITS
      // error, unchanged.
      await mockEventBusWithEventCapture();

      const config = createScenarioConfig();
      config.script = [
        async () => {
          throw new Error("intentional run failure");
        },
      ];

      await expect(run(config)).rejects.toThrow("intentional run failure");
    });

    it("drain resolves promptly when the endpoint drops every event, and the run still succeeds", async () => {
      // Use the REAL EventBus so the run exercises retry, drop and drain.
      const { EventBus } = await import("../../events/event-bus");
      const actual = await vi.importActual<typeof import("../../events/event-bus")>(
        "../../events/event-bus"
      );
      vi.mocked(EventBus).mockImplementation(function (
        this: unknown,
        config: ConstructorParameters<typeof actual.EventBus>[0]
      ) {
        return new actual.EventBus(config);
      });

      const fetchMock = vi.fn().mockRejectedValue(new Error("endpoint is down"));
      vi.stubGlobal("fetch", fetchMock);

      // The deadline must stay under vitest's own per-test timeout, or the
      // test reports a generic timeout instead of naming the hung drain. It
      // is cleared either way, so a pending timer never outlives the test.
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          run(createScenarioConfig(), {
            langwatch: {
              endpoint: "https://unreachable.example.test",
              apiKey: "test-key",
            },
          }),
          new Promise<never>((_, reject) => {
            deadline = setTimeout(
              () => reject(new Error("run() hung on event drain")),
              3_000
            );
          }),
        ]);

        expect(result.success).toBe(true);
        expect(fetchMock).toHaveBeenCalled();
      } finally {
        if (deadline) clearTimeout(deadline);
        vi.unstubAllGlobals();
        // The real EventBus was installed for this test only; leaving it in
        // place would break every later test that reads captured events.
        vi.mocked(EventBus).mockReset();
      }
    });
  });
});
