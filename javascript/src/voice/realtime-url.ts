/**
 * The OpenAI Realtime WebSocket address.
 *
 * Follows the base URL when that is an OpenAI host, so a regional host such as
 * `eu.api.openai.com` keeps text and audio in its region. A gateway or proxy
 * only starts the session, and the socket still goes to api.openai.com.
 *
 * Overridable per caller and per environment (`OPENAI_REALTIME_URL`), because
 * the socket is not always dialled at OpenAI directly: a proxy in front of it,
 * or a loopback server in a test, both need a different address.
 */
import { OPENAI_DEFAULT_BASE_URL } from "./broker";
import { Logger } from "../utils/logger";

const logger = Logger.create("OpenAIRealtime");

const VENDOR_HOST = "api.openai.com";

const warnedBaseUrls = new Set<string>();

const hostName = (baseUrl: string) =>
  URL.canParse(baseUrl) ? new URL(baseUrl).hostname : "";

/** The host of an OpenAI base URL, regional ones included, or null for any other server. */
export function openAIHost(baseUrl: string): string | null {
  const hostname = hostName(baseUrl);
  return hostname === VENDOR_HOST || hostname.endsWith(`.${VENDOR_HOST}`)
    ? hostname
    : null;
}

/**
 * Resolves the realtime endpoint from an override, the environment, or the base
 * URL the session is minted at (`OPENAI_BASE_URL` when omitted).
 */
export function resolveRealtimeUrl(
  override: string | null,
  model: string,
  mintBaseUrl?: string,
): string {
  const configured = override ?? (process.env.OPENAI_REALTIME_URL || null);
  if (configured) return configured.replace("{model}", model);

  const baseUrl =
    mintBaseUrl || process.env.OPENAI_BASE_URL || OPENAI_DEFAULT_BASE_URL;
  const host = openAIHost(baseUrl);
  if (!host && !warnedBaseUrls.has(baseUrl)) {
    warnedBaseUrls.add(baseUrl);
    logger.warn(
      `Realtime text and audio go to ${VENDOR_HOST}, not through ` +
        `${hostName(baseUrl) || "the host"} in OPENAI_BASE_URL. ` +
        "Set OPENAI_REALTIME_URL to send them elsewhere.",
    );
  }
  return `wss://${host ?? VENDOR_HOST}/v1/realtime?model=${model}`;
}