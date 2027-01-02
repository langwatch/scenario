import { ModelMessage } from "ai";
import { JudgeResult } from "../../../agents";

/**
 * A message an agent returns. `traceId` names the OpenTelemetry trace the reply came from, for
 * an agent that records its own; without it the message belongs to the scenario's trace.
 */
export type AgentMessage = ModelMessage & { traceId?: string };

/**
 * The possible return types from an agent's `call` method.
 * - string | ModelMessage | ModelMessage[]: Agent generated response
 * - JudgeResult: Judge made a final decision
 * - null: Judge wants to continue observing (no decision yet)
 */
export type AgentReturnTypes =
  | string
  | AgentMessage
  | AgentMessage[]
  | JudgeResult
  | null;
