/**
 * Models made by AI SDK 7 providers (specification v4), for the AI SDK 6 calls Scenario makes.
 * AI SDK 6 refuses them, so the call and its result are translated.
 * See specs/ai-sdk-7-models.feature.
 */
import type { LanguageModel } from "ai";

type LanguageModelV3 = Extract<LanguageModel, { specificationVersion: "v3" }>;
type CallOptions = Parameters<LanguageModelV3["doGenerate"]>[0];
type GenerateResult = Awaited<ReturnType<LanguageModelV3["doGenerate"]>>;
type Prompt = CallOptions["prompt"];

/**
 * An AI SDK 7 language model, described by its shape so that Scenario needs no
 * dependency on AI SDK 7.
 */
export interface LanguageModelV4 {
  readonly specificationVersion: "v4";
  readonly provider: string;
  readonly modelId: string;
  readonly supportedUrls:
    | PromiseLike<Record<string, RegExp[]>>
    | Record<string, RegExp[]>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doGenerate(options: any): PromiseLike<any>;
}

/** Every model Scenario's agents take: a model id, or a model of AI SDK 5, 6 or 7. */
export type ScenarioModel = LanguageModel | LanguageModelV4;

type FileDataV4 =
  | { type: "data"; data: Uint8Array | string }
  | { type: "url"; url: URL }
  | { type: "reference"; reference: Record<string, string> };

function isLanguageModelV4(model: ScenarioModel): model is LanguageModelV4 {
  return typeof model === "object" && model.specificationVersion === "v4";
}

/** An AI SDK 7 model becomes one AI SDK 6 can call; any other model is returned as it is. */
export function toLanguageModel(model: ScenarioModel): LanguageModel {
  if (!isLanguageModelV4(model)) return model;
  const { provider, modelId, supportedUrls } = model;
  return {
    specificationVersion: "v3",
    provider,
    modelId,
    supportedUrls,
    async doGenerate(options) {
      const result = await model.doGenerate({
        ...options,
        prompt: promptToV4(options.prompt),
      });
      return resultFromV4(result);
    },
    doStream() {
      throw new Error("Scenario does not stream answers from AI SDK 7 models.");
    },
  } satisfies LanguageModelV3;
}

function fileDataToV4(data: Uint8Array | string | URL): FileDataV4 {
  return data instanceof URL
    ? { type: "url", url: data }
    : { type: "data", data };
}

function promptToV4(prompt: Prompt): unknown[] {
  return prompt.map((message) => {
    if (message.role === "system") return message;
    return { ...message, content: message.content.map(promptPartToV4) };
  });
}

function promptPartToV4(
  part: Exclude<Prompt[number], { role: "system" }>["content"][number]
): unknown {
  if (part.type === "file") return { ...part, data: fileDataToV4(part.data) };
  if (part.type === "tool-result" && part.output.type === "content") {
    return {
      ...part,
      output: { ...part.output, value: part.output.value.map(toolOutputToV4) },
    };
  }
  return part;
}

type ToolOutputPart = Extract<
  Extract<
    Extract<Prompt[number], { role: "tool" }>["content"][number],
    { type: "tool-result" }
  >["output"],
  { type: "content" }
>["value"][number];

/** AI SDK 7 has one file part where AI SDK 6 has six. */
function toolOutputToV4(part: ToolOutputPart): unknown {
  const file = (data: FileDataV4, mediaType: string) => ({
    type: "file",
    data,
    mediaType,
    ...("filename" in part && part.filename ? { filename: part.filename } : {}),
    ...(part.providerOptions ? { providerOptions: part.providerOptions } : {}),
  });
  switch (part.type) {
    case "file-data":
    case "image-data":
      return file({ type: "data", data: part.data }, part.mediaType);
    case "file-url":
      return file(
        { type: "url", url: new URL(part.url) },
        "mediaType" in part && typeof part.mediaType === "string"
          ? part.mediaType
          : "application/octet-stream"
      );
    case "image-url":
      return file({ type: "url", url: new URL(part.url) }, "image");
    case "file-id":
    case "image-file-id":
      return file(
        {
          type: "reference",
          reference:
            typeof part.fileId === "string"
              ? { default: part.fileId }
              : part.fileId,
        },
        part.type === "file-id" ? "application/octet-stream" : "image"
      );
    default:
      return part;
  }
}

type FileV4 = { type: "file"; data: FileDataV4 };
type ContentV4 =
  | FileV4
  | { type: "custom" }
  | { type: "reasoning-file" }
  | Exclude<GenerateResult["content"][number], { type: "file" }>;
type GenerateResultV4 = Omit<GenerateResult, "content" | "finishReason"> & {
  content: ContentV4[];
  finishReason: {
    unified: GenerateResult["finishReason"]["unified"] | "interrupted";
    raw: string | undefined;
  };
};

function resultFromV4(result: GenerateResultV4): GenerateResult {
  const { unified, raw } = result.finishReason;
  return {
    ...result,
    content: result.content.flatMap(contentFromV4),
    finishReason: { unified: unified === "interrupted" ? "error" : unified, raw },
  };
}

function contentFromV4(part: ContentV4): GenerateResult["content"] {
  switch (part.type) {
    case "custom":
    case "reasoning-file":
      return [];
    case "file":
      // AI SDK 6 has no form for a generated file that is only a URL.
      return part.data.type === "data"
        ? [{ ...part, data: part.data.data } as GenerateResult["content"][number]]
        : [];
    default:
      return [part];
  }
}
