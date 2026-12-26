/**
 * LangWatch models for scenario agents: `langwatch/judge-preview` judges with only a LangWatch
 * API key. It answers the judge's own tool calls on the LangWatch app, at the address
 * LangWatch's own scenario runs use; the AI gateway answers LangWatch models only in a JSON
 * schema and refuses tools. See specs/langwatch-model-prefix.feature.
 */
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { toLanguageModel, type ScenarioModel } from "./ai-sdk-7-model";
import { getEnv } from "../config/env";

export const LANGWATCH_MODEL_PREFIX = "langwatch/";
export const LANGWATCH_JUDGE_MODEL = "langwatch/judge-preview";

const JUDGE_MODEL_ID = "langwatch-judge-preview";
const JUDGE_API_PATH = "/api/judge-preview/v1";

const langwatchModels = new WeakSet<object>();

/**
 * LangWatch Judge (preview) as an AI SDK chat model, from LANGWATCH_API_KEY, LANGWATCH_ENDPOINT
 * and LANGWATCH_PROJECT_ID. Throws, before any call, when it cannot judge.
 *
 * @example
 * judgeAgent({ model: langwatchModel(), criteria: ["Agent looks up the order first"] })
 */
export function langwatchModel(name = "judge-preview"): LanguageModel {
  const id = name.startsWith(LANGWATCH_MODEL_PREFIX)
    ? name
    : `${LANGWATCH_MODEL_PREFIX}${name}`;
  if (id !== LANGWATCH_JUDGE_MODEL) {
    throw new Error(
      `${id} cannot judge scenarios. The judge takes ${LANGWATCH_JUDGE_MODEL}, LangWatch Judge (preview).`
    );
  }
  const env = getEnv();
  if (!env.LANGWATCH_API_KEY) {
    throw new Error(
      `${id} needs a LangWatch API key: set LANGWATCH_API_KEY (and LANGWATCH_ENDPOINT for a self-hosted LangWatch).`
    );
  }
  const endpoint = env.LANGWATCH_ENDPOINT.replace(/\/+$/, "");
  const provider = createOpenAI({
    baseURL: `${endpoint}${JUDGE_API_PATH}`,
    apiKey: env.LANGWATCH_API_KEY,
    ...(env.LANGWATCH_PROJECT_ID
      ? { headers: { "X-Project-Id": env.LANGWATCH_PROJECT_ID } }
      : {}),
  });
  // The chat route: the endpoint answers chat completions only, never Responses.
  const model = provider.chat(JUDGE_MODEL_ID);
  langwatchModels.add(model);
  return model;
}

/** Whether a model is a LangWatch model: a `langwatch/` id or one `langwatchModel()` made. */
export function isLangwatchModel(model: unknown): boolean {
  if (typeof model === "string") return model.startsWith(LANGWATCH_MODEL_PREFIX);
  return typeof model === "object" && model !== null && langwatchModels.has(model);
}

/** A `langwatch/` id becomes its AI SDK model; any other model is prepared for the call. */
export function resolveLangwatchModel(model: ScenarioModel): LanguageModel {
  return typeof model === "string" && model.startsWith(LANGWATCH_MODEL_PREFIX)
    ? langwatchModel(model)
    : toLanguageModel(model);
}

/** Throws, before any call, when an agent that writes plain text is given a LangWatch model. */
export function refuseLangwatchModelFor({
  model,
  agent,
}: {
  model: unknown;
  agent: string;
}): void {
  if (!isLangwatchModel(model)) return;
  throw new Error(
    `LangWatch models only judge scenarios, answering in a JSON schema or with the judge's verdict, never with a message. Use your own model for the ${agent} (for example openai("gpt-6-luna")), and keep ${LANGWATCH_JUDGE_MODEL} on the judge agent.`
  );
}
