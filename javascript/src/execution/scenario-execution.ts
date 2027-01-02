import { isValidTraceId, type Span, SpanStatusCode } from "@opentelemetry/api";
import { trace } from "@opentelemetry/api";
import { ModelMessage } from "ai";
import { getLangWatchTracer } from "langwatch";
import {
  attributes,
  getLangWatchTracerFromProvider,
} from "langwatch/observability";
import { filter, Observable, Subject } from "rxjs";
import {
  ScenarioExecutionState,
  StateChangeEventType,
} from "./scenario-execution-state";
import { resolveAgents } from "../agents/connected-agent";
import { judgeSpanCollector } from "../agents/judge/judge-span-collector";
import { getGlobalSettings } from "../config/configure";
import { getProjectConfig } from "../config/get-project-config";
import {
  type EvaluationResult,
  type ScenarioResult,
  type CriterionResult,
  type ScenarioConfig,
  AgentRole,
  type AgentInput,
  type JudgmentRequest,
  type ScriptStep,
  type AgentMessage,
  type AgentReturnTypes,
  type ScenarioExecutionLike,
  type AgentAdapter,
  JudgeAgentAdapter,
  ScenarioExecutionStateLike,
  ScenarioConfigFinal,
  DEFAULT_MAX_TURNS,
  DEFAULT_TRACE_QUIET_PERIOD_MS,
  DEFAULT_TRACE_WAIT_TIMEOUT_MS,
  DEFAULT_VERBOSE,
  resolveAgentName,
} from "../domain";
import {
  isRealtimeUserAgent,
  isVoiceUserSim,
  USER_TURN_NO_AUDIO_FOR_VOICE_AUT,
  type RealtimeUserAgent,
  type VoiceUserSimulator,
} from "../domain/agents/agent-shapes";
import {
  applyEvaluationsToResult,
  EvaluationsApiClient,
  resolveEvaluationsApiAuth,
  runScenarioEvaluators,
} from "../evaluators";
import {
  ScenarioEvent,
  ScenarioEventType,
  ScenarioMessageSnapshotEvent,
  ScenarioRunFinishedEvent,
  ScenarioRunStartedEvent,
  ScenarioRunStatus,
  Verdict,
} from "../events/schema";
import { buildPropagationHeaders } from "../tracing/propagation";
import {
  collectMessageTraceIds,
  remoteTraceFetcher,
} from "../tracing/remote-trace-fetcher";
import {
  privateProvider,
  runAbortSignal,
  runContext as context,
} from "../tracing/run-context";
import {
  ATTR_SCENARIO_SDK_NAME,
  ATTR_SCENARIO_SDK_VERSION,
  SCENARIO_SDK_NAME,
  SCENARIO_SDK_VERSION,
} from "../tracing/sdk-metadata";
import convertModelMessagesToAguiMessages from "../utils/convert-core-messages-to-agui-messages";
import {
  generateScenarioId,
  generateScenarioRunId,
  generateThreadId,
} from "../utils/ids";
import { Logger } from "../utils/logger";
import type { VoiceAgentAdapter } from "../voice/adapter";
import {
  appendEvent,
  initVoiceExecutorState,
  pickVoiceAdapters,
  resetAgentTurnTranscript,
  startVoiceAdapters,
  stopVoiceAdapters,
  writeUserSegment,
} from "../voice/adapter.runtime";
import {
  agentPlayback,
  leadingSilence,
  playbackNow,
} from "../voice/agent-playback";
import { AudioChunk } from "../voice/audio-chunk";
import {
  callNote,
  checkReaction,
  type CallCheck,
  type CallReaction,
} from "../voice/call-check";
import { UnsupportedCapabilityError } from "../voice/capabilities";
import {
  resolveVoiceConfig,
  type ResolvedVoiceConfig,
} from "../voice/config";
import {
  groupMessage,
  layOut,
  sendUserSound,
  voicesOf,
  wordsOf,
  type PersonLine,
  type VoicedLine,
} from "../voice/group-call";
import { InterruptionConfig } from "../voice/interruption";
import type { Listening } from "../voice/listen";
import {
  createAudioMessage,
  extractAudio,
  extractTranscript,
  hasAudio,
  messageHasAudio,
} from "../voice/messages";
import { AudioPlaybackSink } from "../voice/playback";
import { computeLatencyMetrics } from "../voice/recording.runtime";
import type {
  AudioSegment,
  LatencyMetrics,
  VoiceEvent,
  VoiceRecording,
} from "../voice/recording.types";
import {
  deriveInterruptResponseTime,
  markTruncatedAgentSegments,
} from "../voice/segment-utils";
import { voiceSpan } from "../voice/telemetry";
import { sleep } from "../voice/utils";
import type { VoiceExecutorState } from "../voice/voice-executor-state";

/**
 * Default bound (ms) on the barge-in wait for the agent to start speaking.
 * Used by {@link ScenarioExecution.fireUserInterrupt} when the `interrupt()`
 * step has not threaded its own `waitForSpeechTimeout`. A hung bot can't stall
 * the script past this.
 */
const DEFAULT_WAIT_FOR_SPEECH_MS = 15_000;

/** Time past `responseTailSilence` that a cancelled turn gets to end, with its transcription. */
const CANCELLED_TURN_GRACE_MS = 5000;

/** A cut-in that reached the agent. */
interface SentCutIn {
  adapter: VoiceAgentAdapter;
  answerToCome: boolean;
}

/**
 * Manages the execution of a single scenario test.
 *
 * This class orchestrates the interaction between agents (user simulator, agent under test,
 * and judge), executes the test script step-by-step, and manages the scenario's state
 * throughout execution. It also emits events that can be subscribed to for real-time
 * monitoring of the scenario's progress.
 *
 * ## Execution Flow Overview
 *
 * The execution follows a turn-based system where agents take turns responding. The key
 * concepts are:
 * - **Script Steps**: Functions in the scenario script like `user()`, `agent()`, `proceed()`, etc.
 * - **Agent Interactions**: Individual agent responses that occur when an agent takes their turn
 * - **Turns**: Groups of agent interactions that happen in sequence
 *
 * ## Message Broadcasting System
 *
 * The class implements a sophisticated message broadcasting system that ensures all agents
 * can "hear" each other's messages:
 *
 * 1. **Message Creation**: When an agent sends a message, it's added to the conversation history
 * 2. **Broadcasting**: The message is immediately broadcast to all other agents via `broadcastMessage()`
 * 3. **Queue Management**: Each agent has a pending message queue (`pendingMessages`) that stores
 *    messages from other agents
 * 4. **Agent Input**: When an agent is called, it receives both the full conversation history
 *    and any new pending messages that have been broadcast to it
 * 5. **Queue Clearing**: After an agent processes its pending messages, its queue is cleared
 *
 * This creates a realistic conversation environment where agents can respond contextually
 * to the full conversation history and any new messages from other agents.
 *
 * ## Example Message Flow
 *
 * ```
 * Turn 1:
 * 1. User Agent sends: "Hello"
 *    - Added to conversation history
 *    - Broadcast to Agent and Judge (pendingMessages[1] = ["Hello"], pendingMessages[2] = ["Hello"])
 *
 * 2. Agent is called:
 *    - Receives: full conversation + pendingMessages[1] = ["Hello"]
 *    - Sends: "Hi there! How can I help you?"
 *    - Added to conversation history
 *    - Broadcast to User and Judge (pendingMessages[0] = ["Hi there!..."], pendingMessages[2] = ["Hello", "Hi there!..."])
 *    - pendingMessages[1] is cleared
 *
 * 3. Judge is called:
 *    - Receives: full conversation + pendingMessages[2] = ["Hello", "Hi there!..."]
 *    - Evaluates and decides to continue
 *    - pendingMessages[2] is cleared
 * ```
 *
 * Each script step can trigger one or more agent interactions depending on the step type.
 * For example, a `proceed(5)` step might trigger 10 agent interactions across 5 turns.
 *
 * Note: This is an internal class. Most users will interact with the higher-level
 * `scenario.run()` function instead of instantiating this class directly.
 *
 * @example
 * ```typescript
 * import scenario from "@langwatch/scenario";
 *
 * // This is a simplified example of what `scenario.run` does internally.
 * const result = await scenario.run({
 *   name: "My First Scenario",
 *   description: "A simple test of the agent's greeting.",
 *   agents: [
 *     scenario.userSimulatorAgent(),
 *     scenario.judgeAgent({
 *       criteria: ["Agent should respond with a greeting"],
 *     }),
 *   ],
 *   script: [
 *     scenario.user("Hello"),     // Script step 1: triggers 1 agent interaction
 *     scenario.agent(),           // Script step 2: triggers 1 agent interaction
 *     scenario.proceed(3),        // Script step 3: triggers multiple agent interactions
 *     scenario.judge(),           // Script step 4: triggers 1 agent interaction
 *   ]
 * });
 *
 * console.log("Scenario result:", result.success);
 * ```
 */
/**
 * A background agent turn, and what the interrupt path needs to know about it.
 *
 * `done` is polled rather than awaited, because the barge-in has to fire while
 * the turn is still in flight: awaiting it would mean the bot always finished
 * first and the interrupt never happened. `error` captures a rejection instead
 * of letting it escape as an unhandled promise, so it can be re-thrown at
 * drain or interrupt time by whoever is in a position to report it.
 */
interface AgentTaskEntry {
  promise: Promise<void>;
  done: boolean;
  /** Captured rejection, if any. Re-thrown by {@link ScenarioExecution.fireUserInterrupt}. */
  error: unknown | null;
}

/**
 * Wrap a background agent turn so its settling is observable without awaiting
 * it.
 *
 * The `.catch` and `.finally` close over the entry that is being assigned in
 * the same statement, which is the part worth doing once: they run only after
 * the turn settles, by which point the field holds the real promise, so there
 * is no placeholder to leak. Written out at each call site, the two copies
 * agreed by inspection and nothing held them together.
 */
function makeTaskEntry(run: () => Promise<unknown>): AgentTaskEntry {
  const entry: AgentTaskEntry = {
    promise: run()
      .then(() => undefined)
      .catch((err: unknown) => {
        // Captured, not swallowed: re-thrown at drain or interrupt time.
        entry.error = err;
      })
      .finally(() => {
        entry.done = true;
      }),
    done: false,
    error: null,
  };
  return entry;
}

/**
 * The criteria an inline `judge()` checkpoint decided, accumulated across the
 * checkpoints of one run and compiled into the final result.
 */
interface CheckpointCriteria {
  metCriteria: string[];
  unmetCriteria: string[];
  /** Subset of {@link unmetCriteria} the judge could not decide. */
  inconclusiveCriteria?: string[];
  /** The per-criterion verdicts, in declared order. */
  criteria?: CriterionResult[];
}

/** An agent that said "mm-hm" while people talked can still answer after them. */
const ANSWER_AFTER_HUM_SECONDS = 3;

const UNHEARD_WORDS =
  "The agent did not hear the last user turn yet, and only one goes out at a time. " +
  "Put answer(), noAnswer() or agent() between two user turns, or one users() step for both.";

/** Why checks failed, in the order of the script. */
function unmetReasons({ criteria = [] }: CheckpointCriteria): string[] {
  return criteria
    .filter(({ status }) => status !== "passed")
    .map(({ criterion, reasoning }) => `${criterion}: ${reasoning}`);
}

/** The trace an agent says its reply came from, when it names a valid one. */
function ownTraceId(message: AgentMessage): string | undefined {
  return message.traceId && isValidTraceId(message.traceId)
    ? message.traceId
    : undefined;
}

export class ScenarioExecution implements ScenarioExecutionLike, VoiceExecutorState {
  /**
   * LangWatch tracer for scenario execution, taken on first use: with
   * @opentelemetry/api >=1.10 a tracer taken before the provider is
   * registered can stay a no-op.
   */
  private _tracer?: ReturnType<typeof getLangWatchTracer>;
  private get tracer(): ReturnType<typeof getLangWatchTracer> {
    const provider = privateProvider();
    return (this._tracer ??= provider
      ? getLangWatchTracerFromProvider(provider, "@langwatch/scenario")
      : getLangWatchTracer("@langwatch/scenario"));
  }

  /** The current state of the scenario execution */
  private state: ScenarioExecutionState;

  // ----- VoiceExecutorState surface (issue #372 Decision 1(b)). ----------
  // These are public fields rather than getters because the voice adapter
  // runtime writes to them through the typed surface — see
  // `voice/voice-executor-state.ts` for the contract. They default to
  // `null` and only get populated when at least one VoiceAgentAdapter
  // participates in the scenario.

  /** PCM16 segments + timeline accumulated during the run. */
  voiceRecording: VoiceRecording | null = null;
  /** Mirror of `voiceRecording.timeline` for direct subscribers. */
  voiceTimeline: VoiceEvent[] | null = null;
  /** Response-time measurements from agent_start_speaking events. */
  voiceLatency: LatencyMetrics | null = null;
  /** Monotonic clock anchor (`performance.now() / 1000`) for offsets. */
  voiceRecordingStartedAt: number | null = null;
  /**
   * Byte-accurate audio cursor (seconds) — cumulative PCM byte-duration of all
   * segments laid so far. Drives segment start/end so `voiceRecording.duration`
   * tracks the `full.wav` byte-duration, not wall-clock send latency (M1).
   */
  voiceAudioCursor: number | null = null;
  /**
   * Resolved per-run voice config (ADR-002 / Gap #7). Set at run start from
   * `cfg.voice` when voice adapters are present; the consumer agents read
   * the provider/knobs here instead of a module global.
   */
  voiceConfig: ResolvedVoiceConfig | null = null;
  /**
   * Background ambience recorded by `backgroundNoise(source, volume)` — read
   * by the user-simulator audio path when mixing turns (Gap #8).
   */
  voiceBackgroundNoise?: { source: string; volume: number };
  /** Per-event hook from {@link ScenarioConfig.onVoiceEvent}. */
  onVoiceEvent?: (event: VoiceEvent) => void;
  /** Per-chunk hook from {@link ScenarioConfig.onAudioChunk}. */
  onAudioChunk?: (chunk: AudioChunk) => void;
  /**
   * Live local-speaker playback sink. Constructed at run start when
   * `audioPlayback === true` (per-run wins over global per ADR-002). Each
   * audio chunk is fanned out here via `fireAudioChunk` alongside the recording.
   * `undefined` when audioPlayback is disabled (the common case).
   */
  audioPlaybackSink?: AudioPlaybackSink | null;

  /**
   * In-flight non-blocking agent turn started by `agent({ wait: false })` (or
   * the `interrupt()` sugar). When set and not yet settled, a subsequent
   * {@link user} call fires {@link fireUserInterrupt} — the new user audio
   * lands as a mid-stream barge-in. Mirrors Python's `_pending_agent_task`.
   * JS promises aren't cancelable; `done` records settlement so `user()` can
   * tell "agent still speaking" from "already finished".
   *
   * `error` captures any rejection from the background turn so it can be
   * re-thrown after the promise settles (rather than silently swallowed).
   */
  private pendingAgentTask: AgentTaskEntry | null = null;

  /**
   * The agent's answer to a `cancel: false` cut-in. While it is the last
   * message, the next {@link agent} step has nothing to wait for.
   */
  private cutInAnswer?: ModelMessage;
  /** Who heard a cut-in that is still in its queue, see {@link settleCutIn}. */
  private cutInHeardBy: VoiceAgentAdapter | null = null;
  /** The user turn that answer() or noAnswer() checked last. */
  private checkedTurn?: ModelMessage;

  /**
   * Snapshot of voice adapters for the in-flight execution. Captured at
   * the top of {@link execute} so the matching `disconnect()` always
   * fires in the finally block, even when the for-loop bails early.
   */
  private voiceAdapters: readonly VoiceAgentAdapter[] = [];

  /** The final result of the scenario execution, set when a conclusion is reached */
  private _result?: ScenarioResult;

  /** Logger for debugging and monitoring */
  private logger = new Logger("scenario.execution.ScenarioExecution");
  private finishedEmitted = false;

  /** Finalized configuration with all defaults applied */
  private config: ScenarioConfigFinal;

  /** Array of all agents participating in the scenario */
  private agents: AgentAdapter[] = [];

  /** Roles that still need to act in the current turn (USER, AGENT, JUDGE) */
  private pendingRolesOnTurn: AgentRole[] = [];

  /** Agents that still need to act in the current turn */
  private pendingAgentsOnTurn: Set<AgentAdapter> = new Set();

  /**
   * Message queues for each agent. When an agent sends a message, it gets
   * broadcast to all other agents' pending message queues. When an agent
   * is called, it receives these pending messages as part of its input.
   *
   * Key: agent index, Value: array of pending messages for that agent
   */
  private pendingMessages: Map<number, ModelMessage[]> = new Map();

  /** Accumulated execution time for each agent (for performance tracking) */
  private agentTimes: Map<number, number> = new Map();

