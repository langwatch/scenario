import { createRequire } from "node:module";
import { describe, it, expect, afterEach } from "vitest";
import { trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { AgentRole, AgentAdapter, AgentInput, AgentReturnTypes } from "../../domain";
import { UserSimulatorAgentAdapter } from "../../domain/agents";
import { user, agent, succeed } from "../../script";
import { ScenarioExecution } from "../scenario-execution";

// @opentelemetry/api >=1.10 ships separate ESM and CJS builds, each with its own
// proxy provider. An OTel SDK loaded as CommonJS registers through the CJS copy.
const cjsTrace = createRequire(import.meta.url)("@opentelemetry/api").trace as typeof trace;

class EchoAgent extends AgentAdapter {
  role = AgentRole.AGENT;
  async call(_input: AgentInput): Promise<AgentReturnTypes> {
    return "echo";
  }
}

class UnusedUser extends UserSimulatorAgentAdapter {
  role = AgentRole.USER;
  async call(_input: AgentInput): Promise<AgentReturnTypes> {
    return "unused";
  }
}

describe("ScenarioExecution tracer", () => {
  let provider: TracerProvider | undefined;

  afterEach(async () => {
    await provider?.shutdown();
    trace.disable();
    cjsTrace.disable();
  });

  describe("when the provider is registered after the execution is built", () => {
    it("records the scenario spans", async () => {
      const execution = new ScenarioExecution(
        { name: "late provider", description: "provider registered after construction", agents: [new EchoAgent(), new UnusedUser()] },
        [user("hello"), agent(), succeed()],
        "test-batch-id"
      );

      const exporter = new InMemorySpanExporter();
      provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
      cjsTrace.setGlobalTracerProvider(provider);

      await execution.execute();

      const names = exporter.getFinishedSpans().map((s) => s.name);
      expect(names).toContain("Scenario Run");
    });
  });
});
