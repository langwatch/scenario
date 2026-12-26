# @langwatch/eve

Test an [eve](https://github.com/vercel/eve) agent with a simulated user, and get one results page per eval run.

```bash
npm install --save-dev @langwatch/eve
```

Needs eve 1.28 or newer and Node 24 or newer.

## Simulated user

You describe what the user wants. A model plays that user in one eve session, and a judge checks your criteria at the end. Each criterion is a gate of the eval.

```ts
// evals/cancel-order.eval.ts
import { defineEval } from "eve/evals";
import { simulateUser } from "@langwatch/eve/simulate-user";

export default defineEval({
  description: "A customer finds and cancels an order",
  timeoutMs: 120_000,
  async test(t) {
    await simulateUser(t, {
      goal: "find out where order A-1001 is, then cancel it",
      persona: "in a hurry, answers in a few words",
      model: "openai/gpt-6-luna",
      criteria: ["The agent looked the order up before cancelling it", "The order was cancelled"],
    });
    t.calledTool("lookup_order");
  },
});
```

`model` is a model id for the Vercel AI Gateway or a model object of AI SDK 5, 6 or 7. The conversation itself needs no LangWatch account.

| Option | Default | |
| --- | --- | --- |
| `goal` | required | What the user wants |
| `model` | required | Plays the user, and judges unless `judgeModel` is set |
| `persona` | | How the user talks |
| `judgeModel` | `model` | Judges the conversation |
| `criteria` | the user reached the goal | What the judge checks |
| `maxTurns` | `6` | Messages the user sends at most |
| `onInteraction` | | Answers approvals and questions |

It returns `{ success, reasoning, session, turns }`, with the eve session and turns for further assertions. eve's `timeoutMs` also stops the requests to the simulated user's and the judge's models.

### Approvals and questions

When the agent waits for an approval or an answer, the eval fails with the question. Answer it with `onInteraction`:

```ts
await simulateUser(t, {
  goal: "cancel order A-1001",
  model: "openai/gpt-6-luna",
  onInteraction: ({ call }) =>
    call?.name === "cancel_order" ? { optionId: "approve" } : undefined,
});
```

Return `{ optionId }`, `{ text }` or both. Returning nothing fails the eval.

## Results page

```ts
// evals/evals.config.ts
import { defineEvalConfig } from "eve/evals";
import { langwatchReporter } from "@langwatch/eve";

export default defineEvalConfig({ reporters: [langwatchReporter()] });
```

Set `LANGWATCH_API_KEY` and run `eve eval`. The run ends with a link:

```
LangWatch: https://app.langwatch.ai/my-project/experiments/eve-evals?runId=...
```

Every eval is a row with its first message, reply, verdict, scores, cost, duration and trace. Runs with the same `experiment` name are compared on one page. Simulated conversations are under Simulations.

The reporter never fails an eval run. Without a key, or when LangWatch refuses or does not answer, it prints one line. It waits at most 10 seconds in total.

## Options for both

Set them on `langwatchReporter`. `simulateUser` uses the same ones, and can override them.

| Option | Environment variable | |
| --- | --- | --- |
| `apiKey` | `LANGWATCH_API_KEY` | |
| `endpoint` | `LANGWATCH_ENDPOINT` | Your own address when you self-host. Default `https://app.langwatch.ai` |
| `projectId` | `LANGWATCH_PROJECT_ID` | Only for keys that reach more than one project |
| `redact` | | Keep content out of LangWatch, see below |
| `experiment` | | Reporter only. Default `eve-evals` |

## What is sent

With an API key set, eval content is sent by default: messages, replies, tool calls, criteria, reasons and errors.

`langwatchReporter({ redact: true })` sends only eval ids, assertion names, scores, verdicts, durations, costs and trace ids. `simulateUser` then sends nothing. An assertion label you set yourself with `.label()` counts as a name and is sent.

Each eval run you send is tagged as coming from eve, with the add-on version. We count how many projects send such runs and in which weeks. We do not read your evals to do this.
