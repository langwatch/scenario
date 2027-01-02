import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentRole } from "../../domain";
import { OpenAIRealtimeAgentAdapter } from "../adapters/openai-realtime";
import { resolveRealtimeUrl } from "../realtime-url";

describe("resolveRealtimeUrl", () => {
  beforeEach(() => {
    vi.stubEnv("OPENAI_BASE_URL", undefined);
    vi.stubEnv("OPENAI_REALTIME_URL", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    [undefined, "api.openai.com"],
    ["https://api.openai.com/v1", "api.openai.com"],
    ["https://eu.api.openai.com/v1", "eu.api.openai.com"],
    ["https://us.api.openai.com/v1/", "us.api.openai.com"],
    ["https://gateway.example/v1", "api.openai.com"],
    ["https://api.openai.com.evil.example/v1", "api.openai.com"],
    ["https://notapi.openai.com/v1", "api.openai.com"],
  ])("with base URL %s dials %s", (baseUrl, host) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("OPENAI_BASE_URL", baseUrl);

    expect(resolveRealtimeUrl(null, "m")).toBe(
      `wss://${host}/v1/realtime?model=m`,
    );
  });

  it("prefers OPENAI_REALTIME_URL over the base URL", () => {
    vi.stubEnv("OPENAI_BASE_URL", "https://eu.api.openai.com/v1");
    vi.stubEnv("OPENAI_REALTIME_URL", "wss://proxy.example/rt?model={model}");

    expect(resolveRealtimeUrl(null, "m")).toBe("wss://proxy.example/rt?model=m");
  });

  it("warns once that audio does not go through a gateway", () => {
    vi.stubEnv("LOG_LEVEL", "warn");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("OPENAI_BASE_URL", "https://user:secret@warned-once.example/v1");

    resolveRealtimeUrl(null, "m");
    resolveRealtimeUrl(null, "m");

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/not through warned-once\.example.*OPENAI_REALTIME_URL/),
    );
    expect(String(warn.mock.calls[0])).not.toContain("secret");
  });

  it("follows the adapter's own mint endpoint", () => {
    const adapter = new OpenAIRealtimeAgentAdapter({
      role: AgentRole.AGENT,
      model: "m",
      mint: { baseUrl: "https://eu.api.openai.com/v1", apiKey: "sk-test" },
    });

    expect(adapter.url).toBe("wss://eu.api.openai.com/v1/realtime?model=m");
  });
});