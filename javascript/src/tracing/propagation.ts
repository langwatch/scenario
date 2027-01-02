import { runPropagationHeaders } from "./run-context";

/**
 * Builds W3C trace context headers from the active OpenTelemetry context.
 *
 * Injects the active context via the globally registered propagator, or the
 * run's own when its tracing is private, producing `traceparent` (and `tracestate` when set). Returns an
 * empty object when no span is active or no propagator is registered.
 *
 * Used to populate {@link AgentInput.propagationHeaders} inside the per-agent
 * call span, so the injected traceparent carries the same trace id that is
 * stamped on the turn's messages.
 */
export function buildPropagationHeaders(): Record<string, string> {
  return runPropagationHeaders();
}
