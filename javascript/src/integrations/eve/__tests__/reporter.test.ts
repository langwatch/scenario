/** Covers specs/eve-addon.feature: what the reporter sends, and that it never fails the eval run. */
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { EveEvalResult, EveEvalRunSummary } from "eve/evals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { name, version } from "../../../../package.json";
import { langwatchReporter } from "../reporter";
import { CRITERION_MARK, sharedOptions } from "../settings";

interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

let server: Server;
let endpoint: string;
let received: Received[];
let answer: (path: string, response: ServerResponse) => void;
let printed: string[];

const json = (response: ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

beforeEach(async () => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("@langwatch/scenario/eve/options")];
  received = [];
  printed = [];
  answer = (path, response) =>
    json(
      response,
      200,
      path.endsWith("/init") ? { path: "/acme/experiments/eve-evals", slug: "eve-evals" } : {},
    );
  server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      const path = request.url ?? "";
      received.push({ path, headers: request.headers, body: JSON.parse(text) });
      answer(path, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubEnv("LANGWATCH_API_KEY", "test-key");
  vi.stubEnv("LANGWATCH_ENDPOINT", `${endpoint}/`);
  vi.stubEnv("LANGWATCH_PROJECT_ID", "");
  vi.spyOn(console, "error").mockImplementation((line: string) => void printed.push(line));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function result(over: Partial<EveEvalResult> = {}): EveEvalResult {
  return {
    id: "orders/cancel",
    verdict: "passed",
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:02.500Z",
    assertions: [{ name: "succeeded", severity: "gate", score: 1, passed: true, errored: false }],
    result: {
      reply: "Order A-1001 is cancelled.",
      events: [
        { type: "delivery.consumed", data: { parts: [{ kind: "text", text: "cancel my order" }] } },
      ],
      traceContexts: [
        { primary: false, sessionId: "s2", traceId: "b".repeat(32) },
        { primary: true, sessionId: "s1", traceId: "a".repeat(32) },
      ],
      derived: { usage: { costUsd: 0.01 } },
    },
    ...over,
  } as unknown as EveEvalResult;
}

function summary(results: EveEvalResult[]): EveEvalRunSummary {
  return {
    results,
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:01:00.000Z",
  } as unknown as EveEvalRunSummary;
}

const report = (results: EveEvalResult[], options?: Parameters<typeof langwatchReporter>[0]) =>
  langwatchReporter(options).onRunComplete(summary(results));

describe("given a LangWatch API key", () => {
  describe("when a run with passed, failed and skipped evals completes", () => {
    /** @scenario A finished run becomes one results page */
    it("sends one row per eval and prints the link", async () => {
      await report([
        result(),
        result({
          id: "orders/refund",
          verdict: "failed",
          error: "boom",
          assertions: [
            { name: "score", severity: "soft", score: 0.4, errored: false, message: "too slow" },
            { name: "score", severity: "gate", errored: true, message: "scorer threw" },
          ],
        }),
        result({ id: "orders/later", verdict: "skipped", skipReason: "not yet", assertions: [] }),
      ]);

      expect(received.map(({ path }) => path)).toEqual([
        "/api/experiment/init",
        "/api/evaluations/batch/log_results",
      ]);
      const { body } = received[1]!;
      expect(body.dataset).toHaveLength(3);
      expect(body.dataset[0]).toMatchObject({
        index: 0,
        entry: { eval: "orders/cancel", input: "cancel my order" },
        predicted: { output: "Order A-1001 is cancelled." },
        cost: 0.01,
        duration: 2500,
        trace_id: "a".repeat(32),
      });
      expect(body.dataset[1].error).toBe("boom");
      expect(body.evaluations).toMatchObject([
        { index: 0, name: "verdict", status: "processed", passed: true },
        { index: 0, name: "succeeded", status: "processed", passed: true, score: 1 },
        { index: 1, name: "verdict", status: "processed", passed: false, label: "failed" },
        { index: 1, name: "score", status: "processed", score: 0.4, details: "too slow" },
        { index: 1, name: "score (2)", status: "error", details: "scorer threw" },
        { index: 2, name: "verdict", status: "skipped", details: "not yet" },
      ]);
      expect(printed).toEqual([
        `LangWatch: ${endpoint}/acme/experiments/eve-evals?runId=${body.run_id}`,
      ]);
    });

    /** @scenario Runs are tagged as coming from eve */
    it("names eve and the Scenario version", async () => {
      await report([result()], { projectId: "project_1" });

      expect(received[1]!.body.targets).toEqual([
        { id: "eve", name: "eve agent", type: "custom", metadata: { source: "eve", version } },
      ]);
      for (const { headers } of received) {
        expect(headers).toMatchObject({
          "x-auth-token": "test-key",
          "x-langwatch-sdk-name": name,
          "x-langwatch-sdk-version": version,
          "x-project-id": "project_1",
        });
      }
    });
  });

  describe("when a numbered name is already an assertion's own name", () => {
    /** @scenario Assertions with the same name stay apart */
    it("takes the next free number", async () => {
      const assertions = ["score", "score", "score (2)"].map((key) => ({
        key,
        name: "score",
        severity: "gate",
        score: 1,
        passed: true,
        errored: false,
      }));
      await report([result({ assertions } as never)]);

      const names = received[1]!.body.evaluations.map(({ evaluator }: any) => evaluator); // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(names).toEqual(["verdict", "score", "score (2)", "score (2) (2)"]);
    });
  });

  describe("when a run has more than 100 evals", () => {
    /** @scenario A long run is sent in batches */
    it("finishes the run with the last batch only", async () => {
      await report(Array.from({ length: 230 }, (_, index) => result({ id: `eval-${index}` })));

      const batches = received.slice(1).map(({ body }) => body);
      expect(batches.map(({ dataset }) => dataset.length)).toEqual([100, 100, 30]);
      expect(new Set(batches.map(({ run_id }) => run_id)).size).toBe(1);
      expect(batches.map(({ expected }) => expected)).toEqual([
        undefined,
        undefined,
        { dataset: 230, evaluations: 460 },
      ]);
      expect(batches.map(({ timestamps }) => "finished_at" in timestamps)).toEqual([
        false,
        false,
        true,
      ]);
    });
  });

  describe("when the endpoint is a self-hosted address", () => {
    /** @scenario A self-hosted LangWatch receives the run */
    it("sends every request there", async () => {
      const fetched = vi.spyOn(globalThis, "fetch");
      await report([result()]);

      expect(fetched.mock.calls.map(([url]) => new URL(url as string).origin)).toEqual([
        endpoint,
        endpoint,
      ]);
    });
  });
});

describe("given something is wrong with LangWatch", () => {
  /** @scenario No API key */
  it("sends nothing without an API key", async () => {
    vi.stubEnv("LANGWATCH_API_KEY", "");
    await report([result()]);

    expect(received).toEqual([]);
    expect(printed).toEqual([
      "LangWatch: results not sent, set LANGWATCH_API_KEY to get a results page",
    ]);
  });

  /** @scenario The plan's experiment limit is reached */
  it.each([
    { error: "resource_limit_exceeded", message: "You reached 3 experiments." },
    { error: { code: "resource_limit_exceeded", message: "You reached 3 experiments." } },
  ])("prints the message of a refusal", async (body) => {
    answer = (_path, response) => json(response, 403, body);
    await report([result()]);

    expect(printed).toEqual([
      "LangWatch: results not sent, LangWatch answered 403: You reached 3 experiments.",
    ]);
  });

  /** @scenario LangWatch cannot be reached */
  it("resolves when the connection is refused", async () => {
    vi.stubEnv("LANGWATCH_ENDPOINT", "http://127.0.0.1:1");
    await report([result()]);

    expect(printed).toEqual(["LangWatch: results not sent, LangWatch could not be reached"]);
  });

  /** @scenario A redirect does not take the API key along */
  it("does not follow a redirect", async () => {
    answer = (_path, response) => {
      response.writeHead(307, { location: `${endpoint}/elsewhere` });
      response.end();
    };
    await report([result()]);

    expect(received.map(({ path }) => path)).toEqual(["/api/experiment/init"]);
    expect(printed).toEqual(["LangWatch: results not sent, LangWatch could not be reached"]);
  });

  /** @scenario A result the reporter cannot read */
  it("does not blame the network", async () => {
    await report([result({ result: undefined as never })]);

    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatch(/^LangWatch: results not sent, /);
    expect(printed[0]).not.toContain("could not be reached");
  });

  /** @scenario LangWatch does not answer */
  it("gives up within its time limit", async () => {
    answer = () => undefined;
    const limit = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException("late", "TimeoutError")), 50);
        return controller.signal;
      });
    await report([result()]);

    expect(limit).toHaveBeenCalledExactlyOnceWith(10_000);
    expect(printed).toEqual([
      "LangWatch: results not sent, LangWatch did not answer within 10 seconds",
    ]);
  });
});

