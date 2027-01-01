import {
  concatMap,
  catchError,
  defer,
  map,
  of,
  retry,
  Subject,
  Observable,
  Subscription,
  tap,
  timer,
} from "rxjs";
import { EventAlertMessageLogger } from "./event-alert-message-logger";
import { EventReporter } from "./event-reporter";
import { ScenarioEvent, ScenarioEventType } from "./schema";
import { Logger } from "../utils/logger";

/**
 * A 4xx other than request timeout (408) and rate limit (429) is a permanent
 * client error: retrying the identical request can never succeed.
 */
function isPermanentClientError(status: number | undefined): boolean {
  return (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  );
}

/** How many events of one scenario run were posted, and how many LangWatch did not store. */
type RunDelivery = { posted: number; notStored: number; reason?: string };

/**
 * The reason to show for an event that was not stored: the reason the
 * reporter read from the server, else the error itself, with its cause.
 */
function deliveryFailureReason(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  if (typeof reason === "string" && reason.length > 0) return reason;
  if (!(error instanceof Error)) return String(error);
  // Node's fetch says only "fetch failed"; what went wrong is in its cause.
  const cause = causeOf(error);
  return cause ? `${error.message} (${cause})` : error.message;
}

/** An error cause's code, else its message. */
function causeOf(error: Error): string | undefined {
  const cause = error.cause as { code?: unknown; message?: unknown } | undefined;
  if (typeof cause?.code === "string" && cause.code.length > 0) return cause.code;
  if (typeof cause?.message === "string" && cause.message.length > 0) return cause.message;
  return undefined;
}

/** The one line a run shows when LangWatch did not store some of its events. */
export function undeliveredEventsMessage(
  delivery: RunDelivery,
  { drained }: { drained: boolean } = { drained: true },
): string | undefined {
  if (delivery.notStored === 0) return undefined;
  // While events are still in flight, say only what is known so far.
  if (!drained) {
    return `LangWatch did not store ${delivery.notStored} of the ${delivery.posted} events of this scenario run sent so far. Reason: ${delivery.reason}`;
  }
  if (delivery.posted === 1 && delivery.notStored === 1) {
    return `LangWatch did not store the one event of this scenario run, so the run is not in LangWatch. Reason: ${delivery.reason}`;
  }
  if (delivery.notStored === delivery.posted) {
    return `LangWatch did not store any of the ${delivery.posted} events of this scenario run, so the run is not in LangWatch. Reason: ${delivery.reason}`;
  }
  return `LangWatch did not store ${delivery.notStored} of the ${delivery.posted} events of this scenario run. Reason: ${delivery.reason}`;
}

/**
 * Manages scenario event publishing, subscription, and processing pipeline.
 */
export class EventBus {
  /** Total delivery attempts per event, including the first one. */
  private static readonly maxRetries = 3;
  private static registry = new Set<EventBus>();
  private events$ = new Subject<ScenarioEvent>();
  private eventReporter: EventReporter;
  private eventAlertMessageLogger: EventAlertMessageLogger;
  private readonly config: {
    endpoint: string;
    apiKey: string | undefined;
    projectId?: string;
  };
  private processingPromise: Promise<void> | null = null;
  /** Per scenario run, reported once at drain. */
  private deliveries = new Map<string, RunDelivery>();
  /** Set when drain gave up waiting: a refusal after that is shown on its own. */
  private drainGaveUp = false;
  private logger = new Logger("scenario.events.EventBus");
  private static globalListeners: Array<(bus: EventBus) => void> = [];

  constructor(config: { endpoint: string; apiKey: string | undefined; projectId?: string }) {
    this.config = config;
    this.eventReporter = new EventReporter(config);
    this.eventAlertMessageLogger = new EventAlertMessageLogger();
    EventBus.registry.add(this);

    // Notify global listeners
    for (const listener of EventBus.globalListeners) {
      listener(this);
    }
  }

  static getAllBuses(): Set<EventBus> {
    return EventBus.registry;
  }

  static addGlobalListener(listener: (bus: EventBus) => void) {
    EventBus.globalListeners.push(listener);
  }

  /**
   * Publishes an event into the processing pipeline.
   */
  publish(event: ScenarioEvent): void {
    this.logger.debug(`[${event.type}] Publishing event`, {
      event,
    });
    this.events$.next(event);
  }

