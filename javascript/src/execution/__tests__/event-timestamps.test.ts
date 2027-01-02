// Ref: specs/run-inside-a-host-framework.feature
import { describe, expect, it } from "vitest";
import { type AgentAdapter, AgentRole } from "../../domain";
import { type ScenarioEvent, ScenarioEventType } from "../../events";
import { agent, succeed, user } from "../../script";
import { ScenarioExecution } from "../scenario-execution";

const userAgent: AgentAdapter = { role: AgentRole.USER, call: async () => "where is my order" };

const toolAgent: AgentAdapter = {
  role: AgentRole.AGENT,
  call: async () => [
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "1", toolName: "lookup", input: {} }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "1",
          toolName: "lookup",
          output: { type: "text", value: "in transit" },
        },
      ],
    },
    { role: "assistant", content: "It is on its way." },
  ],
};

describe("given an agent that answers with several messages at once", () => {
  /** @scenario A reply of several messages arrives whole */
  it("gives every event its own timestamp", async () => {
    const execution = new ScenarioExecution(
      { name: "order", description: "asks for an order", agents: [userAgent, toolAgent] },
      [user(), agent(), succeed()],
      "test-batch-run-id",
    );
    const events: ScenarioEvent[] = [];
    execution.events$.subscribe((event) => events.push(event));
    await execution.execute();

    const snapshots = events.filter(({ type }) => type === ScenarioEventType.MESSAGE_SNAPSHOT);
    expect(snapshots).toHaveLength(4);
    const times = events.map(({ timestamp }) => timestamp);
    expect(new Set(times).size).toBe(times.length);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });
});
