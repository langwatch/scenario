import * as scenario from "@langwatch/scenario";
import type { EveEvalContext, EveEvalSession, EveEvalTurn } from "eve/evals";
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
  /** AI SDK model that plays the user. It also judges, unless `judgeModel` is set. */
  model: scenario.ScenarioModel;
  judgeModel?: scenario.ScenarioModel;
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
 * Lets a simulated user talk to the eve agent in one session until a judge can decide. Each
 * criterion becomes a gate of the eval.
 */
export async function simulateUser(
  t: EveEvalContext,
  options: SimulateUserOptions,
): Promise<SimulateUserResult> {
  // eve prints the link of the run; a browser tab per conversation is not wanted.
  process.env.SCENARIO_BROWSER ??= "never";

  const conversation = new Conversation(t, options.onInteraction);
  const settings = { ...sharedOptions(), ...definedOf(options) };
  const { apiKey, endpoint, projectId } = resolveConnection(settings);

  let result: scenario.ScenarioResult;
  try {
    result = await scenario.run(
      {
        name: options.goal,
        description: `The user wants to: ${options.goal}`,
        setId: "eve-evals",
        maxTurns: options.maxTurns ?? DEFAULT_MAX_TURNS,
        metadata: { source: SOURCE, version: VERSION },
        agents: [
          conversation.agent,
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

  readonly agent: scenario.AgentAdapter = {
    name: "eve",
    role: scenario.AgentRole.AGENT,
    call: async (input) => {
      try {
        return await this.#reply(input);
      } catch (error) {
        this.error ??= error;
        throw error;
      }
    },
  };

  requireSession(): EveEvalSession {
    if (!this.#session) throw new Error("The simulated user ended before its first message.");
    return this.#session;
  }

  async #reply(input: scenario.AgentInput): Promise<scenario.AgentMessage[]> {
    const text = input.newMessages
      .flatMap(({ role, content }) =>
        role === "user" && typeof content === "string" ? [content] : [],
      )
      .join("\n");
    const request = { headers: input.propagationHeaders };
    const messages: scenario.AgentMessage[] = [];

    let turn = this.#record(
      await (this.#session ? this.#session.send(text, request) : this.t.send(text, request)),
    );
    messages.push(...messagesOf(turn));
    for (let round = 0; ; round++) {
      const open = turn.interactions.filter(({ status }) => status === "open");
      if (open.length === 0) return messages;
      if (round === MAX_ANSWER_ROUNDS)
        throw new Error(`The agent still asks for answers after ${MAX_ANSWER_ROUNDS} rounds.`);
      turn = this.#record(await turn.session.respond(await this.#answer(open, turn)));
      messages.push(...messagesOf(turn));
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

function messagesOf(turn: EveEvalTurn): scenario.AgentMessage[] {
  const traceId = traceIdOf(turn);
  const messages: scenario.AgentMessage[] = turn.toolCalls.flatMap((call) => [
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
          output: { type: "json" as const, value: (call.output ?? null) as never },
        },
      ],
    },
  ]);
  return [...messages, { role: "assistant", content: turn.reply ?? "", traceId }];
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
