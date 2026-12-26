import type { EveEvalContext, EveEvalSession, EveEvalTurn } from "eve/evals";
// By its own name, so that dist holds one copy of Scenario.
import type {
  AgentAdapter,
  AgentInput,
  AgentMessage,
  ScenarioModel,
  ScenarioResult,
} from "@langwatch/scenario";
import {
  CRITERION_MARK,
  resolveConnection,
  sharedOptions,
  SOURCE,
  VERSION,
  type LangWatchOptions,
} from "./settings";

/** An approval or a question the agent waits on. */
export type Interaction = EveEvalTurn["interactions"][number];

/** The chosen option, a written answer, or both. */
export interface InteractionAnswer {
  optionId?: string;
  text?: string;
}

export interface SimulateUserOptions extends LangWatchOptions {
  /** What the user wants, for example "find order A-1001, then cancel it". */
  goal: string;
  /** How the user talks, for example "in a hurry, answers in a few words". */
  persona?: string;
  /** Writes the user's messages. It also checks the criteria, unless `judgeModel` is set. */
  model: ScenarioModel;
  judgeModel?: ScenarioModel;
  /** Checked by the judge at the end. Defaults to one: the user reached the goal. */
  criteria?: string[];
  /** Messages the user sends at most. Defaults to 6. */
  maxTurns?: number;
  /**
   * Answers an approval or a question. Without it, or when it returns nothing, the eval fails.
   */
  onInteraction?: (
    interaction: Interaction,
    turn: EveEvalTurn,
  ) => InteractionAnswer | undefined | Promise<InteractionAnswer | undefined>;
}

export interface SimulateUserResult {
  success: boolean;
  /** Why the judge decided so. */
  reasoning?: string;
  /** The session that holds the whole conversation. */
  session: EveEvalSession;
  turns: EveEvalTurn[];
}

const DEFAULT_MAX_TURNS = 6;
/** Rounds of approvals and questions in one turn, so a handler cannot keep an agent asking forever. */
const MAX_ANSWER_ROUNDS = 20;
/** How long a finished conversation waits for LangWatch to receive it. */
const REPORT_TIMEOUT_MS = 5_000;

/**
 * Talks to the eve agent the way the described user would, in one session, until it can tell
 * whether the criteria are met. Each criterion becomes a gate of the eval.
 */
export async function simulateUser(
  t: EveEvalContext,
  options: SimulateUserOptions,
): Promise<SimulateUserResult> {
  // No browser tab per conversation, and nothing on stdout, where `eve eval --json` writes.
  process.env.SCENARIO_BROWSER ??= "never";
  process.env.SCENARIO_DISABLE_SIMULATION_REPORT_INFO ??= "1";

  // Here, so that a config with only the reporter does not load it.
  const scenario = await import("@langwatch/scenario");
  const conversation = new Conversation(t, options.onInteraction);
  const settings = { ...sharedOptions(), ...definedOf(options) };
  const { apiKey, endpoint, projectId } = resolveConnection(settings);

  let result: ScenarioResult;
  try {
    result = await scenario.run(
      {
        name: options.goal,
        description: `The user wants to: ${options.goal}`,
        setId: "eve-evals",
        maxTurns: options.maxTurns ?? DEFAULT_MAX_TURNS,
        metadata: { source: SOURCE, version: VERSION },
        agents: [
          { name: "eve", role: scenario.AgentRole.AGENT, call: conversation.reply },
          scenario.userSimulatorAgent({ model: options.model, persona: options.persona }),
          scenario.judgeAgent({
            model: options.judgeModel ?? options.model,
            criteria: options.criteria ?? [`The user reached the goal: ${options.goal}`],
          }),
        ],
      },
      {
        tracing: "private",
        abortSignal: t.abortSignal,
        reportTimeoutMs: REPORT_TIMEOUT_MS,
        // An empty key keeps the conversation in this process.
        langwatch: { endpoint, projectId, apiKey: settings.redact ? "" : apiKey },
      },
    );
  } catch (error) {
    // eve reads its own errors, so they must not arrive wrapped.
    throw conversation.error ?? error;
  }
  if (conversation.error) throw conversation.error;

  const criteria = result.criteria ?? [];
  for (const { criterion, status, reasoning } of criteria) {
    t.score({
      score: status === "passed" ? 1 : 0,
      message: reasoning,
      metadata: { [CRITERION_MARK]: criterion, status },
    })
      .label(criterion)
      .gate();
  }
  if (!result.success && criteria.every(({ status }) => status === "passed")) {
    t.score({ score: 0, message: result.reasoning }).label("conversation finished").gate();
  }

  return {
    success: result.success,
    reasoning: result.reasoning,
    session: conversation.requireSession(),
    turns: conversation.turns,
  };
}