  /**
   * Begins listening for and processing events.
   * Returns a promise that resolves when a RUN_FINISHED event is fully processed.
   */
  listen(): Promise<void> {
    this.logger.debug("Listening for events");

    if (this.processingPromise) {
      return this.processingPromise;
    }

    this.processingPromise = new Promise<void>((resolve, reject) => {
      this.events$
        .pipe(
          // Retry and error handling are scoped per event: a failed event is
          // retried with backoff and, if it keeps failing, dropped — it never
          // terminates the stream and never takes the events behind it down.
          concatMap((event: ScenarioEvent) =>
            defer(() => this.processEvent(event)).pipe(
              retry({
                count: EventBus.maxRetries - 1,
                delay: (error: unknown, retryCount: number) => {
                  const status = (error as { status?: number }).status;
                  if (isPermanentClientError(status)) {
                    // Retrying a permanent 4xx (other than 408/429) can never
                    // succeed; fail straight through to the drop below.
                    throw error;
                  }
                  this.logger.debug(
                    `[${event.type}] Event delivery failed (attempt ${retryCount}/${EventBus.maxRetries}), retrying`,
                    error
                  );
                  return timer(100 * 2 ** (retryCount - 1));
                },
              }),
              tap(() => this.recordDelivery(event)),
              catchError((error: unknown) => {
                // Debug only: drain says once per run how many events were
                // not stored and why.
                this.logger.debug(
                  `[${event.type}] Dropping event after failed delivery`,
                  error
                );
                this.recordDelivery(event, error);
                return of(void 0);
              }),
              map(() => event)
            )
          )
        )
        .subscribe({
          next: (event: ScenarioEvent) => {
            this.logger.debug(`[${event.type}] Event processed`, { event });
            if (event.type === ScenarioEventType.RUN_FINISHED) {
              resolve();
            }
          },
          error: (error: unknown) => {
            this.logger.error("Error in event stream:", error);
            reject(error);
          },
          // The stream completing means every event was processed or dropped;
          // drain() must resolve here too, not only on RUN_FINISHED, or a
          // dropped RUN_FINISHED would leave drain() waiting on its timeout.
          complete: () => {
            resolve();
          },
        });
    });

    return this.processingPromise;
  }

  /**
   * Posts one event, then settles the watch message before moving on.
   *
   * The watch message is awaited here rather than handed to a `tap`: `tap`
   * drops the promise, so a suite that finishes and exits promptly could kill
   * the process while the browser handoff was still in flight — the run would
   * be reported as opened with no tab to show for it. It runs once per batch
   * and off the scenario's own critical path.
   */
  private async processEvent(event: ScenarioEvent): Promise<void> {
    this.logger.debug(`[${event.type}] Processing event`, { event });
    const result = await this.eventReporter.postEvent(event);

    if (event.type === ScenarioEventType.RUN_STARTED && result.setUrl) {
      // The browser-tab handoff talks to the same LangWatch instance
      // the events were just reported to.
      await this.eventAlertMessageLogger.handleWatchMessage({
        scenarioSetId: event.scenarioSetId,
        scenarioRunId: event.scenarioRunId,
        setUrl: result.setUrl,
        endpoint: this.config.endpoint,
        apiKey: this.config.apiKey,
        projectId: this.config.projectId,
      });
    }
  }

  /** Counts one posted event for its run, and keeps the first reason one was not stored. */
  private recordDelivery(event: ScenarioEvent, failure?: unknown): void {
    if (this.drainGaveUp) {
      if (failure !== undefined) {
        this.logger.warn(
          `LangWatch did not store a ${event.type} event of a scenario run that already ended. Reason: ${deliveryFailureReason(failure)}`,
        );
      }
      return;
    }
    const delivery = this.deliveries.get(event.scenarioRunId) ?? { posted: 0, notStored: 0 };
    delivery.posted += 1;
    if (failure !== undefined) {
      delivery.notStored += 1;
      delivery.reason ??= deliveryFailureReason(failure);
    }
    this.deliveries.set(event.scenarioRunId, delivery);
  }

  /**
   * One line per run whose events LangWatch did not all store. A drain that
   * gave up waiting says only what is known so far, and refusals still to
   * come show one by one.
   */
  private reportUndeliveredEvents({ drained }: { drained: boolean }): void {
    this.drainGaveUp = !drained;
    for (const delivery of this.deliveries.values()) {
      const message = undeliveredEventsMessage(delivery, { drained });
      if (message) this.logger.warn(message);
    }
    this.deliveries.clear();
  }

  /**
   * Stops accepting new events and drains the processing queue.
   * Times out after the specified duration to prevent blocking indefinitely
   * when the events endpoint is slow or unavailable.
   */
  async drain(timeoutMs: number = 300_000): Promise<void> {
    this.logger.debug("Draining event stream");

    // Complete the stream, but don't unsubscribe the Subject itself!!!
    this.events$.complete();

    let drained = true;
    if (this.processingPromise) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.processingPromise,
          new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              drained = false;
              this.logger.warn(
                `LangWatch did not receive every event within ${timeoutMs} ms`
              );
              resolve();
            }, timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }

    this.reportUndeliveredEvents({ drained });

    // A drained bus is finished: drop it from the registry so completed runs
    // do not accumulate for the process lifetime.
    EventBus.registry.delete(this);
  }

  /**
   * Subscribes to an event stream.
   * @param source$ - The event stream to subscribe to.
   */
  subscribeTo(source$: Observable<ScenarioEvent>): Subscription {
    this.logger.debug("Subscribing to event stream");

    return source$.subscribe(this.events$);
  }

  /**
   * Expose the events$ observable for external subscription (read-only).
   */
  get eventsObservable(): Observable<ScenarioEvent> {
    return this.events$.asObservable();
  }
}
