import { randomUUID } from "node:crypto";
import type { AssertionResult, EveEvalResult, EveEvalRunSummary } from "eve/evals";
import type { EvalReporter } from "eve/evals/reporters";
import {
  CRITERION_MARK,
  resolveConnection,
  RUN_MARK,
  shareOptions,
  SOURCE,
  VERSION,
  type LangWatchOptions,
} from "./settings";

export interface LangWatchReporterOptions extends LangWatchOptions {
  /** Runs with the same name are compared on one page. Defaults to "eve-evals". */
  experiment?: string;
}

const TARGET_ID = "eve";
const ROWS_PER_REQUEST = 100;
/** For the whole report, so a slow LangWatch adds at most this to an eval run. */
const TIME_LIMIT_MS = 10_000;

/** Sends each eve eval run to LangWatch as one experiment run and prints its link. */
export function langwatchReporter(options: LangWatchReporterOptions = {}): EvalReporter {
  shareOptions(options);
  return {
    onRunStart() {},
    onEvalComplete() {},
    async onRunComplete(summary) {
      try {
        const url = await sendRun(summary, options);
        print(url ?? "results not sent, set LANGWATCH_API_KEY to get a results page");
      } catch (error) {
        print(`results not sent, ${reasonOf(error)}`);
      }
    },
  };
}

/** stderr, because `eve eval --json` writes its report to stdout. */
function print(line: string): void {
  console.error(`LangWatch: ${line}`);
}

