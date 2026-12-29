/**
 * When LangWatch refuses the events of a scenario run, the run says so once,
 * at its end, instead of logging one error per event and ending as if the run
 * had been stored. The run's own result is not touched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EventBus } from "../event-bus";
import {
  ScenarioEventType,
  ScenarioRunStatus,
  Verdict,
  type ScenarioEvent,
} from "../schema";

vi.mock("../event-alert-message-logger", () => ({
  EventAlertMessageLogger: vi.fn().mockImplementation(function (this: unknown) {
    return { handleGreeting: vi.fn(), handleWatchMessage: vi.fn() };
  }),
}));

const SERVER_REASON =
  "This is a personal project's own key, so it can only send traces, logs, metrics and tracked events. For anything else, create a personal key in Settings > API Keys and use that.";
const REFUSAL_BODY = JSON.stringify({
  type: "permission_denied",
  code: "legacy_project_key_ingestion_only",
  message: SERVER_REASON,
});

function runEvents(runId = "run-1"): ScenarioEvent[] {
  const common = {
    batchRunId: "batch-1",
    scenarioId: "scenario-1",
    scenarioRunId: runId,
    scenarioSetId: "default",
    timestamp: Date.now(),
  };
  return [
    {
      ...common,
      type: ScenarioEventType.RUN_STARTED,
      metadata: { name: "greeting", description: "d" },
    },
    {
      ...common,
      type: ScenarioEventType.MESSAGE_SNAPSHOT,
      messages: [{ id: "1", role: "user", content: "hi" }],
    },
    {
      ...common,
      type: ScenarioEventType.RUN_FINISHED,
      status: ScenarioRunStatus.SUCCESS,
      results: { verdict: Verdict.SUCCESS, metCriteria: [], unmetCriteria: [] },
    },
  ] as ScenarioEvent[];
}

/** Everything the library wrote at warn or error, one string per call. */
function shownLines(): string[] {
  return [
    ...vi.mocked(console.warn).mock.calls,
    ...vi.mocked(console.error).mock.calls,
  ].map((call) => call.map(String).join(" "));
}

async function run(
  answer: (body: string) => Response,
  events: ScenarioEvent[] = runEvents(),
): Promise<void> {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => answer(init.body)),
  );
  const bus = new EventBus({
    endpoint: "https://langwatch.example.test",
    apiKey: "sk-lw-dummy",
  });
  bus.listen();
  for (const event of events) bus.publish(event);
  await bus.drain(5_000);
}

describe("EventBus delivery summary", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** @scenario "A run whose every event is refused says so once at its end" */
  it("says once that the run is not in LangWatch when every event is refused", async () => {
    await run(() => new Response(REFUSAL_BODY, { status: 403 }));

    expect(shownLines()).toEqual([
      `[scenario.events.EventBus] LangWatch did not store any of the 3 events of this scenario run, so the run is not in LangWatch. Reason: ${SERVER_REASON}`,
    ]);
  });

  /** @scenario "A run with some events refused says how many at its end" */
  it("says how many were not stored when some events are refused", async () => {
    await run((body) =>
      body.includes("SCENARIO_RUN_STARTED")
        ? new Response("{}", { status: 200 })
        : new Response(REFUSAL_BODY, { status: 403 }),
    );

    expect(shownLines()).toEqual([
      `[scenario.events.EventBus] LangWatch did not store 2 of the 3 events of this scenario run. Reason: ${SERVER_REASON}`,
    ]);
  });

  it("names the status when the refusal gives no reason", async () => {
    await run(() => new Response("Forbidden", { status: 403 }));

    expect(shownLines()).toEqual([
      "[scenario.events.EventBus] LangWatch did not store any of the 3 events of this scenario run, so the run is not in LangWatch. Reason: HTTP 403",
    ]);
  });

  /** @scenario "A run whose every event is stored prints nothing extra" */
  it("prints nothing extra when every event is stored", async () => {
    await run(() => new Response("{}", { status: 200 }));

    expect(shownLines()).toEqual([]);
  });

  it("names the one event of a one-event run", async () => {
    await run(() => new Response(REFUSAL_BODY, { status: 403 }), runEvents().slice(0, 1));

    expect(shownLines()).toEqual([
      `[scenario.events.EventBus] LangWatch did not store the one event of this scenario run, so the run is not in LangWatch. Reason: ${SERVER_REASON}`,
    ]);
  });

  /** @scenario "A drain that gives up says only what it knows, and a later refusal shows on its own" */
  it("says what it knows when drain gives up waiting, and shows a later refusal on its own", async () => {
    let refuseLate: (() => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: { body: string }) =>
          new Promise<Response>((resolve) => {
            const refusal = () => resolve(new Response(REFUSAL_BODY, { status: 403 }));
            if (init.body.includes("SCENARIO_RUN_STARTED")) refusal();
            else refuseLate = refusal;
          }),
      ),
    );
    const bus = new EventBus({ endpoint: "https://langwatch.example.test", apiKey: "sk-lw-dummy" });
    bus.listen();
    const [started, snapshot] = runEvents();
    bus.publish(started!);
    bus.publish(snapshot!);
    await bus.drain(50);
    await vi.waitFor(() => expect(refuseLate).toBeDefined());
    const said = () => shownLines().filter((line) => line.includes("LangWatch did not store"));
    const atDrain = said();

    refuseLate!();
    await vi.waitFor(() => expect(said()).toHaveLength(2));
    expect(atDrain).toEqual([
      `[scenario.events.EventBus] LangWatch did not store 1 of the 1 events of this scenario run sent so far. Reason: ${SERVER_REASON}`,
    ]);
    expect(said()[1]).toBe(
      `[scenario.events.EventBus] LangWatch did not store a SCENARIO_MESSAGE_SNAPSHOT event of a scenario run that already ended. Reason: ${SERVER_REASON}`,
    );
  });

  /** @scenario "A permanently failing endpoint never fails the scenario run" */
  it("counts an event tried three times as one event not stored", async () => {
    const answer = vi.fn(() => new Response("oops", { status: 500 }));
    await run(answer, runEvents().slice(0, 1));

    expect(answer).toHaveBeenCalledTimes(3);
    expect(shownLines()).toEqual([
      "[scenario.events.EventBus] LangWatch did not store the one event of this scenario run, so the run is not in LangWatch. Reason: HTTP 500",
    ]);
  });

  it("gives the cause when LangWatch cannot be reached", async () => {
    const unreachable = new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), {
        code: "ECONNREFUSED",
      }),
    });
    await run(() => {
      throw unreachable;
    }, runEvents().slice(0, 1));

    expect(shownLines()).toEqual([
      "[scenario.events.EventBus] LangWatch did not store the one event of this scenario run, so the run is not in LangWatch. Reason: fetch failed (ECONNREFUSED)",
    ]);
  });

  /** @scenario "Two runs on one bus are counted apart" */
  it("counts two runs on one bus apart", async () => {
    const [a, b] = [runEvents("run-refused"), runEvents("run-stored")];
    await run(
      (body) =>
        body.includes("run-refused")
          ? new Response(REFUSAL_BODY, { status: 403 })
          : new Response("{}", { status: 200 }),
      a.flatMap((event, i) => [event, b[i]!]),
    );

    expect(shownLines()).toEqual([
      `[scenario.events.EventBus] LangWatch did not store any of the 3 events of this scenario run, so the run is not in LangWatch. Reason: ${SERVER_REASON}`,
    ]);
  });
});