  /** Current turn span for trace context management */
  private currentTurnSpan?: Span;

  /**
   * Run-level root span for the whole scenario run.
   *
   * WHY: a scenario run — especially a phone call — must surface as exactly ONE
   * trace, not one trace per turn. `newTurn()` used to mint each "Scenario Turn"
   * span as a parentless root, so OpenTelemetry gave every turn its own traceId
   * (a 2-turn call produced 3 traces incl. the STT back-fill). This single root,
   * started once at the top of the run, is the parent every turn span and the
   * STT back-fill hang from, so all of a run's spans share one traceId. Turn
   * spans are therefore children, not roots.
   */
  private runRootSpan?: Span;

  /** Timestamp when execution started (for total time calculation) */
  private totalStartTime: number = 0;

  /** Accumulated results from inline judge checkpoints */
  private checkpointResults: CheckpointCriteria[] = [];

  /** Event stream for monitoring scenario progress */
  private eventSubject = new Subject<ScenarioEvent>();

  /**
   * An observable stream of events that occur during the scenario execution.
   * Subscribe to this to monitor the progress of the scenario in real-time.
   *
   * Events include:
   * - RUN_STARTED: When scenario execution begins
   * - MESSAGE_SNAPSHOT: After each message is added to the conversation
   * - RUN_FINISHED: When scenario execution completes (success/failure/error)
   */
  public readonly events$: Observable<ScenarioEvent> =
    this.eventSubject.asObservable();

  /** Batch run ID for grouping scenario runs */
  private batchRunId: string;

  /** The run ID for the current execution */
  private scenarioRunId?: string;

  /** Pre-assigned run ID (provided externally, e.g. by the platform) */
  private preAssignedRunId?: string;

  /**
   * Creates a new ScenarioExecution instance.
   *
   * @param config - The scenario configuration containing agents, settings, and metadata
   * @param script - The ordered sequence of script steps that define the test flow
   * @param batchRunId - Batch run ID for grouping scenario runs
   * @param runId - Optional pre-assigned run ID. When provided, the execution uses this
   *   ID instead of generating a new one. This prevents duplicate entries when the
   *   platform pre-creates placeholder rows with a known ID.
   */
  constructor(config: ScenarioConfig, script: ScriptStep[], batchRunId: string, runId?: string) {
    if (!batchRunId) {
      throw new Error("batchRunId is required");
    }
    this.batchRunId = batchRunId;
    const maxTurns = config.maxTurns ?? DEFAULT_MAX_TURNS;
    if (
      config.minTurns != null &&
      (!Number.isInteger(config.minTurns) || config.minTurns < 0)
    ) {
      throw new Error("minTurns must be a non-negative integer");
    }
    if (config.minTurns != null && config.minTurns > maxTurns) {
      throw new Error(
        `minTurns (${config.minTurns}) cannot exceed maxTurns (${maxTurns})`
      );
    }
    this.config = {
      id: config.id ?? generateScenarioId(),
      name: config.name,
      description: config.description,
      agents: resolveAgents(config.agents, config.parameters),
      script: script,
      verbose: config.verbose ?? DEFAULT_VERBOSE,
      maxTurns,
      minTurns: config.minTurns,
      threadId: config.threadId ?? generateThreadId(),
      setId: config.setId || "default",
      metadata: config.metadata,
      // Remote trace judging carriers: the judge resolves fetchRemoteTraces,
      // the wait budgets and the langwatch endpoint/key override off
      // `AgentInput.scenarioConfig`, so they must survive onto `this.config`.
      fetchRemoteTraces: config.fetchRemoteTraces,
      traceWaitTimeoutMs: config.traceWaitTimeoutMs,
      traceWaitExtensionMs: config.traceWaitExtensionMs,
      traceQuietPeriodMs: config.traceQuietPeriodMs,
      langwatch: config.langwatch,
      // Voice carriers (ADR-002): the per-run voice config + audio hooks must
      // survive onto `this.config` so they reach every `call()` via
      // `AgentInput.scenarioConfig`. `run({ voice })` seeds `cfg.voice`; the
      // judge STT pre-pass + simulator TTS resolve their provider off
      // `scenarioConfig.voice`. Dropping these here silently defeated
      // `run({ voice: { stt } })` (the judge fell back to the default STT).
      voice: config.voice,
      onAudioChunk: config.onAudioChunk,
      onVoiceEvent: config.onVoiceEvent,
      // Evaluators run once the run has a verdict; the fields are what their
      // scenario mappings read.
      fields: config.fields,
      evaluators: config.evaluators,
    } satisfies ScenarioConfigFinal;

    this.state = new ScenarioExecutionState(this.config);
    // The voice adapter runtime reaches into `state._executor` to read the
    // VoiceExecutorState surface (Python parity: `ScenarioState._executor`).
    // Set once here so adapters fetched via AgentInput.scenarioState can
    // find their voice fields.
    this.state.setExecutor(this);
    this.state.setSpanProvider(() =>
      judgeSpanCollector.getSpansForThread(this.config.threadId)
    );
    this.preAssignedRunId = runId;

    // Pull voice-side hooks off the user-supplied config. They fan out
    // through the VoiceExecutorState surface during the run.
    this.onAudioChunk = config.onAudioChunk;
    this.onVoiceEvent = config.onVoiceEvent;

    // Wire up rollback handler so the state can clean pending queues
    this.state.setOnRollback((removedSet: Set<object>) => {
      this.pendingMessages.forEach((queue, idx) => {
        this.pendingMessages.set(
          idx,
          queue.filter((m: ModelMessage) => !removedSet.has(m))
        );
      });
      this.logger.debug(`[${this.config.id}] rollbackMessagesTo removed ${removedSet.size} message(s)`);
    });

    this.reset();
  }

  /**
   * Gets the complete conversation history as an array of messages.
   *
   * @returns Array of ModelMessage objects representing the full conversation
   */
  get messages(): ModelMessage[] {
    return this.state.messages;
  }

  /**
   * Gets the unique identifier for the conversation thread.
   * This ID is used to maintain conversation context across multiple runs.
   *
   * @returns The thread identifier string
   */
  get threadId(): string {
    return this.state.threadId;
  }

  /**
   * Gets the result of the scenario execution if it has been set.
   *
   * @returns The scenario result or undefined if not yet set
   */
  get result(): ScenarioResult | undefined {
    return this._result;
  }

  /**
   * Sets the result of the scenario execution.
   * This is called when the scenario reaches a conclusion (success or failure).
   * Automatically includes messages, totalTime, and agentTime from the current execution context.
   *
   * @param result - The final scenario result (without messages/timing, which will be added automatically)
   */
  private setResult(
    result: Omit<ScenarioResult, "runId" | "messages" | "totalTime" | "agentTime">
  ): ScenarioResult {
    if (!this.scenarioRunId) {
      throw new Error("Cannot set result: scenarioRunId has not been initialized. This is a bug in ScenarioExecution.");
    }

    const agentRoleAgentsIdx = this.agents
      .map((agent, i) => ({ agent, idx: i }))
      .filter(({ agent }) => agent.role === AgentRole.AGENT)
      .map(({ idx }) => idx);

    const agentTimes = agentRoleAgentsIdx.map(
      (i) => this.agentTimes.get(i) || 0
    );

    const totalAgentTime = agentTimes.reduce((sum, time) => sum + time, 0);

    this._result = {
      runId: this.scenarioRunId,
      ...result,
      messages: this.state.messages,
      totalTime: this.totalTime,
      agentTime: totalAgentTime,
      ...this.buildVoiceResultFields(),
    };

    this.logger.debug(`[${this.config.id}] Result set`, {
      success: result.success,
      reasoning: result.reasoning,
      totalTime: this.totalTime,
      agentTime: totalAgentTime,
      messageCount: this.state.messages.length,
    });

    return this._result;
  }

  /**
   * Build the voice-only `audio` / `timeline` / `latency` result fields
   * (issue #372, EDR §4.3 — "Gap A"). Returns an empty object for text-only
   * runs so {@link setResult} stays a pure spread and the existing fields are
   * untouched (back-compat).
   *
   * The per-run recording is a {@link VoiceRecordingRuntime} (see
   * `adapter.runtime.ts#emptyRecording`, "Gap B") so the attached
   * `result.audio` carries `save()` / `saveSegments()`. Latency is finalized
   * here from the running measurements (avg / p50 / p95 computed once at
   * end-of-run rather than re-derived each turn), and `audio.timeline`
   * aliases `result.timeline` (the runtime appends to both during the run).
   */
  private buildVoiceResultFields(): Pick<
    ScenarioResult,
    "audio" | "timeline" | "latency"
  > {
    const recording = this.voiceRecording;
    if (!recording) {
      return {};
    }

    const timeline = this.voiceTimeline ?? recording.timeline;

    // Flag agent segments cut off by a barge-in so manifest readers + the judge
    // know the reply was truncated mid-utterance (see helper docstring).
    markTruncatedAgentSegments(recording.segments, timeline ?? []);

    const latency = this.voiceLatency
      ? computeLatencyMetrics({
          measurements: this.voiceLatency.measurements,
          timeToFirstByte: this.voiceLatency.timeToFirstByte,
          // Prefer an explicitly-recorded value; otherwise derive it from the
          // barge-in timeline (how fast the agent stopped after the interrupt).
          interruptResponseTime:
            this.voiceLatency.interruptResponseTime ??
            deriveInterruptResponseTime(timeline),
        })
      : undefined;

    return {
      audio: recording,
      timeline,
      latency,
    };
  }

  /**
   * The total elapsed time for the scenario execution.
   */
  private get totalTime(): number {
    return Date.now() - this.totalStartTime;
  }

  /**
   * Executes the entire scenario from start to finish.
   *
   * This method runs through all script steps sequentially until a final result
   * (success, failure, or error) is determined. Each script step can trigger one or
   * more agent interactions depending on the step type:
   * - `user()` and `agent()` steps typically trigger one agent interaction each
   * - `proceed()` steps can trigger multiple agent interactions across multiple turns
   * - `judge()` steps trigger the judge agent to evaluate the conversation
   * - `succeed()` and `fail()` steps immediately end the scenario
   *
   * The execution will stop early if:
   * - A script step returns a ScenarioResult
   * - The maximum number of turns is reached
   * - An error occurs during execution
   *
   * @returns A promise that resolves with the final result of the scenario
   * @throws Error if an unhandled exception occurs during execution
   *
   * @example
   * ```typescript
   * const execution = new ScenarioExecution(config, script);
   * const result = await execution.execute();
   * console.log(`Scenario ${result.success ? 'passed' : 'failed'}`);
   * ```
   */
  async execute(): Promise<ScenarioResult> {
    this.logger.debug(`[${this.config.id}] Starting scenario execution`, {
      name: this.config.name,
      maxTurns: this.config.maxTurns,
      scriptLength: this.config.script.length,
    });

    this.reset();

    const scenarioRunId = this.preAssignedRunId || generateScenarioRunId();
    this.scenarioRunId = scenarioRunId;
    this.finishedEmitted = false;

    // Start the run-level root span BEFORE the first turn so every turn span
    // and the STT back-fill hang from it and the whole run is one trace (see
    // the runRootSpan field comment). Correlation attrs mirror the set
    // newTurn() stamps on "Scenario Turn", minus the per-turn scenario.turn, so
    // the run root is at least as identifiable as the turn root it replaces.
    this.runRootSpan = this.tracer.startSpan("Scenario Run", {
      attributes: {
        "langwatch.origin": "simulation",
        [ATTR_SCENARIO_SDK_NAME]: SCENARIO_SDK_NAME,
        [ATTR_SCENARIO_SDK_VERSION]: SCENARIO_SDK_VERSION,
        "scenario.run_id": this.scenarioRunId ?? "",
        "scenario.name": this.config.name,
        "scenario.id": this.config.id,
        [attributes.ATTR_LANGWATCH_THREAD_ID]: this.state.threadId,
      },
    });

    // Create the initial turn span via newTurn() and then reset the counter
    // back to 0. This matches the original reset() behavior — newTurn() creates
    // the span and sets currentTurn=1, then we override to 0 so the first
    // newTurn() in the execution loop correctly advances to 1.
    this.newTurn();
    this.state.currentTurn = 0;
    this.logger.debug(`[${this.config.id}] ${this.preAssignedRunId ? "Using pre-assigned" : "Generated"} run ID: ${scenarioRunId}`);
    this.emitRunStarted({ scenarioRunId });

    // Create subscription with captured runId (closure)
    const subscription = this.state.events$
      .pipe(
        filter((event) => event.type === StateChangeEventType.MESSAGE_ADDED)
      )
      .subscribe(() => {
        this.emitMessageSnapshot({ scenarioRunId });
      });

    // Voice adapter lifecycle (issue #372 spec lines 138-145):
    // `connect()` is awaited exactly once before the first script step;
    // the matching `disconnect()` lives in the finally block so it fires
    // regardless of pass / fail / exception. Connect runs inside the try
    // so a partial connect still pairs with disconnect on the cleanup path
    // — matches Python `scenario_executor.py:642-678`.
    this.voiceAdapters = pickVoiceAdapters(this.agents);

    let checkFailure: Error | null = null;
    // Tracks an exception that propagated out of the run so the finally block
    // can stamp an ERROR status on the run root before ending it.
    let runError: unknown = null;

    try {
      if (this.voiceAdapters.length > 0) {
        // Resolve the per-run voice config off cfg.voice (ADR-002, Gap #7).
        // RunOptions.voice was already folded into cfg.voice at the run()
        // boundary, so cfg.voice is the carrier. The resolved provider/knobs
        // are read by the judge STT pass + simulator TTS pass (Tier C).
        // resolveVoiceConfig merges per-run (cfg.voice) over scenario-level
        // (config.voice) over defaults. audioPlayback is already included.
        this.voiceConfig = resolveVoiceConfig(undefined, this.config.voice);
        initVoiceExecutorState(this);
        // Construct the local-speaker playback sink when audioPlayback is
        // enabled. The resolved voiceConfig already applies per-run vs global
        // precedence per ADR-002. The module-global configure() setting is an
        // additional fallback read here so callers can do configure({ audioPlayback: true })
        // without specifying it on every run() call.
        const audioPlayback =
          this.voiceConfig.audioPlayback || (getGlobalSettings().audioPlayback ?? false);
        if (audioPlayback) {
          const sink = new AudioPlaybackSink();
          sink.open();
          this.audioPlaybackSink = sink;
        }
        // Parent connect/dial spans under the first turn's span so they land
        // in the run's own trace — the platform links a run to the traces its
        // messages carry, and startVoiceAdapters otherwise runs with no
        // active OTel context, making each adapter span the root of its own
        // separate trace.
        const turnSpan = this.currentTurnSpan;
        if (turnSpan) {
          await context.with(trace.setSpan(context.active(), turnSpan), () =>
            startVoiceAdapters(this.voiceAdapters, this)
          );
        } else {
          await startVoiceAdapters(this.voiceAdapters, this);
        }
      }

      // Execute script steps - pass the execution context (this), not just state
      for (let i = 0; i < this.config.script.length; i++) {
        const scriptStep = this.config.script[i];

        try {
          await this.executeScriptStep(scriptStep, i);
        } catch (error) {
          if (error instanceof Error && error.name === "AssertionError") {
            checkFailure = error;
            break;
          }
          throw error;
        }
        runAbortSignal()?.throwIfAborted();

        if (this.result) {
          this.addCheckpointsTo(this.result);
          return await this.finishRun({ scenarioRunId, result: this.result });
        }

      }

      if (checkFailure) {
        // Build the result defensively: a failure while assembling it must
        // not cost us the finished event or mask the original assertion
        // error (#922).
        let result: ScenarioResult;
        try {
          const cp = this.compiledCheckpoints;
          result = this.setResult({
            success: false,
            reasoning: `Scenario failed with error: ${checkFailure.message}`,
            metCriteria: cp.metCriteria,
            unmetCriteria: [...cp.unmetCriteria, checkFailure.message],
            criteria: cp.criteria,
          });
        } catch (buildError) {
          this.logger.warn(
            `[${this.config.id}] failed to build check-failure result; falling back to a minimal result`,
            buildError
          );
          result = this.minimalErrorResult(scenarioRunId, checkFailure);
        }

        this.emitRunFinished({
          scenarioRunId,
          status: ScenarioRunStatus.ERROR,
          result,
        });

        throw checkFailure;
      }

      if (this.checkpointResults.length > 0) {
        const cp = this.compiledCheckpoints;
        const result = this.setResult({
          success: cp.unmetCriteria.length === 0,
          reasoning:
            unmetReasons(cp).join("\n") || "All inline criteria checkpoints passed",
          metCriteria: cp.metCriteria,
          unmetCriteria: cp.unmetCriteria,
          inconclusiveCriteria: cp.inconclusiveCriteria,
          criteria: cp.criteria,
        });

        return await this.finishRun({ scenarioRunId, result });
      }

      const result = this.reachedMaxTurns(
        [
          "Reached end of script without conclusion, add one of the following:",
          "- Add `Scenario.judge()` to the script to force criteria judgement",
          "- Add `Scenario.succeed()` or `Scenario.fail()` to end the test with an explicit result",
          "- If your script already has a judge but is hitting maxTurns, increase `maxTurns` in your config",
        ].join("\n")
      );

      return await this.finishRun({ scenarioRunId, result });
    } catch (error) {
      runError = checkFailure ?? error;
      // Report the run as finished before propagating. The exactly-once guard
      // covers the case where the finished event was already emitted above
      // but its emit path raised afterwards (#922).
      this.emitErrorRunFinished({ scenarioRunId, error: checkFailure ?? error });

      if (checkFailure && error !== checkFailure) {
        // The emit path raised after the check-failure branch; surface the
        // original assertion error, not the emit failure.
        throw checkFailure;
      }

      // Re-throw the error in case it was a vitest assertion error
      throw error;
    } finally {
      // End the last turn span to prevent leaked/un-ended spans
      if (this.currentTurnSpan) {
        this.currentTurnSpan.end();
        this.currentTurnSpan = undefined;
      }
      // Back-fill transcripts on recording segments that the transport did not
      // supply one for (e.g. Pipecat over Twilio Media Streams carries audio
      // only, no transcript) so the committed manifest is READABLE — the same
      // STT the judge pre-pass uses, run over the recorded bytes. The shared
      // recording object is what `result.audio` points at, so the back-fill is
      // visible to a later `saveSegments()`. Runs before disconnect so the
      // resolved STT config is still live. (issue #372 — FIX #5.)
      if (this.voiceAdapters.length > 0) {
        await this.backfillSegmentTranscripts();
      }
      // Voice adapter lifecycle close — matches the connect at the top of
      // execute(). Errors swallowed inside stopVoiceAdapters so cleanup
      // never masks the primary scenario result. Runs under the run root
      // span (when one exists) so voiceSpan()'s disconnect spans nest under
      // the run's trace instead of becoming their own roots — currentTurnSpan
      // has already ended by this point in `finally`.
      if (this.voiceAdapters.length > 0) {
        const stopAdapters = (): Promise<void> =>
          stopVoiceAdapters(this.voiceAdapters);
        if (this.runRootSpan) {
          await context.with(
            trace.setSpan(context.active(), this.runRootSpan),
            stopAdapters,
          );
        } else {
          await stopAdapters();
        }
      }
      // Close the playback sink after adapters are stopped (no more chunks).
      if (this.audioPlaybackSink) {
        await this.audioPlaybackSink.close().catch(() => {
          // Best-effort — playback drain errors must not mask the scenario result.
        });
        this.audioPlaybackSink = null;
      }
      // End the run-level root span exactly once, AFTER the last turn span and
      // after the STT back-fill has hung its span under it, on every completion
      // path (success / failure / error / abort — finally always runs). The
      // undefined-guard makes a second end impossible; reset() clears a leftover
      // root from a run that crashed before reaching here.
      if (this.runRootSpan) {
        this.endRunRootSpan(this.runRootSpan, runError);
        this.runRootSpan = undefined;
      }
      // Clean up the subscription when execution is done
      subscription.unsubscribe();
    }
  }