async function sendRun(
  summary: EveEvalRunSummary,
  options: LangWatchReporterOptions,
): Promise<string | undefined> {
  const { apiKey, endpoint, projectId } = resolveConnection(options);
  if (!apiKey) return undefined;

  const signal = AbortSignal.timeout(TIME_LIMIT_MS);
  const post = async (path: string, body: unknown): Promise<unknown> => {
    const response = await fetch(endpoint + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-auth-token": apiKey,
        "x-langwatch-sdk-name": "langwatch-eve",
        "x-langwatch-sdk-version": VERSION,
        "x-langwatch-sdk-language": "typescript",
        ...(projectId ? { "x-project-id": projectId } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) throw new RefusedError(response.status, await messageOf(response));
    return response.json();
  };

  const name = options.experiment ?? "eve-evals";
  const experiment = (await post("/api/experiment/init", {
    experiment_name: name,
    experiment_slug: slugOf(name),
    experiment_type: "BATCH_EVALUATION_V2",
  })) as { path: string; slug: string };

  const redact = options.redact ?? false;
  const runUrl = `${endpoint}/${experiment.path.split("/")[1]}/agent-testing/results?drawer.open=scenarioRunDetail&drawer.scenarioRunId=`;
  const rows = summary.results.map((result, index) => rowOf(result, index, { redact, runUrl }));
  const evaluations = summary.results.map((result, index) => evaluationsOf(result, index, redact));
  const runId = `eve-${randomUUID()}`;
  const batches = Math.max(1, Math.ceil(rows.length / ROWS_PER_REQUEST));

  for (let batch = 0; batch < batches; batch++) {
    const from = batch * ROWS_PER_REQUEST;
    const last = batch === batches - 1;
    await post("/api/evaluations/batch/log_results", {
      experiment_slug: experiment.slug,
      run_id: runId,
      targets: [
        {
          id: TARGET_ID,
          name: "eve agent",
          type: "custom",
          metadata: { source: SOURCE, version: VERSION },
        },
      ],
      dataset: rows.slice(from, from + ROWS_PER_REQUEST),
      evaluations: evaluations.slice(from, from + ROWS_PER_REQUEST).flat(),
      total: rows.length,
      progress: Math.min(from + ROWS_PER_REQUEST, rows.length),
      timestamps: {
        created_at: Date.parse(summary.startedAt),
        ...(last ? { finished_at: Date.parse(summary.completedAt) } : {}),
      },
      ...(last
        ? { expected: { dataset: rows.length, evaluations: evaluations.flat().length } }
        : {}),
    });
  }
  return `${endpoint}${experiment.path}?runId=${runId}`;
}

function rowOf(
  result: EveEvalResult,
  index: number,
  { redact, runUrl }: { redact: boolean; runUrl: string },
) {
  const input = redact ? undefined : firstUserMessage(result);
  const runId = result.assertions.find(({ metadata }) => metadata?.[RUN_MARK])?.metadata?.[RUN_MARK];
  return {
    index,
    target_id: TARGET_ID,
    entry: {
      eval: result.id,
      ...(result.attempt === undefined ? {} : { attempt: result.attempt }),
      ...(input === undefined ? {} : { input }),
      ...(typeof runId === "string" ? { conversation: runUrl + runId } : {}),
    },
    ...(redact ? {} : { predicted: { output: result.result.reply ?? "" } }),
    cost: result.result.derived.usage?.costUsd,
    duration: Date.parse(result.completedAt) - Date.parse(result.startedAt),
    error: result.error && redact ? "The eval failed with an error" : result.error,
    trace_id: traceIdOf(result),
  };
}

function evaluationsOf(result: EveEvalResult, index: number, redact: boolean) {
  const shared = { index, target_id: TARGET_ID, trace_id: traceIdOf(result) };
  const names = uniqueNames(result.assertions, redact);
  const verdict = {
    ...shared,
    evaluator: "verdict",
    name: "verdict",
    status: result.verdict === "skipped" ? "skipped" : "processed",
    label: result.verdict,
    ...(result.verdict === "passed" || result.verdict === "failed"
      ? { passed: result.verdict === "passed" }
      : {}),
    ...(redact ? {} : { details: result.skipReason ?? result.error }),
  };
  return [
    verdict,
    ...result.assertions.map((assertion, position) => ({
      ...shared,
      evaluator: names[position],
      name: names[position],
      status: assertion.errored ? "error" : "processed",
      score: assertion.score,
      passed: assertion.passed,
      inputs: {
        severity: assertion.severity,
        ...(assertion.threshold === undefined ? {} : { threshold: assertion.threshold }),
      },
      ...(redact ? {} : { details: assertion.message }),
    })),
  ];
}

/** LangWatch keeps one result per evaluator and row, so a repeated name gets a number. */
function uniqueNames(assertions: readonly AssertionResult[], redact: boolean): string[] {
  const seen = new Map<string, number>([["verdict", 1]]);
  return assertions.map((assertion) => {
    const name = redact ? redactedName(assertion) : (assertion.key ?? assertion.name);
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : `${name} (${count})`;
  });
}

function redactedName(assertion: AssertionResult): string {
  if (assertion.metadata?.[CRITERION_MARK] !== undefined) return "criterion";
  if (assertion.key) return assertion.key;
  // These two carry the text they look for: `includes(order A-1001)`.
  return assertion.name.replace(/^(includes|messageIncludes)\(.*\)$/su, "$1");
}

function firstUserMessage(result: EveEvalResult): string | undefined {
  for (const event of result.result.events) {
    if (event.type !== "delivery.consumed") continue;
    const text = event.data.parts.flatMap((part) => (part.kind === "text" ? [part.text] : []));
    if (text.length > 0) return text.join("\n");
  }
  return undefined;
}

function traceIdOf({ result }: EveEvalResult): string | undefined {
  const context = result.traceContexts.find(({ primary }) => primary) ?? result.traceContexts[0];
  return context?.traceId;
}

function slugOf(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "eve-evals"
  );
}

class RefusedError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The sentence of a LangWatch refusal, which has one of several shapes. */
async function messageOf(response: Response): Promise<string> {
  const body = (await response.json().catch(() => undefined)) as
    | { message?: unknown; error?: unknown }
    | undefined;
  const nested = (body?.error as { message?: unknown } | undefined)?.message;
  const message = [body?.message, nested, body?.error].find((value) => typeof value === "string");
  return (message as string | undefined) ?? "";
}

function reasonOf(error: unknown): string {
  if (error instanceof RefusedError) {
    if (error.status === 401) return "the API key was not accepted";
    return error.message
      ? `LangWatch answered ${error.status}: ${error.message}`
      : `LangWatch answered ${error.status}`;
  }
  if (error instanceof Error && error.name === "TimeoutError")
    return `LangWatch did not answer within ${TIME_LIMIT_MS / 1000} seconds`;
  if (error instanceof TypeError) return "LangWatch could not be reached";
  return error instanceof Error ? error.message : String(error);
}
