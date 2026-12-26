/**
 * Where `RealtimeAgentAdapter` opens its socket, against the real
 * `@openai/agents` session. Only the WebSocket constructor is replaced.
 */
import {
  OpenAIRealtimeWebSocket,
  RealtimeAgent,
  RealtimeSession,
} from "@openai/agents/realtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentRole } from "../../domain";
import { RealtimeAgentAdapter } from "../realtime/realtime-agent.adapter";

/** Connects and returns the `url` the transport was given. */
async function connectUrl(
  options: { transport?: OpenAIRealtimeWebSocket } = {},
  params?: { apiKey: string; url?: string },
): Promise<unknown> {
  const session = new RealtimeSession(new RealtimeAgent({ name: "a" }), {
    transport: "websocket",
    model: "m",
    ...options,
  });
  const connect = vi
    .spyOn(session.transport, "connect")
    .mockResolvedValue(undefined);
  await new RealtimeAgentAdapter({
    session,
    role: AgentRole.AGENT,
    agentName: "a",
    mint: false,
  }).connect(params);
  return connect.mock.calls[0]?.[0].url;
}

describe("RealtimeAgentAdapter socket address", () => {
  beforeEach(() => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    vi.stubEnv("OPENAI_REALTIME_URL", undefined);
    vi.stubEnv("OPENAI_BASE_URL", "https://eu.api.openai.com/v1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const EU = "wss://eu.api.openai.com/v1/realtime?model=m";

  it("follows a regional OpenAI base URL", async () => {
    expect(await connectUrl()).toBe(EU);
    expect(await connectUrl({}, { apiKey: "ek_test" })).toBe(EU);
  });

  it("follows OPENAI_REALTIME_URL first", async () => {
    for (const url of [
      "wss://proxy.example/rt",
      "wss://api.openai.com/v1/realtime?call_id=call_1",
    ]) {
      vi.stubEnv("OPENAI_REALTIME_URL", url);

      expect(await connectUrl()).toBe(url);
    }
  });

  it("keeps the address the caller chose", async () => {
    const url = "wss://own.example/rt";

    expect(await connectUrl({}, { apiKey: "ek_test", url })).toBe(url);
    expect(
      await connectUrl({ transport: new OpenAIRealtimeWebSocket({ url }) }),
    ).toBeUndefined();
  });

  it("leaves the default address to the session", async () => {
    vi.stubEnv("OPENAI_BASE_URL", undefined);

    expect(await connectUrl()).toBeUndefined();
  });
});