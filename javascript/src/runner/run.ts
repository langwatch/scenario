/**
 * Scenario execution engine for agent testing.
 *
 * Orchestrates the execution of scenario tests, managing user simulators,
 * agents under test, and judge agents. Each `run()` call creates an isolated
 * EventBus, enabling safe concurrent execution with different configs.
 *
 * @see docs/adr/001-scenario-concurrency-model.md
 */
import { AssistantContent, ToolContent, ModelMessage } from "ai";
import { Subscription } from "rxjs";
import { resolveAgents } from "../agents/connected-agent";
import { judgeSpanCollector } from "../agents/judge/judge-span-collector";
import { getEnv } from "../config";
import { getProjectConfig } from "../config/get-project-config";
import {
  allAgentRoles,
  AgentRole,
  LangwatchConfig,
  ScenarioConfig,
  ScenarioResult,
} from "../domain";
import { EventBus } from "../events/event-bus";
import { ScenarioExecution } from "../execution";
import { proceed } from "../script";
import { remoteTraceFetcher } from "../tracing/remote-trace-fetcher";
import {
  createPrivateTracing,
  runInScope,
  type RunTracing,
} from "../tracing/run-context";
import { ensureTracingInitialized } from "../tracing/setup";
import { generateThreadId, getBatchRunId } from "../utils/ids";
import type { VoiceConfig } from "../voice/config";
/**
 * Options for running a scenario.
 */
export interface RunOptions {
  /** LangWatch configuration for event reporting. Overrides environment variables. */
  langwatch?: LangwatchConfig;
  /** Batch run ID for grouping scenario runs. Overrides SCENARIO_BATCH_RUN_ID env var. */
  batchRunId?: string;
  /**
   * Pre-assigned run ID for the scenario execution.
   * When provided, the SDK uses this ID instead of generating a new one.
   *
   * @internal Platform use only — not part of the public API.
   */
  runId?: string;

  /**
   * Per-invocation voice config override (ADR-002). Seeds `cfg.voice` at the
   * `run()` boundary (`options?.voice ?? cfg.voice`) so the carrier that
   * reaches every `call()` — `ScenarioConfig.voice` — reflects the override.
   * Unlike `langwatch` (read once here), voice config must ride on
   * `ScenarioConfig` because its consumers (judge STT / simulator TTS) run
   * inside `call()`.
   */
  voice?: VoiceConfig;

  /**
   * Which OpenTelemetry setup the run uses.
   *
   * - `"global"` (default): attach to the registered provider, or set one up
   *   when there is none.
   * - `"private"`: use a provider of Scenario's own. The run joins the trace
   *   that is active, and nothing global is registered or changed. For runs
   *   inside a framework that owns OpenTelemetry. The spans of voice adapters
   *   still go to the registered provider, and the `observability` config is
   *   not used.
   */
  tracing?: "global" | "private";

  /**
   * Stops the run: requests to the simulator's and the judge's models are
   * aborted, no further agent is called, and `run()` rejects.
   */
  abortSignal?: AbortSignal;

  /**
   * How long `run()` waits, once the scenario ended, for LangWatch to receive
   * its events and traces, in milliseconds. Defaults to 300000. An aborted
   * run waits at most 5000.
   */
  reportTimeoutMs?: number;
}