describe("given redact is on", () => {
  /** @scenario A redacted run */
  it("sends ids, scores and verdicts without any content", async () => {
    await report(
      [
        result({
          verdict: "failed",
          error: "SECRET error",
          assertions: [
            {
              name: "score [SECRET criterion]",
              key: "SECRET criterion",
              metadata: { [CRITERION_MARK]: "SECRET criterion" },
              severity: "gate",
              score: 0,
              passed: false,
              errored: false,
              message: "SECRET reason",
            },
            { name: "messageIncludes(SECRET)", severity: "gate", score: 1, errored: false },
          ],
          result: {
            ...result().result,
            reply: "SECRET reply",
            events: [
              { type: "delivery.consumed", data: { parts: [{ kind: "text", text: "SECRET" }] } },
            ],
          } as never,
        }),
      ],
      { redact: true },
    );

    const { body } = received[1]!;
    expect(JSON.stringify(body)).not.toContain("SECRET");
    expect(body.dataset[0]).toMatchObject({
      entry: { eval: "orders/cancel" },
      duration: 2500,
      trace_id: "a".repeat(32),
    });
    expect(body.evaluations.map(({ name, score }: any) => [name, score])).toEqual([ // eslint-disable-line @typescript-eslint/no-explicit-any
      ["verdict", undefined],
      ["criterion", 0],
      ["messageIncludes", 1],
    ]);
  });

  /** @scenario Two reporters and one asks for redaction */
  it("stays on for simulateUser when a later reporter does not set it", () => {
    langwatchReporter({ redact: true });
    langwatchReporter({ projectId: "project_1" });

    expect(sharedOptions()).toMatchObject({ projectId: "project_1", redact: true });
  });
});
