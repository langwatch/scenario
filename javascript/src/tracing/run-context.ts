/**
 * The tracing and the abort signal of the scenario run the current code belongs to.
 * Code of a run reads both from here, never from the OpenTelemetry globals, so that a run
 * with `tracing: "private"` stays out of a host framework's setup.
 * See specs/run-inside-a-host-framework.feature.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  context as globalContext,
  isSpanContextValid,
  propagation,
  ROOT_CONTEXT,
  trace,
  type Context,
  type Span,
  type SpanOptions,
  type Tracer,
  type TracerProvider as TracerProviderApi,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  AlwaysOnSampler,
  BatchSpanProcessor,
  TracerProvider,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace";
import { LangWatchTraceExporter } from "langwatch/observability";
import { judgeSpanCollector } from "../agents/judge/judge-span-collector";

/** Where the spans of a run go. */
export interface RunTracing {
  readonly provider: TracerProviderApi;
  active(): Context;
  with<T>(context: Context, fn: () => T): T;
  propagationHeaders(): Record<string, string>;
  /** Sends what is left to LangWatch, waiting no longer than the given time. */
  flush(timeoutMs: number): Promise<void>;
}

interface RunScope {
  tracing: RunTracing;
  abortSignal?: AbortSignal;
}

const scopes = new AsyncLocalStorage<RunScope>();

/** The process-wide OpenTelemetry setup, used unless a run asks for its own. */
const globalTracing: RunTracing = {
  get provider() {
    return trace.getTracerProvider();
  },
  active: () => globalContext.active(),
  with: (context, fn) => globalContext.with(context, fn),
  propagationHeaders() {
    const carrier: Record<string, string> = {};
    propagation.inject(globalContext.active(), carrier);
    return carrier;
  },
  flush: () => Promise.resolve(),
};

function currentTracing(): RunTracing {
  return scopes.getStore()?.tracing ?? globalTracing;
}

/** Runs `fn`, and everything it starts, with the given tracing and abort signal. */
export function runInScope<T>(scope: Partial<RunScope>, fn: () => T): T {
  return scopes.run(
    { tracing: scope.tracing ?? globalTracing, abortSignal: scope.abortSignal },
    fn
  );
}

/** The abort signal of the current run. */
export function runAbortSignal(): AbortSignal | undefined {
  return scopes.getStore()?.abortSignal;
}

/** The provider of the current run when it has its own, for libraries that take a tracer. */
export function privateProvider(): TracerProviderApi | undefined {
  const tracing = scopes.getStore()?.tracing;
  return tracing === globalTracing ? undefined : tracing?.provider;
}

/** The OpenTelemetry provider of the current run. */
export function runTracerProvider(): TracerProviderApi {
  return currentTracing().provider;
}

/** The OpenTelemetry context API, for the current run. */
export const runContext = {
  active: (): Context => currentTracing().active(),
  with: <T>(context: Context, fn: () => T): T =>
    currentTracing().with(context, fn),
};

/** W3C trace context headers of the current run's active span; empty when there is none. */
export function runPropagationHeaders(): Record<string, string> {
  return currentTracing().propagationHeaders();
}

/** One context manager for all private runs; it is never registered globally. */
let privateContexts: AsyncLocalStorageContextManager | undefined;

/**
 * A provider of Scenario's own. It joins the trace that is active now, sends to LangWatch when
 * an API key is given, and neither registers anything globally nor touches a provider that is.
 */
export function createPrivateTracing({
  apiKey,
  endpoint,
  projectId,
}: {
  apiKey?: string;
  endpoint?: string;
  projectId?: string;
}): RunTracing {
  const contexts = (privateContexts ??=
    new AsyncLocalStorageContextManager().enable());
  const spanProcessors: SpanProcessor[] = [judgeSpanCollector];
  const sender = apiKey
    ? new BatchSpanProcessor({
        exporter: new LangWatchTraceExporter({ apiKey, endpoint, projectId }),
      })
    : undefined;
  if (sender) spanProcessors.push(sender);
  const provider = new TracerProvider({
    spanProcessors,
    // The judge reads these spans, so an unsampled host trace must not drop them.
    sampler: new AlwaysOnSampler(),
  });

  const host = trace.getSpanContext(globalContext.active());
  const root =
    host && isSpanContextValid(host)
      ? trace.setSpanContext(ROOT_CONTEXT, host)
      : ROOT_CONTEXT;
  const active = () => {
    const current = contexts.active();
    return current === ROOT_CONTEXT ? root : current;
  };

  return {
    provider: {
      getTracer: (...args) => bindTracer(provider.getTracer(...args), contexts, active),
    },
    active,
    with: (context, fn) => contexts.with(context, fn),
    propagationHeaders() {
      const span = trace.getSpanContext(active());
      if (!span || !isSpanContextValid(span)) return {};
      const flags = span.traceFlags.toString(16).padStart(2, "0");
      const state = span.traceState?.serialize();
      return {
        traceparent: `00-${span.traceId}-${span.spanId}-${flags}`,
        ...(state ? { tracestate: state } : {}),
      };
    },
    async flush(timeoutMs) {
      // A failed or slow export never fails the run.
      await provider
        .forceFlush({ timeoutMillis: timeoutMs })
        .catch(() => undefined);
      // Not the provider's shutdown: other runs use judgeSpanCollector.
      void sender?.shutdown().catch(() => undefined);
    },
  };
}

/** A tracer that reads and sets the active span through `contexts` instead of the global API. */
function bindTracer(
  tracer: Tracer,
  contexts: AsyncLocalStorageContextManager,
  active: () => Context
): Tracer {
  const startSpan = (name: string, options?: SpanOptions, parent?: Context) =>
    tracer.startSpan(name, options, parent ?? active());
  function startActiveSpan(name: string, ...args: unknown[]): unknown {
    const fn = args.pop() as (span: Span) => unknown;
    const [options, parent] = args as [SpanOptions?, Context?];
    const from = parent ?? active();
    const span = startSpan(name, options, from);
    return contexts.with(trace.setSpan(from, span), () => fn(span));
  }
  return { startSpan, startActiveSpan: startActiveSpan as Tracer["startActiveSpan"] };
}