const DEFAULT_REPORT_TIMEOUT_MS = 300_000;
const ABORTED_REPORT_TIMEOUT_MS = 5_000;
/** `setTimeout` fires at once for a longer delay. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * High-level interface for running a scenario test.
 *
 * This is the main entry point for executing scenario tests. It creates a
 * ScenarioExecution instance and runs it.
 *
 * @param cfg Configuration for the scenario test.
 * @param cfg.name Human-readable name for the scenario.
 * @param cfg.description Detailed description of what the scenario tests.
 * @param cfg.agents List of agent adapters (agent under test, user simulator, judge).
 * @param cfg.maxTurns Maximum conversation turns before timeout (default: 10).
 * @param cfg.verbose Show detailed output during execution.
 * @param cfg.script Optional script steps to control scenario flow.
 * @param cfg.threadId Optional ID for the conversation thread.
 * @returns A promise that resolves with the ScenarioResult containing the test outcome,
 *          conversation history, success/failure status, and detailed reasoning.
 *
 * @example
 * ```typescript
 * import { run, AgentAdapter, AgentRole, user, agent } from '@langwatch/scenario';
 *
 * const myAgent: AgentAdapter = {
 *   role: AgentRole.AGENT,
 *   async call(input) {
 *     return `The user said: ${input.messages.at(-1)?.content}`;
 *   }
 * };
 *
 * async function main() {
 *   const result = await run({
 *     name: "Customer Service Test",
 *     description: "A simple test to see if the agent responds.",
 *     agents: [myAgent],
 *     script: [
 *       user("Hello, world!"),
 *       agent(),
 *     ],
 *   });
 *
 *   if (result.success) {
 *     console.log("Scenario passed!");
 *   } else {
 *     console.error(`Scenario failed: ${result.reasoning}`);
 *   }
 * }
 *
 * main();
 * ```
 */
export async function run(cfg: ScenarioConfig, options?: RunOptions): Promise<ScenarioResult> {
  if (!cfg.name) {
    throw new Error("Scenario name is required");
  }
  if (!cfg.description) {
    throw new Error("Scenario description is required");
  }
  if (cfg.maxTurns && cfg.maxTurns < 1) {
    throw new Error("Max turns must be at least 1");
  }
  if (cfg.agents.length === 0) {
    throw new Error("At least one agent is required");
  }

  // A connected agent function runs as the agent under test; it is wrapped
  // once here so every later reader of `cfg.agents` sees adapters only.
  const agents = resolveAgents(cfg.agents, cfg.parameters);
  cfg.agents = agents;

  if (!agents.find((agent) => agent.role === AgentRole.AGENT)) {
    throw new Error("At least one non-user/non-judge agent is required");
  }

  agents.forEach((agent, i) => {
    if (!allAgentRoles.includes(agent.role)) {
      throw new Error(`Agent ${i} has invalid role: ${agent.role}`);
    }
  });

  const reportTimeoutMs = options?.reportTimeoutMs ?? DEFAULT_REPORT_TIMEOUT_MS;
  if (!(reportTimeoutMs >= 0)) {
    throw new Error("reportTimeoutMs must be 0 or more");
  }

  options?.abortSignal?.throwIfAborted();

  if (!cfg.threadId) {
    cfg.threadId = generateThreadId();
  }

  // Seed the per-run voice carrier (ADR-002): the optional RunOptions.voice
  // override wins field-by-field over ScenarioConfig.voice, and the merged
  // result lives on cfg.voice — the only per-run object that reaches every
  // call() (via AgentInput.scenarioConfig). The provider/format/judge knobs
  // are then resolved per-run by the executor via resolveVoiceConfig().
  if (options?.voice || cfg.voice) {
    cfg.voice = { ...cfg.voice, ...options?.voice };
  }

  const steps = cfg.script || [proceed()];

  const batchRunId = options?.batchRunId ?? getBatchRunId();
  const execution = new ScenarioExecution(cfg, steps, batchRunId, options?.runId);

  let privateTracing: RunTracing | undefined;
  let eventBus: EventBus | null = null;
  let subscription: Subscription | null = null;

  try {
    const projectConfig = await getProjectConfig();
    const envConfig = getEnv();
    // Priority: options.langwatch > cfg.langwatch > env vars
    const langwatch = {
      endpoint: options?.langwatch?.endpoint ?? cfg.langwatch?.endpoint ?? envConfig.LANGWATCH_ENDPOINT,
      apiKey: options?.langwatch?.apiKey ?? cfg.langwatch?.apiKey ?? envConfig.LANGWATCH_API_KEY,
      projectId:
        options?.langwatch?.projectId ??
        cfg.langwatch?.projectId ??
        envConfig.LANGWATCH_PROJECT_ID,
    };

    if (options?.tracing === "private") {
      privateTracing = createPrivateTracing(langwatch);
    } else {
      // Lazily initialize tracing using project config observability options
      ensureTracingInitialized(projectConfig?.observability);
    }

    eventBus = new EventBus(langwatch);
    eventBus.listen();

    subscription = eventBus.subscribeTo(execution.events$);

    const startedAt = Date.now();
    const result = await runInScope(
      { tracing: privateTracing, abortSignal: options?.abortSignal },
      () => execution.execute()
    );
    if (cfg.verbose && !result.success) {
      console.log(`Scenario failed: ${cfg.name}`);
      console.log(`Reasoning: ${result.reasoning}`);
      console.log("--------------------------------");
      console.log(`Met criteria: ${result.metCriteria.join("\n- ")}`);
      console.log(`Unmet criteria: ${result.unmetCriteria.join("\n- ")}`);
      console.log(result.messages.map(formatMessage).join("\n"));
    }

    // Auto-save red-team report when a RedTeamAgent participated.
    // Opt out with SCENARIO_REDTEAM_REPORT=0. See docs for details.
    try {
      const { isRedTeamAgent, saveRedTeamReport } = await import(
        "../red-team-report"
      );
      const redTeam = cfg.agents.find((a) => isRedTeamAgent(a));
      if (redTeam) {
        saveRedTeamReport({
          result,
          redTeam: redTeam as Parameters<typeof saveRedTeamReport>[0]["redTeam"],
          testName: cfg.name,
          scenarioConfig: cfg,
          elapsedSeconds: (Date.now() - startedAt) / 1000,
        });
      }
    } catch (e) {
      // Don't let reporting failures break the scenario run.
       
      console.warn(`[scenario] red-team auto-save skipped: ${(e as Error).message}`);
    }

    return result;
  } finally {
    const waitMs = Math.min(
      reportTimeoutMs,
      options?.abortSignal?.aborted ? ABORTED_REPORT_TIMEOUT_MS : MAX_TIMER_MS
    );
    await Promise.all([eventBus?.drain(waitMs), privateTracing?.flush(waitMs)]);
    subscription?.unsubscribe();
    if (cfg.threadId) {
      judgeSpanCollector.clearSpansForThread(cfg.threadId);
      remoteTraceFetcher.clearForThread(cfg.threadId);
    }
  }
}

