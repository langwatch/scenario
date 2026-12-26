/**
 * The OpenAI Realtime WebSocket address.
 *
 * Overridable per caller and per environment (`OPENAI_REALTIME_URL`), because
 * the socket is not always dialled at OpenAI directly: a proxy in front of it,
 * or a loopback server in a test, both need a different address.
 */
const REALTIME_URL_TEMPLATE = "wss://api.openai.com/v1/realtime?model={model}";

/** Resolves the realtime endpoint from an override, the environment, or the vendor default. */
export function resolveRealtimeUrl(
  override: string | null,
  model: string,
): string {
  const configured = override ?? process.env.OPENAI_REALTIME_URL ?? null;
  if (!configured) return REALTIME_URL_TEMPLATE.replace("{model}", model);
  return configured.includes("{model}")
    ? configured.replace("{model}", model)
    : configured;
}