  /**
   * Tear down the run-level root span without ever propagating out of
   * {@link execute}'s `finally`.
   *
   * WHY guarded: this runs in the `finally`, where a throw REPLACES the run's
   * genuine error on its way out — exactly the regression that surfaced a real
   * failure as `this.runRootSpan.setStatus is not a function`. Two independent
   * risks are contained:
   *  - a tracer whose spans do not implement the full OTel `Span` (test doubles
   *    and partial impls may omit `setStatus` / `end`) — feature-detected here,
   *    matching the `typeof … === "function"` guard in `tracing/setup.ts`;
   *  - a real span whose `SpanProcessor.onEnd` throws from `end()` — contained
   *    by the try/catch, mirroring `voiceSpan`'s `endGuarded`.
   * Either way we log WARN rather than swallow silently, and the run's own
   * outcome propagates unchanged.
   */
  private endRunRootSpan(span: Span, runError: unknown): void {
    try {
      if (runError && typeof span.setStatus === "function") {
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: String(runError),
        });
      }
      if (typeof span.end === "function") {
        span.end();
      }
    } catch (teardownErr) {
      this.logger.warn(
        `[${this.config.id}] run-root span teardown failed; dropping it so ` +
          `the run's own outcome propagates unchanged`,
        teardownErr,
      );
    }
  }

  /**
   * Transcribe any recording segment that lacks a transcript, using the per-run
   * resolved STT provider — so the committed manifest reads as a conversation
   * even on transports that carry no transcript (Pipecat / Twilio Media
   * Streams). The judge already gets transcribed text via its own STT pre-pass
   * ({@link prepareJudgeInput}); this back-fills the SEGMENTS (the manifest).
   *
   * Best-effort and bounded: STT failures leave the segment transcript unset
   * (manifest stays `null` for that turn) rather than failing the run — mirrors
   * the judge pre-pass's degrade-gracefully contract. A segment whose transcript
   * was marked {@link AudioSegment.transcriptTruncated} is RE-transcribed from
   * the recorded bytes (what actually played), since the chunk-level transcript
   * reflected the agent's intended — not cut-off — reply.
   */
  private async backfillSegmentTranscripts(): Promise<void> {
    const recording = this.voiceRecording;
    const stt = this.voiceConfig?.stt;
    if (!recording || !stt) return;
    const targets = recording.segments.filter(
      (s) =>
        s.audio.length > 0 &&
        (s.transcriptTruncated || !s.transcript || s.transcript.trim() === ""),
    );
    if (targets.length === 0) return;
    // voice.stt.backfill — a per-RUN batch span parenting one
    // voice.stt.transcribe child per segment (#776). TS transcribes per-run in
    // this finally (no per-turn STT, unlike Python's _ensure_transcript). It is
    // parented under the run-level root span so the back-fill lands on the
    // run's single trace instead of forming a third orphan trace of its own —
    // voiceSpan reads context.active() for its parent, so we make the run root
    // the active span here. Python's mirror is per-turn under voice.turn; the
    // shared voice.stt.transcribe span carries the same attributes at each
    // language's position, disambiguated by voice.stt.scope.
    //
    // Correlation attrs mirror the run root (scenario.run_id / thread_id /
    // origin) so the batch is attributable to the run in the dashboard even if
    // it ever runs without an active run root to nest under.
    const runBackfill = () =>
      voiceSpan(
        "voice.stt.backfill",
        {
          "voice.stt.scope": "run",
          "voice.stt.segment_count": targets.length,
          "langwatch.origin": "simulation",
          "scenario.run_id": this.scenarioRunId ?? "",
          [attributes.ATTR_LANGWATCH_THREAD_ID]: this.state.threadId,
        },
        async () => {
          await Promise.all(
            targets.map((seg) => this.transcribeSegment(seg, stt)),
          );
        },
      );
    if (this.runRootSpan) {
      await context.with(
        trace.setSpan(context.active(), this.runRootSpan),
        runBackfill,
      );
    } else {
      await runBackfill();
    }
  }

  /**
   * Back-fill ONE segment's transcript under a `voice.stt.transcribe` span
   * (attribute-parity with Python's per-turn span; #776).
   *
   * The per-segment try/catch is LOAD-BEARING for finally-safety, not just
   * best-effort transcripts: it keeps a provider failure from rejecting the
   * batch's `Promise.all`, which would re-throw out of
   * `backfillSegmentTranscripts` in `execute()`'s `finally` and MASK the
   * scenario result / primary exception. Do not remove it.
   */
  private async transcribeSegment(
    seg: AudioSegment,
    stt: ResolvedVoiceConfig["stt"],
  ): Promise<void> {
    try {
      await voiceSpan(
        "voice.stt.transcribe",
        {
          "voice.stt.scope": "run",
          "voice.stt.speaker": seg.speaker,
          "voice.stt.audio_bytes": seg.audio.length,
        },
        async (span) => {
          const chunk = new AudioChunk({ data: seg.audio });
          let text: string;
          try {
            text = (await stt.transcribe(chunk)).trim();
          } catch (err) {
            // Sanitize BEFORE the span records it: provider SDK errors
            // (OpenAI/ElevenLabs) can embed the raw response body — and a key
            // fragment on a 401 — in `.message`, which `voiceSpan`'s
            // `recordException` would EXPORT to telemetry. Log the detail
            // locally at debug (non-exported); surface a minimal,
            // provider-agnostic error so the span still marks ERROR without
            // leaking (mirrors `ElevenLabsSTTProvider` in voice/stt).
            this.logger.debug(
              `voice: STT provider error on a ${seg.speaker} segment`,
              err,
            );
            throw new Error(
              `STT provider failed: ${(err as Error)?.constructor?.name ?? "Error"}`,
            );
          }
          if (text) {
            seg.transcript = text;
            span.setAttribute("voice.stt.transcript_chars", text.length);
          }
        },
      );
    } catch (err) {
      this.logger.warn(
        `voice: STT back-fill failed for a ${seg.speaker} segment; ` +
          `manifest transcript left unset (${(err as Error).message})`,
      );
    }
  }

  /**
   * Executes a single agent interaction in the scenario.
   *
   * This method is for manual step-by-step execution of the scenario, where each call
   * represents one agent taking their turn. This is different from script steps (like
   * `user()`, `agent()`, `proceed()`, etc.) which are functions in the scenario script.
   *
   * Each call to this method will:
   * - Progress to the next turn if needed
   * - Find the next agent that should act
   * - Execute that agent's response
   * - Set the result if the scenario concludes
   *
   * Note: This method is primarily for debugging or custom execution flows. Most users
   * will use `execute()` to run the entire scenario automatically.
   *
   * After calling this method, check `this.result` to see if the scenario has concluded.
   *
   * @example
   * ```typescript
   * const execution = new ScenarioExecution(config, script);
   *
   * // Execute one agent interaction at a time
   * await execution.step();
   * if (execution.result) {
   *   console.log('Scenario finished:', execution.result.success);
   * }
   * ```
   */
  async step(): Promise<void> {
    await this._step();
  }

  private async _step(
    goToNextTurn: boolean = true,
    onTurn?: (state: ScenarioExecutionStateLike) => void | Promise<void>
  ): Promise<void> {
    this.logger.debug(`[${this.config.id}] _step called`, {
      goToNextTurn,
      pendingRoles: this.pendingRolesOnTurn,
      currentTurn: this.state.currentTurn,
    });

    if (this.pendingRolesOnTurn.length === 0) {
      if (!goToNextTurn) {
        this.logger.debug(
          `[${this.config.id}] No pending roles, not advancing turn`
        );
        return;
      }

      this.newTurn();

      if (onTurn) await onTurn(this.state);

      if (this.state.currentTurn >= this.config.maxTurns) {
        this.logger.debug(
          `[${this.config.id}] Reached max turns: ${this.state.currentTurn}`
        );
        this.reachedMaxTurns();
        return;
      }
    }

    const currentRole = this.pendingRolesOnTurn[0];
    const next = this.findNextAgentForRole(currentRole);
    if (!next) {
      this.logger.debug(
        `[${this.config.id}] No agent for role ${currentRole}, removing role`
      );
      this.removePendingRole(currentRole);
      return this._step(goToNextTurn, onTurn);
    }

    const { index, agent: nextAgent } = next;
    this.logger.debug(`[${this.config.id}] Calling agent`, {
      role: currentRole,
      agentIdx: index,
      agentName: nextAgent.name ?? nextAgent.constructor.name,
    });

    this.removePendingAgent(nextAgent);

    await this.callAgent(index, currentRole);
  }

  /**
   * Calls a specific agent to generate a response or make a decision.
   *
   * This method is the core of agent interaction. It prepares the agent's input
   * by combining the conversation history with any pending messages that have been
   * broadcast to this agent, then calls the agent and processes its response.
   *
   * The agent input includes:
   * - Full conversation history (this.state.messages)
   * - New messages that have been broadcast to this agent (this.pendingMessages.get(idx))
   * - The role the agent is being asked to play
   * - Whether this is a judgment request (for judge agents)
   * - Current scenario state and configuration
   *
   * After the agent responds:
   * - Performance timing is recorded
   * - Pending messages for this agent are cleared (they've been processed)
   * - If the agent returns a ScenarioResult, it's set on this.result
   * - Otherwise, the agent's messages are added to the conversation and broadcast
   *
   * @param idx - The index of the agent in the agents array
   * @param role - The role the agent is being asked to play (USER, AGENT, or JUDGE)
   * @param judgmentRequest - Whether this is a judgment request (for judge agents)
   * @throws Error if the agent call fails
   */
  private async callAgent(
    idx: number,
    role: AgentRole,
    judgmentRequest?: JudgmentRequest
  ): Promise<void> {
    const agent = this.agents[idx];
    const agentName = agent.name ?? agent.constructor.name;

    this.logger.debug(`[${this.config.id}] callAgent started`, {
      agentIdx: idx,
      role,
      judgmentRequest,
      agentName,
      pendingMessagesCount: this.pendingMessages.get(idx)?.length ?? 0,
    });

    const abortSignal = runAbortSignal();
    abortSignal?.throwIfAborted();

    const startTime = Date.now();

    // Create agent span as child of the turn span
    // Following OpenTelemetry docs: create context with parent span right before creating child
    const agentContext = this.currentTurnSpan
      ? trace.setSpan(context.active(), this.currentTurnSpan)
      : context.active();

    const agentSpanName = `${
      agentName !== Object.prototype.constructor.name
        ? agent.constructor.name
        : "Agent"
    }.call`;

    try {
      // Wrap in context.with() so that context.active() returns the turn span
      // context for ALL async continuations, including those created internally
      // by the Vercel AI SDK. Without this, detached spans lose their parent.
      await context.with(agentContext, () =>
        this.tracer.withActiveSpan(
          agentSpanName,
          {
            attributes: {
              [attributes.ATTR_LANGWATCH_THREAD_ID]: this.state.threadId,
              "scenario.role": role,
            },
          },
          agentContext,
          async (agentSpan) => {
          agentSpan.setType("agent");

          // Set input for the span
          agentSpan.setInput("chat_messages", this.state.messages);

          // Built inside the agent-call span so the injected traceparent
          // carries this turn's trace id — the same id stamped below on the
          // messages this call produces. HTTP adapters spread
          // propagationHeaders onto their outgoing requests so the remote
          // agent's spans join the turn's trace.
          const agentInput: AgentInput = {
            threadId: this.state.threadId,
            messages: this.state.messages,
            newMessages: this.pendingMessages.get(idx) ?? [],
            requestedRole: role,
            judgmentRequest: judgmentRequest,
            propagationHeaders: buildPropagationHeaders(),
            abortSignal,
            scenarioState: this.state,
            scenarioConfig: this.config,
          };

          const agentResponse = await agent.call(agentInput);
          abortSignal?.throwIfAborted();
          const endTime = Date.now();
          const duration = endTime - startTime;

          this.logger.debug(`[${this.config.id}] Agent responded`, {
            agentIdx: idx,
            duration,
            responseType: typeof agentResponse,
            isScenarioResult:
              agentResponse &&
              typeof agentResponse === "object" &&
              "success" in agentResponse,
          });

          this.addAgentTime(idx, duration);
          this.pendingMessages.delete(idx);

          if (
            agentResponse &&
            typeof agentResponse === "object" &&
            "success" in agentResponse
          ) {
            this.logger.debug(
              `[${this.config.id}] Agent returned ScenarioResult`,
              {
                success: (agentResponse as { success: boolean }).success,
              }
            );
            // JudgeResult is automatically augmented with messages by setResult
            this.setResult(agentResponse);
            return;
          }

          const messages = convertAgentReturnTypesToMessages(
            agentResponse,
            role === AgentRole.USER ? "user" : "assistant"
          );

          // Set output for the span
          if (messages.length > 0) {
            agentSpan.setOutput("chat_messages", messages);
          }

          // Set metrics if available (would need to be extracted from agent response)
          const metrics: Record<string, number> = {
            duration: endTime - startTime,
          };

          // Add token usage if available from agent response
          if (agentResponse && typeof agentResponse === "object") {
            const usage = (
              agentResponse as {
                usage?: {
                  prompt_tokens?: number;
                  completion_tokens?: number;
                  total_tokens?: number;
                };
              }
            ).usage;
            if (usage) {
              if (usage.prompt_tokens !== undefined)
                metrics.promptTokens = usage.prompt_tokens;
              if (usage.completion_tokens !== undefined)
                metrics.completionTokens = usage.completion_tokens;
              if (usage.total_tokens !== undefined)
                metrics.totalTokens = usage.total_tokens;
            }
          }

          agentSpan.setMetrics(metrics);

          // Voice bridge (issue #705): a user-simulator turn generated inside
          // the `proceed()` loop returns TEXT; a voice agent under test needs
          // AUDIO or it never commits the turn (`receiveAudio` times out). TTS
          // the generated text into audio here — parity with the scripted
          // `user("text")` path's voiceify — so every `proceed()` user turn
          // re-engages the agent. No-op for text-only runs and non-user turns.
          const outgoing = await this.voiceifyGeneratedUserTurn(
            messages,
            idx,
            role,
          );

          // Add traceId to each message for proper correlation
          const traceId = agentSpan.spanContext().traceId.toString();

          for (const message of outgoing) {
            this.state.addMessage({
              ...message,
              traceId: ownTraceId(message) ?? traceId,
            });
            this.broadcastMessage(message, idx);
          }

          // Voice path: if a non-blocking agent turn is in flight when the
          // user-sim produces audio (e.g. via the script-level `agent({ wait:
          // false }) + user()` barge-in pattern), fire the interrupt so the
          // new audio lands mid-response. The proceed-loop path fires via
          // maybeScheduleInterruptedAgentTurn (inline, before `_step`); this
          // guard handles explicit `agent(wait:false)` script steps.
          if (role === AgentRole.USER && outgoing.length > 0) {
            const pendingTask = this.pendingAgentTask;
            if (pendingTask && !pendingTask.done) {
              this.settleCutIn(await this.fireUserInterrupt(outgoing[outgoing.length - 1]));
            }
          }
        }
        )
      );
    } catch (error) {
      throw new Error(`[${agentName}] ${error}`, { cause: error });
    }
  }

  /**
   * Adds a message to the conversation history.
   *
   * This method is part of the ScenarioExecutionLike interface used by script steps.
   * It automatically routes the message to the appropriate agent based on the message role:
   * - "user" messages are routed to USER role agents
   * - "assistant" messages are routed to AGENT role agents
   * - Other message types are added directly to the conversation
   *
   * @param message - The ModelMessage to add to the conversation
   *
   * @example
   * ```typescript
   * await execution.message({
   *   role: "user",
   *   content: "Hello, how are you?"
   * });
   * ```
   */
  async message(message: ModelMessage): Promise<void> {
    if (message.role === "user") {
      await this.scriptCallAgent(AgentRole.USER, message);
    } else if (message.role === "assistant") {
      await this.scriptCallAgent(AgentRole.AGENT, message);
    } else {
      this.state.addMessage(message);
      this.broadcastMessage(message);
    }
  }

  /**
   * Executes a user turn in the conversation.
   *
   * If content is provided, it's used directly as the user's message. If not provided,
   * the user simulator agent is called to generate an appropriate response based on
   * the current conversation context.
   *
   * This method is part of the ScenarioExecutionLike interface used by script steps.
   *
   * @param content - Optional content for the user's message. Can be a string or ModelMessage.
   *                 If not provided, the user simulator agent will generate the content.
   *
   * @example
   * ```typescript
   * // Use provided content
   * await execution.user("What's the weather like?");
   *
   * // Let user simulator generate content
   * await execution.user();
   *
   * // Use a ModelMessage object
   * await execution.user({
   *   role: "user",
   *   content: "Tell me a joke"
   * });
   * ```
   */
  async user(content?: string | ModelMessage): Promise<void> {
    // Voice routing for an explicit, scripted user line (parity with
    // python/scenario/scenario_executor.py:user). Without this, a voice agent
    // under test (OpenAI Realtime, ElevenLabs hosted, Pipecat, …) sees a
    // text-only message when the script emits `scenario.user("...")` and never
    // receives audio — its `call()` then drains a response that was never
    // prompted and times out. Only applies to a plain string; a pre-built
    // ModelMessage (already audio, or a deliberate text turn) passes straight
    // through.
    if (typeof content === "string") {
      const audioMessage = await this.voiceScriptedLine(content);
      if (audioMessage) {
        // Interruption path: when an `agent({ wait: false })` turn is in flight,
        // THIS user() call IS the barge-in. `agent({wait:false}) + user("...")`
        // reads as "agent starts replying; user interrupts" — no sleep needed.
        if (await this.maybeFireUserInterrupt(audioMessage)) return;
        await this.scriptCallAgent(AgentRole.USER, audioMessage);
        return;
      }
    }
    if (typeof content === "object" && hasAudio(content)) {
      await this.playRecordedTurn(content);
      return;
    }
    // Default: text path (or a pre-built ModelMessage / generated turn).
    await this.scriptCallAgent(AgentRole.USER, content);
  }

  /**
   * Take a message with sound as the user's turn. The sound is the whole turn, so
   * this also works in a scenario without a user simulator. During an
   * `agent({ wait: false })` turn it is the barge-in, as a scripted line is.
   */
  private async playRecordedTurn(message: ModelMessage): Promise<void> {
    if (await this.maybeFireUserInterrupt(message)) return;
    if (this.agents.some(({ role }) => role === AgentRole.USER)) {
      await this.scriptCallAgent(AgentRole.USER, message);
      return;
    }
    this.state.addMessage(message);
    this.broadcastMessage(message);
  }

  /**
   * Turn a scripted user line into sound, or return `null` when no user agent
   * in the scenario can speak it.
   *
   * @internal Also used by the `interrupt()` script step.
   */
  async voiceScriptedLine(content: string): Promise<ModelMessage | null> {
    // (1) Realtime USER agent (e.g. OpenAI Realtime, role=USER) → speak the
    //     scripted line on the realtime session AND drain the spoken audio
    //     the model synthesizes for it (#705). The realtime model generates
    //     the voice natively (no TTS, §7.2); we capture that real audio and
    //     route it — as an AUDIO ModelMessage carrying the model's spoken
    //     transcript — to the agent under test (e.g. hosted ElevenLabs).
    //
    //     Why an audio message and not the old text-only record: the agent
    //     under test's voice adapter only "hears" a turn that carries audio
    //     (defaultVoiceCall extracts audio from the incoming message). The
    //     hosted EL transport additionally commits the turn from the chunk's
    //     transcript (turnCommitMode:"text"). Recording text alone left EL
    //     with nothing to commit, so its next agent() drained an unprompted
    //     response and timed out (#638). Speaking + bridging the audio is the
    //     realtime→realtime path "through the scenario API as is".
    const realtimeUser = this.findRealtimeUserAgent();
    if (realtimeUser) {
      const spoken = await realtimeUser.speakUserTurn(content);
      const audioMessage = createAudioMessage(
        new AudioChunk({
          data: spoken.data,
          transcript: spoken.transcript ?? content,
        }),
        "user",
      );
      return audioMessage;
    }
    // (2) Voice-capable user simulator → TTS the scripted text so the agent
    //     under test receives AUDIO. Route the resulting audio ModelMessage
    //     through the normal scriptCallAgent path (add + broadcast).
    const sim = this.findVoiceUserSim();
    if (sim) return sim.voiceifyText(content, this.config.voice);
    return null;
  }

  /**
   * Let people talk to the agent and to each other.
   *
   * @internal Used by `users()`.
   */
  async peopleTalk(lines: PersonLine[]): Promise<void> {
    const [adapter] = this.voiceAdapters;
    if (adapter && this.unheardBy(adapter).length > 0) throw new Error(UNHEARD_WORDS);
    await this.message(await this.voicePeople(lines));
  }

  /** What people said that the agent did not get yet. */
  private unheardBy(adapter: VoiceAgentAdapter): ModelMessage[] {
    const queue = this.pendingMessages.get(this.agents.indexOf(adapter)) ?? [];
    return queue.filter(({ role }) => role === "user");
  }

  /**
   * One message for a stretch of talk between several people, each with the
   * voice of the user simulator of that name, or with a sound of their own.
   *
   * @internal Used by `users()` and `interrupt({ user })`.
   */
  async voicePeople(lines: (PersonLine & { sound?: AudioChunk })[]): Promise<ModelMessage> {
    const cast = lines.map((line) => ({ ...line, person: this.findPerson(line.user) }));
    if (this.voiceAdapters.length === 0) {
      const content = lines.map(({ user, says }) => `${user}: ${says}`).join("\n");
      return { role: "user", content };
    }
    const voiced = await Promise.all(
      cast.map(async ({ user, says, after, person, sound }): Promise<VoicedLine> => {
        if (sound) return { user, after, audio: sound };
        const message = await person.voiceifyText?.(says, this.config.voice);
        const audio = message && extractAudio(message);
        if (!audio) {
          throw new Error(
            `"${user}" has no voice. Give the user simulator a \`voice\`, such as "openai/marin".`,
          );
        }
        return { user, after, audio: new AudioChunk({ data: audio.data, transcript: says }) };
      }),
    );
    return groupMessage(layOut(voiced));
  }

  private findPerson(name: string): AgentAdapter & Partial<VoiceUserSimulator> {
    const people = this.agents.filter(({ role }) => role === AgentRole.USER);
    const person = people.find((agent) => resolveAgentName(agent) === name);
    if (person) return person;
    const names = people.map((agent) => `"${resolveAgentName(agent)}"`).join(", ");
    throw new Error(
      `No user simulator is named "${name}". The scenario has: ${names || "none"}. ` +
        "Name one with userSimulatorAgent({ name }).",
    );
  }

  /**
   * Hear whether the agent speaks after what was said last, and check it.
   *
   * @internal Used by `answer()` and `noAnswer()`.
   */
  async checkAnswer({
    expects,
    seconds,
  }: Pick<CallCheck, "expects"> & { seconds?: number }): Promise<void> {
    const [adapter, another] = this.voiceAdapters.filter(
      ({ role }) => role === AgentRole.AGENT,
    );
    if (!adapter || another) {
      throw new Error("answer() and noAnswer() need exactly one voice agent in the scenario");
    }
    const [unheard, more] = this.unheardBy(adapter);
    if (more) throw new Error(UNHEARD_WORDS);
    if (unheard && !extractAudio(unheard)?.data.length) {
      throw new Error(
        "The last user turn has no sound, so a voice agent cannot hear it. " +
          "Give the user simulator a `voice`.",
      );
    }
    if (unheard && unheard !== this.pendingMessages.get(this.agents.indexOf(adapter))?.at(-1)) {
      throw new Error(
        "A voice agent gets only the last message, and here that is not what people said. " +
          "Put answer() or noAnswer() right after the user turn.",
      );
    }
    const lastSaid = this.state.messages.findLast(({ role }) => role === "user");
    if (lastSaid && lastSaid === this.checkedTurn) {
      throw new Error(
        "Nothing was said since the last answer() or noAnswer(). Use one step for each user " +
          "turn, with a longer time if it has to listen longer.",
      );
    }
    const check = { expects, seconds: seconds ?? adapter.responseTimeout };
    const reaction = await this.reactionOf(adapter, {
      ...check,
      secondsAfterHum: seconds ?? ANSWER_AFTER_HUM_SECONDS,
    });
    this.checkedTurn = lastSaid;
    const criterion = checkReaction({ check, reaction, said: wordsOf(lastSaid) });
    const isMet = criterion.status === "passed";
    this.checkpointResults.push({
      metCriteria: isMet ? [criterion.criterion] : [],
      unmetCriteria: isMet ? [] : [criterion.criterion],
      criteria: [criterion],
    });
    this.state.addMessage(callNote(criterion.reasoning));
  }

  private async reactionOf(
    adapter: VoiceAgentAdapter,
    { expects, seconds, secondsAfterHum }: CallCheck & Pick<Listening, "secondsAfterHum">,
  ): Promise<CallReaction> {
    const { cutInAnswer } = this;
    this.cutInAnswer = undefined;
    // The answer to a cut-in can be part of the turn that was cut into.
    const playback = agentPlayback(adapter);
    if (cutInAnswer && cutInAnswer === this.state.messages.at(-1)) {
      return { spoke: true, spokeAfter: playback.restAfter };
    }
    if (expects === "silence" && !adapter.hearsWhileTalking) {
      throw new UnsupportedCapabilityError(
        adapter.constructor.name,
        "hears_while_talking",
        "noAnswer() tests whether the agent stays silent by itself, but this " +
          "adapter asks for a reply after each turn.",
      );
    }
    const { responseTimeout } = adapter;
    playback.isKnown = playback.timedOut = false;
    if (adapter.hearsWhileTalking) playback.listening = { seconds, secondsAfterHum };
    else adapter.responseTimeout = seconds;
    try {
      await this.scriptCallAgent(AgentRole.AGENT);
    } catch (error) {
      if (!playback.timedOut) throw error;
      this.clearAdapterPendingMessages(adapter);
      return { spoke: false, leftCall: adapter.agentHungUp };
    } finally {
      playback.listening = undefined;
      adapter.responseTimeout = responseTimeout;
    }
    if (!playback.isKnown) {
      throw new Error(
        `${adapter.constructor.name} replaces call(), so answer() and noAnswer() cannot tell ` +
          "when it speaks. Let it use the call() of VoiceAgentAdapter.",
      );
    }
    const { spokeAfter } = playback;
    return { spoke: spokeAfter !== undefined, spokeAfter, leftCall: adapter.agentHungUp };
  }

  /**
   * Start an agent turn in the background that stays open until its sound has
   * played, so {@link talkOverAgent} can speak over it.
   *
   * @internal Used by `interrupt({ cancel: false })`.
   */
  async agentHeldOpen(): Promise<void> {
    const adapter = this.findVoiceAgentAdapter();
    if (!adapter) throw new Error("interrupt({ cancel: false }) needs a voice agent");
    const running = this.pendingAgentTask;
    if (running && !running.done) {
      // Let it end first, so it does not write to a finished run.
      await running.promise;
      this.pendingAgentTask = null;
      throw new Error(
        "interrupt({ cancel: false }) starts the agent's turn itself, but one is " +
          "already running. Leave out the agent({ wait: false }) step before it.",
      );
    }
    const playback = agentPlayback(adapter);
    playback.holdTurnOpen = true;
    this.pendingAgentTask = makeTaskEntry(() =>
      this.scriptCallAgent(AgentRole.AGENT).finally(() => {
        playback.holdTurnOpen = false;
      }),
    );
  }

  /**
   * Send the caller's sound while the agent talks, without cancelling the
   * reply. Throws when the agent already finished, because then nothing was
   * interrupted and the test would prove nothing.
   *
   * @internal Used by `interrupt({ cancel: false })`.
   */
  async talkOverAgent(voicedMessage: ModelMessage): Promise<void> {
    const pending = this.pendingAgentTask;
    if (!pending || pending.done) {
      this.pendingAgentTask = null;
      if (pending?.error) throw pending.error;
      throw new Error(
        "interrupt({ cancel: false }): the agent finished its reply before the " +
          "cut-in. Ask for a longer answer, or lower `after` or `afterWords`.",
      );
    }
    await this.fireUserInterrupt(voicedMessage, { cancel: false });
    this.state.addMessage(voicedMessage);
    this.broadcastMessage(voicedMessage);
    // The agent heard it already. Left in its queue, the next agent() step
    // would play it to the agent a second time.
    const adapter = this.findVoiceAgentAdapter();
    if (!adapter) return;
    this.clearAdapterPendingMessages(adapter);
    if (agentPlayback(adapter).hasRest) {
      await this.scriptCallAgent(AgentRole.AGENT);
      this.cutInAnswer = this.state.messages.at(-1);
    }
  }

  /**
   * If a non-blocking agent turn is in flight ({@link pendingAgentTask} set and
   * unsettled), fire the barge-in for `voicedMessage` and return `true`
   * (the caller must NOT then run the normal user turn — the interrupt already
   * delivered the audio). Returns `false` when there is nothing to interrupt.
   *
   * Mirrors the `_pending_agent_task` guard around Python's
   * `_fire_user_interrupt`.
   */
  private async maybeFireUserInterrupt(
    voicedMessage: ModelMessage,
  ): Promise<boolean> {
    const pending = this.pendingAgentTask;
    if (!pending || pending.done) return false;
    this.recordCutIn(voicedMessage, await this.fireUserInterrupt(voicedMessage));
    return true;
  }

  /**
   * Put the cut-in in the conversation, so the judge and the next turns see it.
   */
  private recordCutIn(message: ModelMessage, sent: SentCutIn | null): void {
    this.state.addMessage(message);
    this.broadcastMessage(message);
    this.settleCutIn(sent);
  }

  /**
   * The agent heard it already. When its answer is still to come, the copy in the
   * agent's queue goes now. Otherwise the running turn took the answer, and the
   * copy stays as the question of the next `agent()` step, until the user speaks.
   */
  private settleCutIn(sent: SentCutIn | null): void {
    if (!sent) return;
    if (sent.answerToCome) this.clearAdapterPendingMessages(sent.adapter);
    else this.cutInHeardBy = sent.adapter;
  }

  /**
   * Find a USER-role agent that speaks scripted lines verbatim into a realtime
   * session via `speakUserTurn` (the model synthesizes the voice itself) — the
   * OpenAI Realtime user-simulator path. Duck-typed to avoid coupling the
   * executor to the concrete adapter class.
   */
  private findRealtimeUserAgent(): RealtimeUserAgent | null {
    for (const agent of this.agents) {
      if (agent.role === AgentRole.USER && isRealtimeUserAgent(agent)) {
        return agent;
      }
    }
    return null;
  }

  /**
   * Find a voice-capable user simulator (has a non-empty `voice` and a
   * `voiceifyText` method). Mirrors Python's `_find_user_sim` + the
   * `getattr(sim, "voice", None)` guard. Duck-typed for the same reason.
   */
  private findVoiceUserSim(): VoiceUserSimulator | null {
    for (const agent of this.agents) {
      if (agent.role !== AgentRole.USER) continue;
      if (isVoiceUserSim(agent)) return agent;
    }
    return null;
  }

  /**
   * Voiceify the GENERATED text of a user-simulator turn into audio so a voice
   * agent under test receives audio — not text — during the `proceed()` loop.
   *
   * ## Why this exists (issue #705)
   *
   * Scripted `user("text")` voices correctly because {@link user} intercepts the
   * string and calls `sim.voiceifyText(content)` BEFORE broadcasting. But
   * `proceed(N)` drives the user simulator through {@link callAgent} with no
   * content — the simulator's `call()` returns a plain TEXT message, which is
   * broadcast as text. A {@link VoiceAgentAdapter} (e.g. hosted ElevenLabs) then
   * runs its default `call()`, finds NO audio in the latest message
   * (`extractIncomingAudio` → null), never calls `sendAudio`, and so never
   * commits a user turn — the next agent turn has nothing to answer and
   * `receiveAudio` times out. The result: `proceed(N)` collapses to a single
   * voiced exchange (only the scripted opener), exactly the #705 symptom.
   *
   * This bridges the gap: for each USER-role text message the simulator
   * generated, it synthesizes the equivalent audio message via the SAME
   * `voiceifyText` pipeline the scripted path uses, so the broadcast carries
   * audio and every `proceed()` user turn re-engages the agent. It is a no-op
   * (returns the input array unchanged) when:
   *   - the turn was not the USER role, or
   *   - no {@link VoiceAgentAdapter} participates (text-only run), or
   *   - the producing agent is not a voice-capable user simulator, or
   *   - the message already carries audio (scripted/realtime turns) or is empty.
   *
   * Mirrors the scripted-content voiceify branch of {@link user} (lines ~1128).
   * Python parity (`scenario_executor.py:_call_agent`) is a follow-up.
   *
   * @param messages - Messages the agent at `idx` produced for `role`.
   * @param idx - Index of the producing agent in {@link agents}.
   * @param role - The role the agent was called for.
   * @returns The messages to add/broadcast — voiced where applicable.
   * @throws {Error} ({@link USER_TURN_NO_AUDIO_FOR_VOICE_AUT}, the fail-closed
   *   invariant) when the FINAL (post-voiceify) user turn for a voice agent under
   *   test carries no content. See {@link USER_TURN_NO_AUDIO_FOR_VOICE_AUT} for the
   *   full rationale.
   */
  private async voiceifyGeneratedUserTurn(
    messages: ModelMessage[],
    idx: number,
    role: AgentRole,
  ): Promise<ModelMessage[]> {
    if (role !== AgentRole.USER || messages.length === 0) return messages;
    if (this.findVoiceAgentAdapter() === null) return messages;
    const producer = this.agents[idx];

    // Voice-capable user simulator → TTS each generated TEXT turn into audio
    // (parity with the scripted user("text") path) so the agent under test
    // receives audio it can hear. A realtime user / any other producer is left
    // unchanged here — its own call() is responsible for returning audio. The
    // audio-presence invariant below is what makes leaving them unchanged safe.
    let outgoing = messages;
    if (producer && isVoiceUserSim(producer)) {
      const voiced: ModelMessage[] = [];
      for (const message of messages) {
        // Already audio (defensive — generated user-sim turns are text) → pass
        // through untouched so we never double-encode.
        if (messageHasAudio(message)) {
          voiced.push(message);
          continue;
        }
        const text =
          typeof message.content === "string"
            ? message.content
            : extractTranscript(message);
        if (!text) {
          voiced.push(message);
          continue;
        }
        voiced.push(await producer.voiceifyText(text, this.config.voice));
      }
      outgoing = voiced;
    }

    // Fail-closed invariant: a USER turn for a voice agent under test MUST carry
    // REAL content (audio bytes the AUT can hear, or a transcript for a text-commit
    // adapter); the why is on USER_TURN_NO_AUDIO_FOR_VOICE_AUT.
    // LOAD-BEARING ORDER: this runs AFTER the voiceify/TTS step, on the FINAL
    // outgoing turn, so a legitimate voice-user-sim TEXT turn (text is PRE-TTS) is
    // allowed through ONCE voiced, while a realtime adapter that returns text, or
    // any producer that yields a CONTENT-LESS user turn, fails loud.
    // NB: test real content, not `messageHasAudio`: a ZERO-byte audio part still
    // "has audio" (extractAudio is non-null), so an empty-audio #708-flake turn
    // would sail through and feed the AUT silence (a receiveAudio-timeout hang).
    const carriesContent = outgoing.some((message) => {
      const audio = extractAudio(message);
      return (
        !!audio && (audio.data.length > 0 || (audio.transcript?.length ?? 0) > 0)
      );
    });
    if (!carriesContent) {
      throw new Error(USER_TURN_NO_AUDIO_FOR_VOICE_AUT);
    }
    return outgoing;
  }

  /**
   * Executes an agent turn in the conversation.
   *
   * If content is provided, it's used directly as the agent's response. If not provided,
   * the agent under test is called to generate a response based on the current conversation
   * context and any pending messages.
   *
   * This method is part of the ScenarioExecutionLike interface used by script steps.
   *
   * @param content - Optional content for the agent's response. Can be a string or ModelMessage.
   *                 If not provided, the agent under test will generate the response.
   *
   * @example
   * ```typescript
   * // Let agent generate response
   * await execution.agent();
   *
   * // Use provided content
   * await execution.agent("The weather is sunny today!");
   *
   * // Use a ModelMessage object
   * await execution.agent({
   *   role: "assistant",
   *   content: "I'm here to help you with weather information."
   * });
   * ```
   */
  async agent(content?: string | ModelMessage): Promise<void> {
    const { cutInAnswer } = this;
    this.cutInAnswer = undefined;
    const answered = cutInAnswer && cutInAnswer === this.state.messages.at(-1);
    if (answered && content === undefined) return;
    await this.scriptCallAgent(AgentRole.AGENT, content);
  }

  /**
   * Fire an agent turn WITHOUT awaiting it (PRD §4.4 `agent({ wait: false })`).
   * The in-flight promise is recorded on {@link pendingAgentTask} so the next
   * {@link user} call can detect it and fire a mid-stream barge-in. Mirrors
   * Python's `agent(wait=False)` setting `_pending_agent_task`.
   *
   * Errors from the background turn are swallowed here (they surface via the
   * recorded segments / the recovery turn) — exactly as the previous
   * `void executor.agent().catch()` call sites did.
   */
  agentNonBlocking(content?: string | ModelMessage): void {
    this.pendingAgentTask = makeTaskEntry(() =>
      this.scriptCallAgent(AgentRole.AGENT, content),
    );
  }

  /**
   * Invokes the judge agent to evaluate the current state of the conversation.
   *
   * The judge agent analyzes the conversation history and determines whether the
   * scenario criteria have been met. This can result in either:
   * - A final scenario result (success/failure) if the judge makes a decision
   * - Null if the judge needs more information or conversation to continue
   *
   * This method is part of the ScenarioExecutionLike interface used by script steps.
   *
   * @param options - Optional options with inline criteria to evaluate as a checkpoint.
   * @returns A promise that resolves with:
   *   - ScenarioResult if the judge makes a final decision, or
   *   - Null if the conversation should continue
   *
   * @example
   * ```typescript
   * // Let judge evaluate with its configured criteria
   * const result = await execution.judge();
   *
   * // Evaluate inline criteria as a checkpoint
   * const result = await execution.judge({ criteria: ["Agent responded helpfully"] });
   *
   * // Provide additional context for tool-call-heavy conversations
   * const result = await execution.judge({
   *   criteria: ["Agent installed the dependency"],
   *   additionalContext: "The agent ran `npm install -g git-orchard` which exited 0.",
   * });
   * ```
   */
  async judge(options?: {
    criteria?: string[];
    additionalContext?: string;
    /** @deprecated Use `additionalContext` instead. */
    context?: string;
  }): Promise<ScenarioResult | null> {
    return await this.scriptCallAgent(
      AgentRole.JUDGE,
      undefined,
      { criteria: options?.criteria, additionalContext: options?.additionalContext ?? options?.context }
    );
  }

  /**
   * Lets the scenario proceed automatically for a specified number of turns.
   *
   * This method is a script step that simulates natural conversation flow by allowing
   * agents to interact automatically without explicit script steps. It can trigger
   * multiple agent interactions across multiple turns, making it useful for testing
   * scenarios where you want to see how agents behave in extended conversations.
   *
   * Unlike other script steps that typically trigger one agent interaction each,
   * this step can trigger many agent interactions depending on the number of turns
   * and the agents' behavior.
   *
   * The method will continue until:
   * - The specified number of turns is reached
   * - A final scenario result is determined
   * - The maximum turns limit is reached
   *
   * @param turns - The number of turns to proceed. If undefined, runs until a conclusion
   *               or max turns is reached
   * @param onTurn - Optional callback executed at the end of each turn. Receives the
   *                current execution state
   * @param onStep - Optional callback executed after each agent interaction. Receives
   *                the current execution state
   * @returns A promise that resolves with:
   *   - ScenarioResult if a conclusion is reached during the proceeding, or
   *   - Null if the specified turns complete without conclusion
   *
   * @example
   * ```typescript
   * // Proceed for 5 turns
   * const result = await execution.proceed(5);
   *
   * // Proceed until conclusion with callbacks
   * const result = await execution.proceed(
   *   undefined,
   *   (state) => console.log(`Turn ${state.currentTurn} completed`),
   *   (state) => console.log(`Agent interaction completed, ${state.messages.length} messages`)
   * );
   * ```
   */
  async proceed(
    turns?: number,
    onTurn?: (state: ScenarioExecutionStateLike) => void | Promise<void>,
    onStep?: (state: ScenarioExecutionStateLike) => void | Promise<void>
  ): Promise<ScenarioResult | null> {
    this.logger.debug(`[${this.config.id}] proceed called`, {
      turns,
      currentTurn: this.state.currentTurn,
    });

    let initialTurn = this.state.currentTurn;

    while (true) {
      const goToNextTurn =
        turns === void 0 ||
        initialTurn === null ||
        (this.state.currentTurn != null &&
          this.state.currentTurn + 1 < initialTurn + turns);

      // Voice path (PRD §4.4 / §4.2 — Gap #8): BEFORE _step, roll the
      // interruption probability against the upcoming AGENT role. On a hit,
      // the agent turn is dispatched non-blocking and AGENT is popped from
      // pendingRolesOnTurn, so _step advances to USER. The USER turn's audio
      // is then delivered as a real mid-stream barge-in via callAgent's
      // pendingAgentTask check. Mirrors Python's proceed loop calling
      // _maybe_schedule_interrupted_agent_turn() before _step().
      // Text-only runs: maybeScheduleInterruptedAgentTurn bails; the
      // post-step maybeInjectInterruption handles that path.
      await this.maybeScheduleInterruptedAgentTurn();

      await this._step(goToNextTurn, onTurn);

      if (initialTurn === null) initialTurn = this.state.currentTurn;

      if (this.result) {
        return this.result;
      }

      if (onStep) await onStep(this.state);

      // Text-only fallback (Gap #8): for runs without a voice adapter, inject
      // a canned-phrase turn post-step. Voice runs use the pre-step path above
      // (maybeScheduleInterruptedAgentTurn) — this is a no-op for them.
      await this.maybeInjectInterruption();
      if (this.result) {
        return this.result;
      }

      if (!goToNextTurn) {
        return null;
      }
    }
  }

  /**
   * Single override bag for all test-injectable interrupt seams.
   *
   * Consolidates the three formerly scattered `@internal` public fields into
   * one named gateway (issue #575). Tests assign this directly — no
   * `as unknown as` cast needed:
   *
   * ```ts
   * exec.interruptOverrides = { rng: () => 0 };
   * ```
   *
   * Fields:
   * - `rng` — RNG for interruption decisions (defaults to `Math.random`).
   * - `waitForSpeechMs` — per-barge-in wait bound in {@link fireUserInterrupt}
   *   (overrides `DEFAULT_WAIT_FOR_SPEECH_MS`). Same value that the
   *   `interrupt()` step threads through `waitForSpeechTimeout`.
   * - `bargeInDelayMs` — post-speech delay in {@link fireUserInterrupt} (set
   *   by {@link prepareAndFireBargeIn} from `InterruptionConfig.sampleDelay`).
   *
   * @internal
   */
  interruptOverrides?: {
    rng?: () => number;
    waitForSpeechMs?: number;
    bargeInDelayMs?: number;
    /** Test seam: force a specific InterruptionConfig (replaces the removed per-call interruption-injection path). */
    config?: InterruptionConfig;
  };

  /**
   * Effective RNG for interruption decisions.
   *
   * Reads `interruptOverrides.rng` when set; otherwise defaults to
   * `Math.random`. Internal call sites call `this.interruptRng()` — this
   * getter makes the override transparent to those sites.
   *
   * @internal
   */
  private get interruptRng(): () => number {
    return this.interruptOverrides?.rng ?? Math.random;
  }

  /**
   * Optional per-barge-in wait override (ms) for {@link fireUserInterrupt}.
   * Threaded by the `interrupt()` step from `waitForSpeechTimeout` so the
   * step and the executor agree on ONE timeout. Consumed (reset to
   * `undefined`) on each barge-in. See also `interruptOverrides.waitForSpeechMs`.
   *
   * @internal Set by the `interrupt()` script step; consumed by {@link fireUserInterrupt}.
   */
  interruptWaitForSpeechMs?: number;

  /**
   * Optional delay (ms) applied AFTER the agent starts speaking in
   * {@link fireUserInterrupt}. Set by {@link prepareAndFireBargeIn} from
   * `InterruptionConfig.sampleDelay`. Consumed (reset to `undefined`) on each
   * barge-in. See also `interruptOverrides.bargeInDelayMs`.
   *
   * @internal Set by {@link prepareAndFireBargeIn}; consumed by {@link fireUserInterrupt}.
   */
  interruptBargeInDelayMs?: number;

  /**
   * Pre-step voice interruption scheduling (issue #372 proceed-loop fix).
   *
   * Mirrors Python's `_maybe_schedule_interrupted_agent_turn`. If an
   * {@link InterruptionConfig} is active and the NEXT runnable role is AGENT,
   * samples the probability and — on a hit — dispatches the agent turn as a
   * non-blocking background task (setting {@link pendingAgentTask}) then fires
   * the barge-in inline (without waiting for the user-sim's full LLM call).
   *
   * ## Why inline rather than delegating to the USER role in `callAgent`
   *
   * Delegating to USER (`callAgent` line 990-994) requires the user-sim's
   * full `call()` chain: LLM text generation (~1-2 s) + TTS synthesis (~0.5-1 s)
   * ≈ 1.5-3 s. The pipecat bot's audio reply completes in ~1-3 s. The two
   * windows overlap non-deterministically — in practice the bot often finishes
   * before the user-sim, so `pendingAgentTask.done` is already `true` by the
   * time the USER check fires, and the interrupt never happens.
   *
   * Inline firing bypasses the LLM step: pick a phrase → TTS only (~0.5-1 s) →
   * `fireUserInterrupt` (which itself waits for the bot to start speaking before
   * sending audio). TTS alone is reliably faster than the bot's full reply
   * duration, so the interrupt lands while the bot is still streaming.
   *
   * ## delayRange sleep (issue #372 follow-up)
   *
   * After dispatching AGENT non-blocking, the method samples a delay from
   * {@link InterruptionConfig.delayRange} and stores it on
   * {@link interruptBargeInDelayMs}. {@link fireUserInterrupt} applies the
   * sleep AFTER `agentSpeakingEvent` fires — NOT before `voiceifyText` — so:
   *   (a) the delay is measured from when the bot starts speaking (matching the
   *       spec "sleep between speech start and barge-in fire"); and
   *   (b) burst-TTS bots (e.g. pipecat stub) that drain their receive queue
   *       instantly don't drain to completion before the interrupt window opens
   *       (placing the sleep before `voiceifyText` causes `entry.done=true`
   *       for those adapters, silently skipping the barge-in).
   * Without this delay, `fireUserInterrupt` fires on the bot's very first audio
   * chunk — truncating replies to ~110 ms and collapsing multi-turn demos to
   * a 10 s recording. Mirrors the same sleep in the text-only fallback
   * {@link maybeInjectInterruption}. Callers that need fast, deterministic
   * unit tests should set `delayRange: [0, 0]` on their
   * {@link InterruptionConfig}.
   *
   * Returns `true` if an interruption was scheduled and fired (the proceed loop
   * should advance to JUDGE, which runs a non-final check). Returns `false`
   * (no-op) for:
   * - text-only runs (no {@link VoiceAgentAdapter})
   * - no voice-capable user simulator (no `voiceifyText`)
   * - when the next runnable role is not AGENT
   * - when a task is already in-flight
   * - when the RNG roll declines
   */
  private async maybeScheduleInterruptedAgentTurn(): Promise<boolean> {
    const config = this.resolveInterruptionConfig();
    if (!config) return false;
    if (this.findVoiceAgentAdapter() === null) return false;
    const voiceUserSim = this.findVoiceUserSim();
    if (!voiceUserSim) return false;
    const existing = this.pendingAgentTask;
    if (existing && !existing.done) return false;
    if (this.interruptRng() >= config.probability) return false;

    const agentLookup = this.resolveNextAgentForInlineBarge();
    if (!agentLookup) return false;

    this.consumePendingRolesUntilAgent(agentLookup.agent);
    const entry = this.dispatchAgentBackground(agentLookup.idx);
    return this.prepareAndFireBargeIn(config, voiceUserSim, entry);
  }

  /**
   * Verify the bail conditions for an inline barge-in and return the AGENT
   * index + adapter when the pre-conditions are met.
   *
   * Walks `pendingRolesOnTurn` to confirm AGENT is the next runnable role
   * (mirrors Python's `_pending_roles_on_turn` walk). Returns `null` to
   * bail when AGENT is not next.
   *
   * @internal Extracted from {@link maybeScheduleInterruptedAgentTurn}.
   */
  private resolveNextAgentForInlineBarge(): {
    idx: number;
    agent: AgentAdapter;
  } | null {
    // Walk pendingRolesOnTurn to find the next role that will actually run.
    let nextRole: AgentRole | null = null;
    for (const r of this.pendingRolesOnTurn) {
      if (this.findNextAgentForRole(r)) {
        nextRole = r;
        break;
      }
    }
    if (nextRole !== AgentRole.AGENT) return null;

    const next = this.findNextAgentForRole(AgentRole.AGENT);
    if (!next) return null;
    return { idx: next.index, agent: next.agent };
  }

  /**
   * Queue surgery: remove `agent` from `pendingAgentsOnTurn` and consume
   * all roles from `pendingRolesOnTurn` up to and including AGENT so the
   * next `_step` call advances to JUDGE cleanly. Mirrors Python's while-loop
   * in `_maybe_schedule_interrupted_agent_turn`.
   *
   * @internal Extracted from {@link maybeScheduleInterruptedAgentTurn}.
   */
  private consumePendingRolesUntilAgent(agent: AgentAdapter): void {
    this.removePendingAgent(agent);
    while (
      this.pendingRolesOnTurn.length > 0 &&
      this.pendingRolesOnTurn[0] !== AgentRole.AGENT
    ) {
      this.pendingRolesOnTurn.shift();
    }
    if (
      this.pendingRolesOnTurn.length > 0 &&
      this.pendingRolesOnTurn[0] === AgentRole.AGENT
    ) {
      this.pendingRolesOnTurn.shift();
    }
  }

  /**
   * Dispatch the agent at `idx` as a non-blocking background task, record it
   * on `pendingAgentTask`, and return the entry so the caller can poll
   * `entry.done` before firing the barge-in.
   *
   * Uses `callAgent` directly (NOT `agentNonBlocking` / `scriptCallAgent`)
   * because the role has already been popped from `pendingRolesOnTurn` by
   * {@link consumePendingRolesUntilAgent}; `scriptCallAgent` would try a new
   * turn. Mirrors Python's
   * `asyncio.create_task(self._call_agent(idx, role=AGENT))`.
   *
   * @internal Extracted from {@link maybeScheduleInterruptedAgentTurn}.
   */
  private dispatchAgentBackground(idx: number): AgentTaskEntry {
    const entry = makeTaskEntry(() => this.callAgent(idx, AgentRole.AGENT));
    this.pendingAgentTask = entry;
    return entry;
  }

  /**
   * Sample the barge-in delay, TTS the interrupt phrase, fire the inline
   * barge-in, and record the user message in the conversation.
   *
   * Returns `true` in all cases (AGENT was dispatched; barge-in either fired
   * or was skipped because the bot finished first / TTS failed).
   *
   * @internal Extracted from {@link maybeScheduleInterruptedAgentTurn}.
   */
  private async prepareAndFireBargeIn(
    config: InterruptionConfig,
    voiceUserSim: VoiceUserSimulator,
    entry: AgentTaskEntry,
  ): Promise<boolean> {
    // Sample the delay BEFORE voiceifyText so it is applied AFTER
    // agentSpeakingEvent fires (in fireUserInterrupt) — not before TTS.
    // Placing the sleep before TTS causes burst-TTS bots (pipecat stub) to
    // drain to entry.done=true and silently skip the barge-in window.
    // Always write what this turn sampled. A conditional write would leave a
    // previous turn's value in place whenever the fresh sample is zero, and
    // the barge-in would then run on a delay it never sampled.
    const delaySeconds = config.sampleDelay(this.interruptRng);
    this.interruptBargeInDelayMs =
      delaySeconds > 0 ? Math.floor(delaySeconds * 1000) : undefined;

    const phrase = config.pickRandomPhrase(this.interruptRng);
    let voicedMessage: ModelMessage | null = null;
    try {
      voicedMessage = await voiceUserSim.voiceifyText(
        phrase,
        this.config.voice,
      );
    } catch {
      // Best-effort: if TTS fails, skip the barge-in for this turn.
      // Clear the sampled delay so a later successful barge-in does not
      // inherit the stale value from this failed attempt (P2 fix).
      this.interruptBargeInDelayMs = undefined;
      return true; // AGENT is still dispatched; proceed continues normally.
    }

    if (entry.done) {
      // Bot finished before TTS completed, so there is nothing to interrupt.
      // Clear the sampled delay for the same reason the TTS failure does: no
      // barge-in fires here, so nothing downstream consumes it.
      this.interruptBargeInDelayMs = undefined;
      return true;
    }
    this.recordCutIn(voicedMessage, await this.fireUserInterrupt(voicedMessage));

    return true;
  }

  /**
   * Resolve the active {@link InterruptionConfig} for the run:
   * - a test-seam override config (`interruptOverrides.config`) wins;
   * - else, when a user simulator declares `interruptProbability > 0`, build
   *   a default config from it;
   * - else `null` (no interruptions).
   */
  private resolveInterruptionConfig(): InterruptionConfig | null {
    const override = this.interruptOverrides?.config;
    if (override) return override;
    const prob = this.userSimulatorInterruptProbability();
    if (prob > 0) {
      return new InterruptionConfig({ probability: prob });
    }
    return null;
  }

  /** Read `interruptProbability` off a user-simulator agent, if any declares it. */
  private userSimulatorInterruptProbability(): number {
    for (const agent of this.agents) {
      const p = (agent as { interruptProbability?: unknown })
        .interruptProbability;
      if (typeof p === "number" && p > 0) return p;
    }
    return 0;
  }

  /**
   * Text-only fallback for proceed-loop interruptions (Gap #8).
   *
   * For voice runs, {@link maybeScheduleInterruptedAgentTurn} handles the
   * interruption PRE-step via the real barge-in path. This method is a
   * POST-step fallback that handles text-only runs (no {@link VoiceAgentAdapter})
   * — it injects a canned user turn after the agent responds. Voice runs bail
   * immediately to avoid double injection.
   *
   * Deterministic with the injected `interruptRng`. Returns immediately for
   * voice runs (handled by pre-step path) or when the config declines.
   */
  private async maybeInjectInterruption(): Promise<void> {
    // Voice runs: the pre-step maybeScheduleInterruptedAgentTurn handles the
    // real barge-in. This post-step injection would double-fire — skip it.
    if (this.findVoiceAgentAdapter() !== null) return;

    const config = this.resolveInterruptionConfig();
    if (!config) return;
    if (!config.shouldInterrupt(this.interruptRng)) return;

    // Honour the configured delayRange (PRD §4.4): wait a sampled delay before
    // barging in, so the interruption lands partway into the agent's turn
    // rather than instantly. Deterministic via the injected `interruptRng`.
    // No Math.floor here: the value goes directly to setTimeout (which accepts
    // fractional ms and clamps internally). The floor in
    // maybeScheduleInterruptedAgentTurn is intentional — that path stores the
    // value as an integer-ms field before consuming it in fireUserInterrupt.
    const delaySeconds = config.sampleDelay(this.interruptRng);
    if (delaySeconds > 0) {
      await sleep(delaySeconds * 1000);
    }

    // Record the interruption on the voice timeline when a recording exists.
    // Timestamp on the byte-accurate audio cursor — the SAME clock segments
    // ride (adapter.runtime `layNextSegment`) — so `markTruncatedAgentSegments`
    // compares like-for-like (review BLOCKER). The agent turn for this proceed
    // iteration was just recorded, so the cursor sits at that segment's
    // `endTime`; the inclusive containment check marks it as truncated.
    if (this.voiceRecording || this.voiceTimeline || this.onVoiceEvent) {
      const time = this.voiceAudioCursor ?? 0;
      const event: VoiceEvent = {
        time,
        type: "user_interrupt",
        metadata: { source: "proceed-interruption", strategy: config.strategy },
      };
      appendEvent(this, event);
    }

    // Inject the interruption turn. `random_phrase` sends a canned phrase as
    // explicit content; `contextual` lets the user simulator generate one.
    if (config.strategy === "random_phrase") {
      await this.user(config.pickRandomPhrase(this.interruptRng));
    } else {
      await this.user();
    }
  }

  /**
   * Find the first {@link VoiceAgentAdapter} on the scenario, if any — by
   * convention the agent-under-test. Used by the barge-in path to push the
   * interrupting user audio onto the wire directly. Mirrors Python's
   * `_find_voice_adapter`.
   *
   * Reuses {@link voiceAdapters} (populated by the duck-typed
   * `pickVoiceAdapters` at scenario start) rather than re-deriving a third
   * type-guard (review m1/H2) — `findVoiceAgentAdapter` only ever runs during
   * the script loop, after that population.
   */
  private findVoiceAgentAdapter(): VoiceAgentAdapter | null {
    return this.voiceAdapters[0] ?? null;
  }

  /**
   * Mid-stream interrupt: fire the transport-native cancel (if the adapter
   * advertises `capabilities.interruption`), push the new user audio onto the
   * wire so the bot's VAD detects the overlap, record a `user_interrupt`
   * timeline event + a user segment for the interrupting turn, then let the
   * in-flight agent task settle. Mirrors Python's `_fire_user_interrupt`
   * (issue #466/#467): be PROMPT, not POLITE — push audio whether or not the
   * agent has started speaking; the provider VADs handle the rest.
   *
   * PRECONDITION: only invoked by {@link maybeFireUserInterrupt}, which has
   * already verified an in-flight, un-settled {@link pendingAgentTask} exists —
   * so there is no `pending_done` outcome here (the guard lives at the single
   * call site, not duplicated).
   *
   * With `cancel: false` the native cancel is left out, so only the caller's
   * sound reaches the agent and the agent decides whether to stop.
   *
   * Records `metadata.outcome`:
   *  - `no_adapter` — text-only path, nothing to barge in on;
   *  - `fired_after_speech` — the agent had started speaking (true mid-stream);
   *  - `fired_before_speech` — barge-in landed in the bot's pre-reply window.
   *
   * The `user_interrupt` event is timestamped on the byte-accurate audio cursor
   * (`voiceAudioCursor`) — the SAME clock segments ride — captured at the
   * barge-in instant. The truncated agent segment is laid either just BEFORE
   * (fast transport: already recorded → cursor == its `endTime`) or just AFTER
   * (slow transport: recorded during settle → cursor == its `startTime`) this
   * capture; either way the cursor lands on a segment boundary, and the
   * inclusive containment in {@link markTruncatedAgentSegments} marks it. This
   * is why we no longer carry a clock-agnostic last-segment workaround AND a
   * cross-clock post-hoc pass (review BLOCKER): one cursor-based mechanism.
   *
   * Returns who heard the sound, or `null` when it was not sent. The answer is
   * still to come when the cancelled turn ended before the sound went out.
   */
  private async fireUserInterrupt(
    voicedMessage: ModelMessage,
    { cancel = true }: { cancel?: boolean } = {},
  ): Promise<SentCutIn | null> {
    // Consume the per-barge-in wait override up front (cleared so a later
    // raw `user()` barge-in can't inherit a stale `interrupt()` budget).
    // Priority: per-barge-in field (set by interrupt() step) → override bag
    // (set by tests via interruptOverrides.waitForSpeechMs) → module default.
    const waitMs =
      this.interruptWaitForSpeechMs ??
      this.interruptOverrides?.waitForSpeechMs ??
      DEFAULT_WAIT_FOR_SPEECH_MS;
    this.interruptWaitForSpeechMs = undefined;
    // Consume the post-speech delay (set by prepareAndFireBargeIn from
    // InterruptionConfig.sampleDelay). Override bag provides a test seam.
    const bargeInDelayMs =
      this.interruptBargeInDelayMs ?? this.interruptOverrides?.bargeInDelayMs;
    this.interruptBargeInDelayMs = undefined;

    const pending = this.pendingAgentTask;
    // Precondition (see jsdoc): the sole caller guarantees a live task. Guard
    // defensively rather than emit a bogus event if that ever changes.
    if (!pending || pending.done) return null;
    const adapter = this.findVoiceAgentAdapter();
    let turnEnded = false;
    let audioSent = false;

    // Byte-cursor timestamp for the barge-in. Default for the proceed/raw path;
    // refreshed at the actual barge-in instant in the adapter branch below.
    let interruptTime = this.voiceAudioCursor ?? 0;
    let outcome: string;
    let nativeFired = false;
    let reaction: { timeToSilence?: number; keptTalking?: boolean } = {};

    if (adapter === null) {
      outcome = "no_adapter";
      await pending.promise;
      this.pendingAgentTask = null;
      if (pending.error) throw pending.error;
    } else {
      // Best-effort wait for the agent to start speaking so the barge-in lands
      // mid-utterance. Bounded so a hung bot can't stall the script — the bound
      // is the step's `waitForSpeechTimeout` when threaded by `interrupt()`,
      // else the module default.
      const speaking = adapter.agentSpeakingEvent;
      // Without a cancel the `interrupt()` step has waited already.
      if (cancel && speaking && !speaking.isSet()) {
        await Promise.race([speaking.wait(), sleep(waitMs)]);
      }
      const agentWasSpeaking = Boolean(speaking?.isSet());
      outcome = agentWasSpeaking ? "fired_after_speech" : "fired_before_speech";

      // Honour the configured delayRange: sleep between speech start and barge-in
      // fire so the agent gets to say something substantive before being cut off.
      // Applied here — AFTER agentSpeakingEvent fires — so that:
      //   (a) the delay is measured from when the bot starts speaking, not from
      //       when AGENT was dispatched (matching the spec "delayRange = sleep
      //       between speech start and barge-in fire");
      //   (b) burst-TTS bots (e.g. pipecat stub) don't drain their full audio
      //       queue before the interrupt fires; placing the sleep before
      //       voiceifyText causes entry.done=true for those adapters.
      // Mirrors maybeInjectInterruption (scenario-execution.ts, text-only path).
      if (bargeInDelayMs !== undefined && bargeInDelayMs > 0) {
        await sleep(bargeInDelayMs);
      }

      // Capture the cursor at the barge-in instant. If the fast transport
      // already recorded the agent segment, the cursor sits at its `endTime`;
      // otherwise it sits where the about-to-be-recorded agent segment starts.
      interruptTime = this.voiceAudioCursor ?? 0;

      // 1. Native cancel first (Twilio clear / OpenAI Realtime response.cancel).
      const playback = agentPlayback(adapter);
      const cutInAt = playbackNow();
      if (cancel && adapter.capabilities.interruption) {
        try {
          // voice.adapter.interrupt — executor-owned base span (mirrors
          // startVoiceAdapters / stopVoiceAdapters). Rule: executor-invoked + no
          // shared base body to instrument — connect/disconnect are abstract,
          // interrupt() is concrete but wholesale-overridden with no super(), so
          // the call-site is the one seam. The adapter stamps vendor outcome
          // attrs onto it from inside its own interrupt().
          await voiceSpan(
            "voice.adapter.interrupt",
            { "voice.adapter.class": adapter.constructor.name },
            async () => {
              await adapter.interrupt();
            },
          );
          nativeFired = true;
          playback.dropUnplayed();
        } catch {
          // Best-effort: step 2 (push audio) is the load-bearing barge-in.
        }
      }
      if (nativeFired && agentWasSpeaking && adapter.dropsCancelledReply) {
        // End the cancelled turn first, or it would take the answer as its own.
        playback.cancelled = true;
        const limitMs = adapter.responseTailSilence * 1000 + CANCELLED_TURN_GRACE_MS;
        await Promise.race([pending.promise, sleep(limitMs)]);
        turnEnded = pending.done;
        if (turnEnded) resetAgentTurnTranscript(adapter);
      }

      // 2. Push the user audio — the bot's VAD detects the overlap and cuts its
      //    reply, even without a native cancel (EL ConvAI, Gemini Live). The
      //    wire send is PROMPT (now); recording the user segment is DEFERRED to
      //    step 4 so the interrupted agent segment (laid during settle on a slow
      //    transport) lands on the cursor BEFORE the barge-in user segment.
      const chunk = extractAudio(voicedMessage);
      const voices = voicesOf(voicedMessage);
      if (chunk) {
        const sendStart = playbackNow();
        const cutInFrom = (start: number) => ({
          start,
          end: cutInAt + chunk.durationSeconds,
        });
        playback.cutIn = cutInFrom(cutInAt);
        try {
          await sendUserSound(adapter, chunk, voices);
          audioSent = true;
        } catch (error) {
          // Best-effort: the adapter may have torn down mid-flight. Without a
          // cancel the sound is the whole cut-in, so a lost one is an error.
          // The turn ends first, so it does not write to a finished run.
          if (!cancel) {
            playback.holdTurnOpen = false;
            await pending.promise;
            this.pendingAgentTask = null;
            throw error;
          }
        }
        // At speaking pace the silence at the start of the clip goes out before
        // the caller's voice does. An adapter that sends at once skips it.
        const sentAtSpeakingPace =
          adapter.callerSoundPlayed !== undefined ||
          playbackNow() - sendStart > chunk.durationSeconds / 2;
        if (sentAtSpeakingPace) {
          playback.cutIn = cutInFrom(cutInAt + (leadingSilence(chunk) ?? 0));
        }
        if (audioSent) {
          // The audio went out of band (hand-delivered), so drop it from this
          // adapter's pending queue — otherwise the recovery agent() re-sends
          // it. Mirrors Python's `_clear_adapter_pending_messages`.
          this.clearAdapterPendingMessages(adapter);
        }
      }

      // 3. Let the in-flight agent task settle (JS promises aren't cancelable;
      //    the agent's call() finishes/errors naturally once we've barged in).
      //    The interrupted agent segment is recorded HERE on a slow transport.
      await pending.promise;
      this.pendingAgentTask = null;
      if (pending.error) throw pending.error;

      // The agent can stop before the caller has finished. The rest of the clip
      // still has to go out before the next step or the end of the run.
      if (!cancel) {
        await adapter.callerSoundPlayed?.();
        // A lost connection sounds like an agent that stopped.
        if (!adapter.isConnected() && !adapter.agentHungUp && !playback.hasRest) {
          throw new Error(
            "interrupt({ cancel: false }): the connection to the agent closed " +
              "during the cut-in",
          );
        }
      }

      reaction = playback.reaction(adapter.responseTailSilence) ?? {};

      // 4. Now record the interrupting user turn on the byte cursor — AFTER the
      //    agent segment so the manifest reads agent-(truncated)→user-barge-in
      //    (issue #466 — Gemini emitted the event but no user segment without
      //    this). Truncation marking is the post-hoc cursor pass in
      //    `markTruncatedAgentSegments`; no inline marking here.
      if (audioSent && chunk && this.voiceRecording) {
        writeUserSegment(this, chunk, voices);
      }
    }

    appendEvent(this, {
      time: interruptTime,
      type: "user_interrupt",
      ...reaction,
      metadata: { source: "barge-in", outcome, native: nativeFired, cancel },
    });
    return adapter && audioSent ? { adapter, answerToCome: turnEnded } : null;
  }

  /**
   * Drop all queued pending messages for the given adapter's index. Called
   * after {@link fireUserInterrupt} hand-delivers the interrupting audio, so
   * the recovery `agent()` turn does not re-send it. Mirrors Python's
   * `_clear_adapter_pending_messages`.
   */
  private clearAdapterPendingMessages(adapter: VoiceAgentAdapter): void {
    const idx = this.agents.indexOf(adapter as unknown as AgentAdapter);
    if (idx >= 0) this.pendingMessages.set(idx, []);
  }

  /**
   * Immediately ends the scenario with a success verdict.
   *
   * This method forces the scenario to end successfully, regardless of the current
   * conversation state. It's useful for scenarios where you want to explicitly
   * mark success based on specific conditions or external factors.
   *
   * This method is part of the ScenarioExecutionLike interface used by script steps.
   *
   * @param reasoning - Optional explanation for why the scenario is being marked as successful
   * @returns A promise that resolves with the final successful scenario result
   *
   * @example
   * ```typescript
   * // Mark success with default reasoning
   * const result = await execution.succeed();
   *
   * // Mark success with custom reasoning
   * const result = await execution.succeed(
   *   "User successfully completed the onboarding flow"
   * );
   * ```
   */
  async succeed(reasoning?: string): Promise<ScenarioResult> {
    return this.setResult({
      success: true,
      reasoning:
        reasoning || "Scenario marked as successful with Scenario.succeed()",
      metCriteria: [],
      unmetCriteria: [],
    });
  }

  /**
   * Immediately ends the scenario with a failure verdict.
   *
   * This method forces the scenario to end with failure, regardless of the current
   * conversation state. It's useful for scenarios where you want to explicitly
   * mark failure based on specific conditions or external factors.
   *
   * This method is part of the ScenarioExecutionLike interface used by script steps.
   *
   * @param reasoning - Optional explanation for why the scenario is being marked as failed
   * @returns A promise that resolves with the final failed scenario result
   *
   * @example
   * ```typescript
   * // Mark failure with default reasoning
   * const result = await execution.fail();
   *
   * // Mark failure with custom reasoning
   * const result = await execution.fail(
   *   "Agent failed to provide accurate weather information"
   * );
   * ```
   */
  async fail(reasoning?: string): Promise<ScenarioResult> {
    return this.setResult({
      success: false,
      reasoning: reasoning || "Scenario marked as failed with Scenario.fail()",
      metCriteria: [],
      unmetCriteria: [],
    });
  }

  /**
   * Adds execution time for a specific agent to the performance tracking.
   *
   * This method is used internally to track how long each agent takes to respond,
   * which is included in the final scenario result for performance analysis.
   * The accumulated time for each agent is used to calculate total agent response
   * times in the scenario result.
   *
   * @param agentIdx - The index of the agent in the agents array
   * @param time - The execution time in milliseconds to add to the agent's total
   *
   * @example
   * ```typescript
   * // This is typically called internally by the execution engine
   * execution.addAgentTime(0, 1500); // Agent at index 0 took 1.5 seconds
   * ```
   */
  addAgentTime(agentIdx: number, time: number): void {
    const currentTime = this.agentTimes.get(agentIdx) || 0;

    this.agentTimes.set(agentIdx, currentTime + time);
  }

  /**
   * Internal method to handle script step calls to agents.
   *
   * This method is the core logic for executing script steps that involve agent
   * interactions. It handles finding the appropriate agent for the given role,
   * managing turn progression, and executing the agent's response.
   *
   * The method will:
   * - Find the next available agent for the specified role
   * - Progress to a new turn if no agent is available
   * - Execute the agent with the provided content or let it generate content
   * - Handle judgment requests for judge agents
   * - Set the result if the agent makes a decision
   *
   * @param role - The role of the agent to call (USER, AGENT, or JUDGE)
   * @param content - Optional content to use instead of letting the agent generate it
   * @param judgmentRequest - Whether this is a judgment request (for judge agents)
   * @returns A promise that resolves with a ScenarioResult if the agent makes a final
   *          decision, or null if the conversation should continue
   * @throws Error if no agent is found for the specified role
   */
  private async scriptCallAgent(
    role: AgentRole,
    content?: string | ModelMessage,
    judgmentRequest?: JudgmentRequest
  ): Promise<ScenarioResult | null> {
    this.logger.debug(`[${this.config.id}] scriptCallAgent`, {
      role,
      hasContent: content !== undefined,
      judgmentRequest: judgmentRequest != null,
      hasInlineCriteria: judgmentRequest?.criteria != null,
    });

    this.consumeUntilRole(role);

    let nextAgent = this.findNextAgentForRole(role);
    if (!nextAgent) {
      this.newTurn();
      this.consumeUntilRole(role);

      nextAgent = this.findNextAgentForRole(role);
    }

    if (!nextAgent) {
      let roleClass = "";
      switch (role) {
        case AgentRole.USER:
          roleClass = "a scenario.userSimulatorAgent()";
          break;
        case AgentRole.AGENT:
          roleClass = "a scenario.agent()";
          break;
        case AgentRole.JUDGE:
          roleClass = "a scenario.judgeAgent()";
          break;

        default:
          roleClass = "your agent";
      }

      if (content)
        throw new Error(
          `Cannot generate a message for role \`${role}\` with content \`${content}\` because no agent with this role was found, please add ${roleClass} to the scenario \`agents\` list`
        );

      throw new Error(
        `Cannot generate a message for role \`${role}\` because no agent with this role was found, please add ${roleClass} to the scenario \`agents\` list`
      );
    }

    const index = nextAgent.index;
    const agent = nextAgent.agent;

    this.removePendingAgent(agent);

    if (content) {
      const message =
        typeof content === "string"
          ? ({
              role: role === AgentRole.USER ? "user" : "assistant",
              content,
            } as ModelMessage)
          : content;
      this.state.addMessage(message);
      this.broadcastMessage(message, index);

      return null;
    }

    await this.callAgent(index, role, judgmentRequest);

    // Handle inline criteria checkpoint semantics
    if (this.result && judgmentRequest?.criteria != null) {
      this.checkpointResults.push({
        metCriteria: this.result.metCriteria,
        unmetCriteria: this.result.unmetCriteria,
        inconclusiveCriteria: this.result.inconclusiveCriteria,
        criteria: this.result.criteria,
      });

      if (this.result.success) {
        // Checkpoint passed: clear result, continue script
        this._result = undefined;
        return null;
      } else {
        // Checkpoint failed: compile all results into the failing result.
        const cp = this.compiledCheckpoints;
        this.result.metCriteria = cp.metCriteria;
        this.result.unmetCriteria = cp.unmetCriteria;
        this.result.inconclusiveCriteria = cp.inconclusiveCriteria;
        this.result.criteria = cp.criteria;
        return this.result;
      }
    }

    // Final judge evaluation — merge prior checkpoint criteria
    if (this.result) {
      const cp = this.compiledCheckpoints;
      this.result.metCriteria = [...cp.metCriteria, ...this.result.metCriteria];
      if (cp.criteria?.length) {
        this.result.criteria = [...cp.criteria, ...(this.result.criteria ?? [])];
      }
    }

    return this.result ?? null;
  }

  /**
   * Resets the scenario execution to its initial state.
   *
   * This method is called at the beginning of each execution to ensure a clean
   * state. It creates a new execution state, initializes agents, sets up the
   * first turn, and clears any pending messages or partial results.
   *
   * The reset process:
   * - Creates a new ScenarioExecutionState with the current config
   * - Sets up the thread ID (generates new one if not provided)
   * - Initializes all agents
   * - Initializes turn state (pending agents/roles) without creating a trace span
   * - Records the start time for performance tracking
   * - Clears any pending messages
   * - Clears the result from any previous execution
   */
  private reset(): void {
    this.logger.debug(`[${this.config.id}] Resetting scenario execution`);

    // End any existing turn span
    if (this.currentTurnSpan) {
      this.currentTurnSpan.end();
      this.currentTurnSpan = undefined;
    }
    // Defensively end a run root left over from a previous run that crashed
    // before execute()'s finally could close it, so a new run starts clean.
    if (this.runRootSpan) {
      this.runRootSpan.end();
      this.runRootSpan = undefined;
    }

    this.state = new ScenarioExecutionState(this.config);
    // Re-establish the voice runtime's back-reference — the new state
    // object loses the linkage from the constructor's setExecutor call,
    // so adapters reaching `input.scenarioState._executor` would see
    // `null` for the rest of the run otherwise.
    this.state.setExecutor(this);
    this.state.setSpanProvider(() =>
      judgeSpanCollector.getSpansForThread(this.config.threadId)
    );
    this.state.threadId = this.config.threadId || generateThreadId();
    this.setAgents(this.config.agents);
    // Initialize turn state without creating a span yet. execute() calls
    // newTurn() immediately after reset() to create the Turn 1 span.
    this.pendingAgentsOnTurn = new Set(this.agents);
    this.pendingRolesOnTurn = [AgentRole.USER, AgentRole.AGENT, AgentRole.JUDGE];
    this.state.currentTurn = 0;
    this.totalStartTime = Date.now();
    this.pendingMessages.clear();
    this._result = undefined;
    this.checkpointResults = [];

    this.logger.debug(`[${this.config.id}] Reset complete`, {
      threadId: this.state.threadId,
      agentCount: this.agents.length,
    });
  }

  /** A run fails on a check that was not met, whatever the verdict at its end. */
  private addCheckpointsTo(result: ScenarioResult): void {
    const cp = this.compiledCheckpoints;
    result.metCriteria = [...new Set([...cp.metCriteria, ...result.metCriteria])];
    const { criteria = [] } = result;
    const unlisted = (cp.criteria ?? []).filter((criterion) => !criteria.includes(criterion));
    if (unlisted.length > 0) result.criteria = [...unlisted, ...criteria];
    const missing = cp.unmetCriteria.filter((c) => !result.unmetCriteria.includes(c));
    if (missing.length === 0) return;
    result.success = false;
    result.unmetCriteria = [...missing, ...result.unmetCriteria];
    result.reasoning = [...unmetReasons(cp), result.reasoning].filter(Boolean).join("\n");
  }

  /** Compiles all accumulated checkpoint results into aggregated criteria. */
  private get compiledCheckpoints(): CheckpointCriteria {
    const metCriteria: string[] = [];
    const unmetCriteria: string[] = [];
    const inconclusiveCriteria: string[] = [];
    const criteria: CriterionResult[] = [];
    for (const cp of this.checkpointResults) {
      metCriteria.push(...cp.metCriteria);
      unmetCriteria.push(...cp.unmetCriteria);
      inconclusiveCriteria.push(...(cp.inconclusiveCriteria ?? []));
      criteria.push(...(cp.criteria ?? []));
    }
    return { metCriteria, unmetCriteria, inconclusiveCriteria, criteria };
  }

  /**
   * Finds the next agent that may act for `role` on the current turn: the
   * first agent of that role still pending on the turn.
   *
   * The two lookups this replaced differed by one extra condition,
   * `pendingRolesOnTurn.includes(role)`, present on the automatic-loop side
   * and absent on the scripted side. That condition cannot be false at any of
   * the automatic call sites, so dropping it changes nothing there:
   *
   * - {@link _step} passes `pendingRolesOnTurn[0]`, so the condition asks
   *   whether an array contains its own head. When the queue is empty the role
   *   is `undefined` and no agent matches on role either way.
   * - The inline-barge lookup iterates `for (const r of pendingRolesOnTurn)`,
   *   and its second call asks for AGENT only after `nextRole` was assigned
   *   from that same iteration, with no mutation of the array in between.
   *
   * On the scripted side the absence is load-bearing rather than incidental:
   * {@link scriptCallAgent} has already run {@link consumeUntilRole}, which
   * drains the queue entirely when the role is not in it, and the agent must
   * still be reachable afterwards. Python's `_next_agent_for_role` keeps the
   * condition and so takes a `newTurn()` there instead, a turn-count
   * divergence pinned by `script-call-role-pending.test.ts`. See issue #210.
   */
  private findNextAgentForRole(
    role: AgentRole
  ): { index: number; agent: AgentAdapter } | null {
    for (let index = 0; index < this.agents.length; index++) {
      const agent = this.agents[index];
      if (agent.role === role && this.pendingAgentsOnTurn.has(agent)) {
        return { index, agent };
      }
    }

    return null;
  }

  /**
   * Starts a new turn in the scenario execution.
   *
   * This method is called when transitioning to a new turn. It resets the pending
   * agents and roles for the turn, allowing all agents to participate again in
   * the new turn. The turn counter is incremented to track the current turn number.
   *
   * A turn represents a cycle where agents can take actions. Each turn can involve
   * multiple agent interactions as agents respond to each other's messages.
   */
  private newTurn(): void {
    const previousTurn = this.state.currentTurn;

    // End previous turn span if it exists
    if (this.currentTurnSpan) {
      this.currentTurnSpan.end();
      this.currentTurnSpan = undefined;
    }

    this.pendingAgentsOnTurn = new Set(this.agents);
    this.pendingRolesOnTurn = [
      AgentRole.USER,
      AgentRole.AGENT,
      AgentRole.JUDGE,
    ];

    if (this.state.currentTurn === null) {
      this.state.currentTurn = 1;
    } else {
      this.state.currentTurn++;
    }

    this.logger.debug(`[${this.config.id}] New turn started`, {
      previousTurn,
      currentTurn: this.state.currentTurn,
      agentCount: this.agents.length,
    });

    // Create new turn trace context (equivalent to Python's langwatch.trace()).
    // The turn span is a CHILD of the run-level root so the whole run is one
    // trace (see the runRootSpan field comment); it used to be a parentless
    // root, which gave each turn its own traceId. Guard for a missing run root
    // (a code path that reached newTurn() without execute() starting one) and
    // fall back to today's root behaviour so nothing throws.
    const turnSpanOptions = {
      attributes: {
        "langwatch.origin": "simulation",
        // Identify which @langwatch/scenario build produced this run so a
        // trace can be triaged without asking the user to re-derive it (#733).
        [ATTR_SCENARIO_SDK_NAME]: SCENARIO_SDK_NAME,
        [ATTR_SCENARIO_SDK_VERSION]: SCENARIO_SDK_VERSION,
        "scenario.run_id": this.scenarioRunId ?? "",
        "scenario.name": this.config.name,
        "scenario.id": this.config.id,
        [attributes.ATTR_LANGWATCH_THREAD_ID]: this.state.threadId,
        "scenario.turn": this.state.currentTurn,
      },
    };
    this.currentTurnSpan = this.runRootSpan
      ? this.tracer.startSpan(
          "Scenario Turn",
          turnSpanOptions,
          trace.setSpan(context.active(), this.runRootSpan),
        )
      : this.tracer.startSpan("Scenario Turn", turnSpanOptions);
  }

  private removePendingRole(role: AgentRole): void {
    const index = this.pendingRolesOnTurn.indexOf(role);
    if (index > -1) {
      this.pendingRolesOnTurn.splice(index, 1);
    }
  }

  private removePendingAgent(agent: AgentAdapter): void {
    this.pendingAgentsOnTurn.delete(agent);
  }

  private setAgents(agents: AgentAdapter[]): void {
    this.agents = agents;
    this.agentTimes.clear();
  }

  private consumeUntilRole(role: AgentRole): void {
    while (this.pendingRolesOnTurn.length > 0) {
      const nextRole = this.pendingRolesOnTurn[0];
      if (nextRole === role) break;
      this.pendingRolesOnTurn.shift();
    }
  }

  /**
   * Creates a failure result when the maximum number of turns is reached.
   *
   * This method is called when the scenario execution reaches the maximum number
   * of turns without reaching a conclusion. It creates a failure result with
   * appropriate reasoning and includes performance metrics, then sets it on this.result.
   *
   * The result includes:
   * - All messages from the conversation
   * - Failure reasoning explaining the turn limit was reached
   * - Empty met criteria (since no conclusion was reached)
   * - All judge criteria as unmet (since no evaluation was completed)
   * - Total execution time and agent response times
   *
   * @param errorMessage - Optional custom error message to use instead of the default
   */
  private reachedMaxTurns(errorMessage?: string): ScenarioResult {
    return this.setResult({
      success: false,
      reasoning:
        errorMessage ||
        `Reached maximum turns (${
          this.config.maxTurns || 10
        }) without conclusion`,
      metCriteria: [],
      unmetCriteria: this.getJudgeAgent()?.criteria ?? [],
    });
  }


  private getJudgeAgent(): JudgeAgentAdapter | null {
    return (
      this.agents.find((agent) => agent instanceof JudgeAgentAdapter) ?? null
    );
  }

  /**
   * Emits an event to the event stream for external consumption.
   */
  private emitEvent(event: ScenarioEvent): void {
    this.eventSubject.next(event);
  }

  private lastEventAt = 0;

  /** Never the same twice: LangWatch keeps one message snapshot per run and millisecond. */
  private nextEventTimestamp(): number {
    this.lastEventAt = Math.max(Date.now(), this.lastEventAt + 1);
    return this.lastEventAt;
  }

  /**
   * Creates base event properties shared across all scenario events.
   */
  private makeBaseEvent({ scenarioRunId }: { scenarioRunId: string }) {
    return {
      type: "placeholder", // This will be replaced by the specific event type
      timestamp: this.nextEventTimestamp(),
      batchRunId: this.batchRunId,
      scenarioId: this.config.id,
      scenarioRunId,
      scenarioSetId: this.config.setId ?? "default",
    };
  }

  /**
   * Emits a run started event to indicate scenario execution has begun.
   */
  private emitRunStarted({ scenarioRunId }: { scenarioRunId: string }) {
    this.emitEvent({
      ...this.makeBaseEvent({ scenarioRunId }),
      type: ScenarioEventType.RUN_STARTED,
      metadata: {
        ...this.config.metadata,
        name: this.config.name,
        description: this.config.description,
        agents: this.config.agents.flatMap((agent) => {
          const name = resolveAgentName(agent);
          if (!name) return [];
          return [
            {
              name,
              role: agent.role.toLowerCase() as "agent" | "user" | "judge",
            },
          ];
        }),
        ...(this.config.fields && Object.keys(this.config.fields).length > 0
          ? { fields: this.config.fields }
          : {}),
      },
    } as ScenarioRunStartedEvent);
  }

  /**
   * Emits a message snapshot event containing current conversation history.
   */
  private emitMessageSnapshot({ scenarioRunId }: { scenarioRunId: string }) {
    this.emitEvent({
      ...this.makeBaseEvent({ scenarioRunId }),
      type: ScenarioEventType.MESSAGE_SNAPSHOT,
      messages: convertModelMessagesToAguiMessages(this.state.messages),
      // Add any other required fields from MessagesSnapshotEventSchema
    } as ScenarioMessageSnapshotEvent);
  }

  /**
   * Smallest valid ERROR result, for when building the full one fails.
   */
  private minimalErrorResult(
    scenarioRunId: string,
    error: unknown
  ): ScenarioResult {
    return {
      runId: scenarioRunId,
      success: false,
      messages: [],
      reasoning: `Scenario failed with error: ${extractErrorInfo(error).message}`,
      metCriteria: [],
      unmetCriteria: [],
    };
  }

  /**
   * Reports the run as finished with status ERROR without ever masking
   * `error`: every step is guarded, and a failure to emit only logs.
   */
  private emitErrorRunFinished({
    scenarioRunId,
    error,
  }: {
    scenarioRunId: string;
    error: unknown;
  }): void {
    if (this.finishedEmitted) return;
    try {
      const errorInfo = extractErrorInfo(error);
      let result: ScenarioResult;
      try {
        result = this.setResult({
          success: false,
          reasoning: `Scenario failed with error: ${errorInfo.message}`,
          metCriteria: [],
          unmetCriteria: [],
          error: JSON.stringify(errorInfo),
        });
      } catch (buildError) {
        this.logger.warn(
          `[${this.config.id}] failed to build error result; falling back to a minimal result`,
          buildError
        );
        result = this.minimalErrorResult(scenarioRunId, error);
      }

      this.emitRunFinished({
        scenarioRunId,
        status: ScenarioRunStatus.ERROR,
        result,
      });
    } catch (emitError) {
      this.logger.warn(
        `[${this.config.id}] failed to emit run finished event; preserving original error`,
        emitError
      );
    }
  }

  /**
   * Concludes a run that reached a verdict: runs the scenario's evaluators
   * over the final state, applies their gate to the result, then emits the
   * run finished event. Runs that ended in an error skip the evaluators.
   */
  private async finishRun({
    scenarioRunId,
    result,
  }: {
    scenarioRunId: string;
    result: ScenarioResult;
  }): Promise<ScenarioResult> {
    let finalResult = result;
    if (this.config.evaluators && this.config.evaluators.length > 0) {
      let evaluations: EvaluationResult[] = [];
      try {
        evaluations = await this.runEvaluators();
      } catch (error) {
        this.logger.warn(
          `Evaluators did not run, the verdict stands: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      if (evaluations.length > 0) {
        finalResult = applyEvaluationsToResult({ result, evaluations });
        this._result = finalResult;
      }
      if (this.config.verbose) {
        for (const evaluation of evaluations) {
          console.log(
            `Evaluator ${evaluation.name}: ${evaluation.status}${evaluation.details ? ` (${evaluation.details})` : ""}`
          );
        }
      }
    }

    this.emitRunFinished({
      scenarioRunId,
      status: finalResult.success
        ? ScenarioRunStatus.SUCCESS
        : ScenarioRunStatus.FAILED,
      result: finalResult,
    });
    return finalResult;
  }

  /**
   * Runs the evaluators against the run state. Each mapping reads the state
   * a script step reads: the messages, the fields and the spans already
   * collected. When a mapping read the trace and found nothing, the remote
   * traces of the run are fetched once, waiting the same budget the judge
   * uses, and the mapping is called again.
   */
  private async runEvaluators() {
    const auth = resolveEvaluationsApiAuth(this.config.langwatch);
    const api = new EvaluationsApiClient(auth);
    const threadId = this.config.threadId;
    const traceIds = collectMessageTraceIds(this.state.messages);
    const lastTraceId = traceIds.at(-1);

    const fetchRemoteTraces = async () => {
      if (traceIds.length === 0 || !auth.apiKey) return;
      const projectConfig = await getProjectConfig();
      await remoteTraceFetcher.settleWait({
        threadId,
        traceIds,
        collector: judgeSpanCollector,
        langwatch: this.config.langwatch,
        timeoutMs:
          this.config.traceWaitTimeoutMs ??
          projectConfig?.traceWaitTimeoutMs ??
          DEFAULT_TRACE_WAIT_TIMEOUT_MS,
        quietPeriodMs:
          this.config.traceQuietPeriodMs ??
          projectConfig?.traceQuietPeriodMs ??
          DEFAULT_TRACE_QUIET_PERIOD_MS,
      });
    };

    return runScenarioEvaluators({
      evaluators: this.config.evaluators ?? [],
      state: this.state,
      traceId: lastTraceId,
      deps: {
        getEvaluatorSpec: (ref) => api.getEvaluatorSpec(ref),
        evaluate: (args) => api.evaluate(args),
        fetchRemoteTraces,
      },
    });
  }

  /**
   * Emits a run finished event with the final execution status, exactly once
   * per run: every exit path reports through this guard, so an error path
   * entered after a successful emit can never double-post the event.
   */
  private emitRunFinished({
    scenarioRunId,
    status,
    result,
  }: {
    scenarioRunId: string;
    status: ScenarioRunStatus;
    result?: ScenarioResult;
  }) {
    if (this.finishedEmitted) return;
    const event: ScenarioRunFinishedEvent = {
      ...this.makeBaseEvent({ scenarioRunId }),
      type: ScenarioEventType.RUN_FINISHED,
      status: status,
      results: {
        verdict: result?.success ? Verdict.SUCCESS : Verdict.FAILURE,
        metCriteria: result?.metCriteria ?? [],
        unmetCriteria: result?.unmetCriteria ?? [],
        ...(result?.inconclusiveCriteria?.length
          ? { inconclusiveCriteria: result.inconclusiveCriteria }
          : {}),
        ...(result?.criteria?.length ? { criteria: result.criteria } : {}),
        reasoning: result?.reasoning,
        error: result?.error,
        ...(result?.evaluations ? { evaluations: result.evaluations } : {}),
      },
    };

    this.emitEvent(event);
    // Marked as soon as the event is on the stream, so a failure in the
    // closing steps below can never cause a second event to be emitted.
    this.finishedEmitted = true;
    this.eventSubject.complete();

    // End the final turn span
    if (this.currentTurnSpan) {
      this.currentTurnSpan.end();
      this.currentTurnSpan = undefined;
    }
  }

  /**
   * Distributes a message to all other agents in the scenario.
   *
   * This method implements the message broadcasting system that allows agents to
   * "hear" messages from other agents. When an agent sends a message, it needs to
   * be distributed to all other agents so they can respond appropriately.
   *
   * The broadcasting process:
   * 1. Iterates through all agents in the scenario
   * 2. Skips the agent that sent the message (to avoid echo)
   * 3. Adds the message to each agent's pending message queue
   * 4. Agents will receive these messages when they're called next
   *
   * This creates a realistic conversation environment where agents can see
   * the full conversation history and respond contextually.
   *
   * @param message - The message to broadcast to all other agents
   * @param fromAgentIdx - The index of the agent that sent the message (to avoid echoing back to sender)
   *
   * @example
   * ```typescript
   * // When agent 0 sends a message, it gets broadcast to agents 1 and 2
   * execution.broadcastMessage(
   *   { role: "user", content: "Hello" },
   *   0 // fromAgentIdx
   * );
   * // Now agents 1 and 2 have this message in their pendingMessages queue
   * ```
   */
  private broadcastMessage(message: ModelMessage, fromAgentIdx?: number): void {
    if (this.cutInHeardBy && message.role === "user") {
      this.clearAdapterPendingMessages(this.cutInHeardBy);
      this.cutInHeardBy = null;
    }
    const recipients: number[] = [];

    for (let idx = 0; idx < this.agents.length; idx++) {
      if (idx === fromAgentIdx) continue;

      let bucket = this.pendingMessages.get(idx);
      if (!bucket) {
        bucket = [];
        this.pendingMessages.set(idx, bucket);
      }
      bucket.push(message);
      recipients.push(idx);
    }

    this.logger.debug(`[${this.config.id}] Broadcast message`, {
      role: message.role,
      fromAgentIdx,
      recipients,
    });
  }

  /**
   * Executes a single script step with proper error handling and logging.
   *
   * This method is responsible for executing each script step function with
   * comprehensive error handling and logging. It provides the execution context
   * to the script step and handles any errors that occur during execution.
   *
   * The method:
   * - Logs the start of script step execution
   * - Calls the script step function with the current state and execution context
   * - Logs the completion of the script step
   * - Handles and logs any errors that occur
   * - Re-throws errors to maintain the original error context
   *
   * @param scriptStep - The script step function to execute (user, agent, judge, etc.)
   * @param stepIndex - The index of the script step for logging and debugging context
   * @returns The result of the script step execution (void, ScenarioResult, or null)
   * @throws Error if the script step throws an error (preserves original error)
   */
  private async executeScriptStep(
    scriptStep: ScriptStep,
    stepIndex: number
  ): Promise<void | ScenarioResult | null> {
    const functionString = scriptStep.toString();

    try {
      this.logger.debug(
        `[${this.config.id}] Executing script step ${stepIndex + 1}`,
        {
          stepIndex,
          function: functionString,
        }
      );

      const result = await scriptStep(this.state, this);

      this.logger.debug(
        `[${this.config.id}] Script step ${stepIndex + 1} completed`,
        {
          stepIndex,
          hasResult: result !== null && result !== undefined,
          resultType: typeof result,
        }
      );

      return result;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      this.logger.error(
        `[${this.config.id}] Script step ${stepIndex + 1} failed`,
        {
          stepIndex,
          error: errorMessage,
          function: functionString,
        }
      );

      // Re-throw the error in case it was a vitest assertion error
      throw error;
    }
  }
}

/**
 * Converts agent return types to ModelMessage format.
 *
 * This utility function handles the various return types that agents can return
 * and converts them to a standardized ModelMessage format. Agents can return:
 * - A string (converted to a message with the specified role)
 * - An array of ModelMessage objects (returned as-is)
 * - A single ModelMessage object (wrapped in an array)
 * - Any other type (returns empty array)
 *
 * @param response - The response from an agent (string, ModelMessage, or array of ModelMessage)
 * @param role - The role to assign if the response is a string ("user" or "assistant")
 * @returns An array of ModelMessage objects
 */
function convertAgentReturnTypesToMessages(
  response: AgentReturnTypes,
  role: "user" | "assistant"
): ModelMessage[] {
  if (typeof response === "string")
    return [{ role, content: response } as ModelMessage];

  if (Array.isArray(response)) return response;

  if (response && typeof response === "object" && "role" in response)
    return [response];

  return [];
}

/**
 * Extracts structured error information for logging and reporting.
 *
 * This function takes any thrown error (unknown type) and returns an object
 * containing the error's name, message, and stack trace if available.
 * If the input is not an instance of Error, it provides a generic name and
 * stringified value for message.
 *
 * @param error - The error object or value to extract information from.
 * @returns An object with 'name', optional 'message', and optional 'stack' properties.
 */
function extractErrorInfo(error: unknown): {
  name: string;
  message?: string;
  stack?: string;
} {
  // Extracts error information in a structured way for logging and reporting.
  // Returns an object with name, message, and stack if available.
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }
  // If not an Error instance, provide a generic name and stringified value.
  return {
    name: typeof error,
    message: String(error),
  };
}