/** The eve agent as Scenario sees it: one session, opened by the user's first message. */
class Conversation {
  readonly turns: EveEvalTurn[] = [];
  error: unknown;
  #session: EveEvalSession | undefined;

  constructor(
    private readonly t: EveEvalContext,
    private readonly onInteraction: SimulateUserOptions["onInteraction"],
  ) {}

  readonly reply: AgentAdapter["call"] = async (input) => {
    try {
      return await this.#reply(input);
    } catch (error) {
      this.error ??= error;
      throw error;
    }
  };

  requireSession(): EveEvalSession {
    if (!this.#session) throw new Error("The simulated user ended before its first message.");
    return this.#session;
  }

  async #reply(input: AgentInput): Promise<AgentMessage[]> {
    const text = input.newMessages
      .flatMap(({ role, content }) =>
        role === "user" && typeof content === "string" ? [content] : [],
      )
      .join("\n");
    const request = { headers: input.propagationHeaders };
    const messages: AgentMessage[] = [];

    let turn = this.#record(
      await (this.#session ? this.#session.send(text, request) : this.t.send(text, request)),
    );
    // eve continues the same turn after an answer, without naming its trace again.
    const traceId = traceIdOf(turn);
    messages.push(...messagesOf(turn, traceId));
    for (let round = 0; ; round++) {
      const open = turn.interactions.filter(({ status }) => status === "open");
      if (open.length === 0) return messages;
      if (round === MAX_ANSWER_ROUNDS)
        throw new Error(`The agent still asks for answers after ${MAX_ANSWER_ROUNDS} rounds.`);
      const answers = await this.#answer(open, turn);
      turn = this.#record(await turn.session.respond(answers, request));
      messages.push(...messagesOf(turn, traceIdOf(turn) ?? traceId));
    }
  }

  #record(turn: EveEvalTurn): EveEvalTurn {
    turn.expectOk();
    this.#session = turn.session;
    this.turns.push(turn);
    return turn;
  }

  async #answer(open: readonly Interaction[], turn: EveEvalTurn) {
    const answers = [];
    for (const interaction of open) {
      const answer = await this.onInteraction?.(interaction, turn);
      if (!answer) throw new Error(unansweredMessage(interaction));
      answers.push({ interactionId: interaction.interactionId, ...answer });
    }
    return answers;
  }
}

function unansweredMessage({ request, call }: Interaction): string {
  const about = call ? ` for the tool "${call.name}"` : "";
  const choices = request.options?.length
    ? ` Options: ${request.options.map(({ id }) => id).join(", ")}.`
    : "";
  return (
    `The agent waits for an answer${about}: "${request.prompt}".${choices} ` +
    "Pass onInteraction to simulateUser to answer it."
  );
}

/** A call that waits for an approval is left out: it comes back, settled, after the answer. */
function messagesOf(turn: EveEvalTurn, traceId: string | undefined): AgentMessage[] {
  const settled = turn.toolCalls.filter(({ status }) => status !== "pending");
  const messages: AgentMessage[] = settled.flatMap((call) => [
    {
      role: "assistant" as const,
      traceId,
      content: [
        {
          type: "tool-call" as const,
          toolCallId: call.callId,
          toolName: call.name,
          input: call.input,
        },
      ],
    },
    {
      role: "tool" as const,
      traceId,
      content: [
        {
          type: "tool-result" as const,
          toolCallId: call.callId,
          toolName: call.name,
          output: outputOf(call),
        },
      ],
    },
  ]);
  return turn.reply ? [...messages, { role: "assistant", content: turn.reply, traceId }] : messages;
}

/** The judge has to see that a call failed or was denied. */
function outputOf({ status, output }: EveEvalTurn["toolCalls"][number]) {
  return status === "completed"
    ? { type: "json" as const, value: (output ?? null) as never }
    : {
        type: "error-text" as const,
        value: output === undefined ? status : `${status}: ${JSON.stringify(output)}`,
      };
}

function traceIdOf(turn: EveEvalTurn): string | undefined {
  for (const event of turn.events) {
    if (event.type !== "turn.started" && event.type !== "session.started") continue;
    if (event.data.trace) return event.data.trace.traceId;
  }
  return undefined;
}

/** So that an option left undefined does not hide the one set on the reporter. */
function definedOf({ apiKey, endpoint, projectId, redact }: LangWatchOptions): LangWatchOptions {
  return Object.fromEntries(
    Object.entries({ apiKey, endpoint, projectId, redact }).filter(([, value]) => value !== undefined),
  );
}