function formatMessage(m: ModelMessage): string {
  switch (m.role) {
    case "user":
      return `User: ${m.content}`;
    case "assistant":
      return `Assistant: ${formatParts(m.content)}`;
    case "tool":
      return `Tool: ${formatParts(m.content)}`;

    default:
      return `${m.role}: ${m.content}`;
  }
}

function formatParts(part: AssistantContent | ToolContent): string {
  if (typeof part === "string") {
    return part;
  }

  if (Array.isArray(part)) {
    if (part.length === 1) {
      return formatPart(part[0]);
    }

    return `\n${part.map(formatPart).join("\n")}`;
  }

  return "Unknown content: " + JSON.stringify(part);
}

function formatPart(
  part: (Exclude<AssistantContent, string> | ToolContent)[number]
): string {
  switch (part.type) {
    case "text":
      return part.text;
    case "file":
      return `(file): ${part.filename} ${
        typeof part.data === "string" ? `url:${part.data}` : "base64:omitted"
      }`;
    case "tool-call":
      return `(tool call): ${part.toolName} id:${
        part.toolCallId
      } args:(${JSON.stringify(part.input)})`;
    case "tool-result":
      return `(tool result): ${part.toolName} id:${
        part.toolCallId
      } result:(${JSON.stringify(part.output)})`;
    case "reasoning":
      return `(reasoning): ${part.text}`;
    default:
      return `Unknown content: ${JSON.stringify(part)}`;
  }
}
