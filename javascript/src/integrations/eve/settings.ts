import { name, version } from "../../../package.json";

export const SOURCE = "eve";
export const SDK_NAME = name;
export const VERSION = version;

/** Marks the assertions that hold a judge criterion, so a redacted report can leave its text out. */
export const CRITERION_MARK = "langwatch.criterion";

export interface LangWatchOptions {
  /** Defaults to LANGWATCH_API_KEY. */
  apiKey?: string;
  /** Address of LangWatch. Defaults to LANGWATCH_ENDPOINT, then https://app.langwatch.ai. */
  endpoint?: string;
  /** Needed only for keys that reach more than one project. Defaults to LANGWATCH_PROJECT_ID. */
  projectId?: string;
  /**
   * Send only ids, scores, verdicts, durations and trace ids: no messages, replies, criteria or
   * error texts. Set on the reporter, it also covers `simulateUser`.
   */
  redact?: boolean;
}

/**
 * eve can load the config and an eval as separate copies of this module, so the reporter's options
 * are shared through the process instead of a module variable.
 */
const SHARED = Symbol.for("@langwatch/scenario/eve/options");
const store = globalThis as { [SHARED]?: LangWatchOptions };

/** `redact` stays on once any reporter of the process asked for it. */
export function shareOptions(options: LangWatchOptions): void {
  store[SHARED] = { ...options, redact: options.redact || store[SHARED]?.redact };
}

export function sharedOptions(): LangWatchOptions {
  return store[SHARED] ?? {};
}

/** Read when needed: eve loads the project's environment files after it reads the config. */
export function resolveConnection(options: LangWatchOptions) {
  const endpoint =
    options.endpoint || process.env.LANGWATCH_ENDPOINT || "https://app.langwatch.ai";
  return {
    apiKey: options.apiKey || process.env.LANGWATCH_API_KEY,
    endpoint: endpoint.replace(/\/+$/, ""),
    projectId: options.projectId || process.env.LANGWATCH_PROJECT_ID,
  };
}
