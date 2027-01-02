/**
 * Realtime Agent Adapter for Scenario Testing
 *
 * Adapts a RealtimeSession to the Scenario framework interface. Create the
 * session with your own session creator, hand it to this adapter, then call
 * `connect()`.
 *
 * This ensures we test the REAL agent, not a mock, using the same session
 * creation pattern as the browser client. `connect()` mints the session
 * credential the same way `OpenAIRealtimeAgentAdapter` does, so a run pointed
 * at a LangWatch AI Gateway is metered there rather than dialing OpenAI with a
 * long-lived provider key.
 */

import { EventEmitter } from "events";
import type { RealtimeSession } from "@openai/agents/realtime";
import type { AssistantModelMessage } from "ai";
import { MessageProcessor } from "./message-processor";
import {
  RealtimeEventHandler,
  type AudioResponseEvent,
} from "./realtime-event-handler";
import { ResponseFormatter } from "./response-formatter";
import type { AgentInput, AgentReturnTypes, AgentRole } from "../../domain";
import { AgentAdapter } from "../../domain/agents";
import { Logger } from "../../utils/logger";
import {
  accumulateRealtimeUsage,
  acquireRealtimeSocketKey,
  reportOpenAIRealtimeUsage,
  resolveRealtimeMintEndpoint,
  zeroRealtimeUsage,
  type RealtimeMintEndpoint,
  type RealtimeUsage,
} from "../../voice/broker";
import { resolveRealtimeUrl } from "../../voice/realtime-url";
import {
  OPENAI_REALTIME_MODEL,
  OPENAI_STT_MODEL,
} from "../../voice/voice-models";

/** The session options `@openai/agents` reads as its older, flat config shape. */
const FLAT_CONFIG_KEYS = [
  "modalities",
  "inputAudioFormat",
  "outputAudioFormat",
  "inputAudioTranscription",
  "turnDetection",
  "inputAudioNoiseReduction",
  "speed",
] as const;

/**
 * Makes {@link OPENAI_STT_MODEL} the session's transcription model when its
 * creator named none. `@openai/agents` falls back to `gpt-4o-mini-transcribe`,
 * which OpenAI shuts down on 26 February 2027. `null` keeps transcription off.
 */
function applyDefaultTranscription(session: RealtimeSession): void {
  const options = session.options as
    | { config?: Record<string, unknown> }
    | undefined;
  if (!options) return;
  const config = options.config ?? {};
  const transcription = { model: OPENAI_STT_MODEL };

  if (FLAT_CONFIG_KEYS.some((key) => config[key] !== undefined)) {
    if (config.inputAudioTranscription !== undefined) return;
    options.config = { ...config, inputAudioTranscription: transcription };
    return;
  }
  const audio = config.audio as
    | { input?: { transcription?: unknown } }
    | undefined;
  if (audio?.input?.transcription !== undefined) return;
  options.config = {
    ...config,
    audio: { ...audio, input: { ...audio?.input, transcription } },
  };
}

/**
 * Configuration for RealtimeAgentAdapter
 */
export interface RealtimeAgentAdapterConfig {
  /**
   * The role of the agent
   */
  role: AgentRole;

  /**
   * A RealtimeSession instance
   *
   * The session should be created using your agent's session creator function.
   * Connect it through the adapter, which mints the session credential and
   * transcribes with {@link OPENAI_STT_MODEL} unless the session names a model.
   *
   * @example
   * ```typescript
   * const session = createVegetarianRecipeSession();
   * const adapter = new RealtimeAgentAdapter({
   *   session,
   *   role: AgentRole.AGENT,
   *   agentName: "Vegetarian Recipe Assistant"
   * });
   * await adapter.connect();
   * ```
   */
  session: RealtimeSession;

  /**
   * Name of the agent (for logging/identification)
   */
  agentName: string;

  /**
   * Timeout for waiting for agent response (ms)
   * @default 30000
   */
  responseTimeout?: number;

  /**
   * Realtime model id the session credential is minted for.
   *
   * Read from the session's own options when omitted, and from
   * {@link OPENAI_REALTIME_MODEL} when the session names none. The gateway
   * prices and budgets the session against this value, so it has to match the
   * model the session actually opens with.
   */
  model?: string;

  /**
   * Where to mint the session credential, overriding `OPENAI_BASE_URL` and
   * `OPENAI_API_KEY`. `false` skips the mint and dials the vendor directly.
   *
   * Same option, same meaning and same default as
   * `OpenAIRealtimeAgentAdapterInit.mint`.
   */
  mint?: Partial<RealtimeMintEndpoint> | false;
}

/**
 * Adapter that connects Scenario testing framework to OpenAI Realtime API
 *
 * This adapter wraps a RealtimeSession to provide the Scenario framework
 * interface. The session is created by your own session creator, so the same
 * creation pattern runs in both browser and tests. `connect()` mints the
 * session credential at `OPENAI_BASE_URL`, which is how a run through a
 * LangWatch AI Gateway gets metered.
 *
 * @example
 * ```typescript
 * // In beforeAll
 * const session = createVegetarianRecipeSession();
 * const adapter = new RealtimeAgentAdapter({
 *   session,
 *   role: AgentRole.AGENT
 * });
 * await adapter.connect();
 *
 * // In test
 * await scenario.run({
 *   agents: [adapter, scenario.userSimulatorAgent()],
 *   script: [scenario.user("quick recipe"), scenario.agent()]
 * });
 *
 * // In afterAll
 * session.close();
 * ```
 */
export class RealtimeAgentAdapter extends AgentAdapter {
  role: AgentRole;
  name: string;

  private session: RealtimeSession;
  private eventHandler: RealtimeEventHandler;
  private messageProcessor = new MessageProcessor();
  private responseFormatter = new ResponseFormatter();
  private audioEvents = new EventEmitter();
  private readonly logger = new Logger("RealtimeAgentAdapter");
  /** The gateway's id for the current session, empty unless a gateway minted it. */
  private brokerSessionId = "";
  /** Where to report the session's usage, set when a gateway minted it. */
  private mintEndpoint: RealtimeMintEndpoint | null = null;
  /** Running usage total for the session, sent when it ends. */
  private sessionUsage: RealtimeUsage | null = null;
  /** Whether the raw transport tap that accumulates usage is attached. */
  private usageTapAttached = false;

  /**
   * Creates a new RealtimeAgentAdapter instance
   *
   * The session can be either connected or unconnected.
   * If unconnected, call connect() before use.
   *
   * @param config - Configuration for the realtime agent adapter
   */
  constructor(private config: RealtimeAgentAdapterConfig) {
    super();
    this.role = this.config.role;
    this.name = this.config.agentName;
    this.session = config.session;
    applyDefaultTranscription(this.session);
    this.eventHandler = new RealtimeEventHandler(this.session);
  }

  /**
   * Whether the live session was minted by a gateway rather than the vendor.
   *
   * Only true after `connect()`, and only when the mint answered with
   * `X-LangWatch-Session-Id`. Configuration cannot set it, because the
   * response is the one thing that cannot be told a lie about what answered.
   */
  get brokered(): boolean {
    return this.brokerSessionId !== "";
  }

  /**
   * Open the session, minting its credential the way every other realtime
   * adapter does.
   *
   * The media websocket runs to OpenAI either way. What changes is the bearer
   * it opens with: `POST ${OPENAI_BASE_URL}/realtime/client_secrets` is
   * OpenAI's own mint path and a LangWatch AI Gateway mirrors it, so pointing
   * `OPENAI_BASE_URL` at a gateway makes the same request check the virtual
   * key's budget and session cap and open one spend record. The socket then
   * carries the ephemeral secret the mint returned, which the `@openai/agents`
   * websocket transport was built to take.
   *
   * An explicit `params.apiKey` skips the mint: the caller has already said
   * which credential to dial with.
   *
   * The socket follows `OPENAI_REALTIME_URL`, or `OPENAI_BASE_URL` when that is
   * a regional OpenAI host. `params.url` wins over both.
   */
  async connect(
    params?: Parameters<RealtimeSession["connect"]>[0] | undefined
  ): Promise<void> {
    const { apiKey, ...rest } = params ?? {};
    this.brokerSessionId = "";
    this.mintEndpoint = null;
    this.sessionUsage = null;
    if (apiKey) {
      await this.session.connect({
        apiKey,
        ...this.socketAddress(params?.model),
        ...rest,
      });
      return;
    }

    // `OPENAI_REALTIME_API_KEY` is the direct-dial fallback, used only when the
    // base URL has no mint route. It is never offered to the mint, because a
    // gateway cannot bill a provider key it did not issue.
    const realtimeKey = process.env.OPENAI_REALTIME_API_KEY;
    const endpoint =
      this.config.mint === false
        ? null
        : resolveRealtimeMintEndpoint(this.config.mint ?? undefined);
    const credential = await acquireRealtimeSocketKey(
      endpoint,
      {
        apiKey: realtimeKey ?? process.env.OPENAI_API_KEY ?? "",
        source:
          realtimeKey !== undefined
            ? "OPENAI_REALTIME_API_KEY"
            : "OPENAI_API_KEY",
      },
      {
        model: this.mintModel(params?.model),
        noCredentialMessage:
          "RealtimeAgentAdapter.connect requires an API key: pass " +
          "params.apiKey, or set OPENAI_API_KEY so the session can be minted " +
          "at OPENAI_BASE_URL, or set OPENAI_REALTIME_API_KEY to dial OpenAI " +
          "directly.",
      },
    );
    this.brokerSessionId = credential.sessionId;
    if (this.brokerSessionId) {
      // A gateway opened a spend record, so this session has to be closed by a
      // report. The total starts at zero so a session that never completes a
      // response still closes, instead of holding one of the key's slots until
      // the gateway's grace expires.
      this.mintEndpoint = endpoint;
      this.sessionUsage = zeroRealtimeUsage();
      this.attachUsageTap();
    }

    try {
      await this.session.connect({
        apiKey: credential.socketKey,
        ...this.socketAddress(params?.model),
        ...rest,
      });
    } catch (error) {
      // The mint booked a session and the socket never opened, so nothing will
      // ever report against it. The total is still the zeros seeded above,
      // which is the truth: an ephemeral credential that opened no socket
      // consumed nothing. Leaving it would hold one of the key's slots until
      // the gateway's grace expires, and book a call that never happened.
      await this.reportUsage();
      throw error;
    }
  }

  /**
   * Accumulates what each response reports, through the SDK's raw event tap.
   *
   * The vendor reports usage per response rather than per session, so the
   * numbers are summed: see {@link accumulateRealtimeUsage}. Attached once,
   * because the transport outlives a single connect and a second listener
   * would count every response twice.
   */
  private attachUsageTap(): void {
    if (this.usageTapAttached) return;
    const transport = (
      this.session as RealtimeSession & {
        transport?: { on?: (event: string, handler: (e: unknown) => void) => void };
      }
    ).transport;
    if (typeof transport?.on !== "function") return;
    this.usageTapAttached = true;
    transport.on("*", (event: unknown) => {
      if (!this.brokerSessionId || !event || typeof event !== "object") return;
      const record = event as Record<string, unknown>;
      if (record.type !== "response.done") return;
      const response = record.response;
      if (!response || typeof response !== "object") return;
      const usage = (response as Record<string, unknown>).usage;
      if (usage && typeof usage === "object") {
        this.sessionUsage = accumulateRealtimeUsage(
          this.sessionUsage,
          usage as RealtimeUsage,
        );
      }
    });
  }

  /**
   * Closes the session's spend record with what the socket measured.
   *
   * Clearing the total first is what makes a second disconnect a no-op, so a
   * session cannot be reported twice.
   */
  private async reportUsage(): Promise<void> {
    if (!this.mintEndpoint || !this.brokerSessionId || !this.sessionUsage) {
      return;
    }
    const usage = this.sessionUsage;
    const sessionId = this.brokerSessionId;
    this.sessionUsage = null;
    await reportOpenAIRealtimeUsage(this.mintEndpoint, {
      sessionId,
      usage,
      onError: (error) =>
        this.logger.debug("voice broker usage report failed", { error }),
    });
  }

  /**
   * The `url` to connect with, when it is not the one `@openai/agents` uses.
   *
   * Only for the websocket transport the session makes itself. A transport
   * object brings its own address, and WebRTC uses a different kind.
   */
  private socketAddress(connectModel?: string): { url?: string } {
    const transport = (
      this.session as RealtimeSession & { options?: { transport?: unknown } }
    ).options?.transport;
    const usesWebSocket =
      transport === "websocket" ||
      (transport === undefined && !("RTCPeerConnection" in globalThis));
    if (!usesWebSocket) return {};
    const { mint } = this.config;
    const url = resolveRealtimeUrl(
      null,
      this.mintModel(connectModel),
      mint ? mint.baseUrl : undefined,
    );
    const isDefault =
      !process.env.OPENAI_REALTIME_URL &&
      url.startsWith("wss://api.openai.com/");
    return isDefault ? {} : { url };
  }

  /**
   * The model the mint is asked for.
   *
   * `connectModel` is `connect({ model })`, which `session.connect` uses for the
   * socket, so the mint has to use it too. A gateway prices and budgets the
   * session against what it was told, and a mint for one model that opens as
   * another bills the wrong thing.
   *
   * Otherwise `RealtimeSession` keeps the model it was built with on its public
   * `options`, so a session created by the caller's own factory needs no second
   * declaration here.
   */
  private mintModel(connectModel?: string): string {
    const sessionModel = (
      this.session as RealtimeSession & { options?: { model?: string } }
    ).options?.model;
    return (
      connectModel ?? this.config.model ?? sessionModel ?? OPENAI_REALTIME_MODEL
    );
  }

  /**
   * Closes the session connection
   */
  async disconnect(): Promise<void> {
    await this.reportUsage();
    this.session.close();
  }

  /**
   * Process input and generate response (implements AgentAdapter interface)
   *
   * This is called by Scenario framework for each agent turn.
   * Handles both text and audio input, returns audio message with transcript.
   *
   * @param input - Scenario agent input with message history
   * @returns Agent response as audio message or text
   */
  async call(input: AgentInput): Promise<AgentReturnTypes> {
    this.logger.debug(`[${this.name}] being called with role: ${this.role}`);

    const latestMessage = input.newMessages[input.newMessages.length - 1];

    if (!latestMessage) {
      return this.handleInitialResponse();
    }

    const audioData = this.messageProcessor.processAudioMessage(
      latestMessage.content
    );
    if (audioData) {
      return this.handleAudioInput(audioData);
    }

    const text = this.messageProcessor.extractTextMessage(
      latestMessage.content
    );
    if (!text) {
      throw new Error("Message has no text or audio content");
    }

    return this.handleTextInput(text);
  }

  /**
   * Handles the initial response when no user message exists
   */
  private async handleInitialResponse(): Promise<AssistantModelMessage> {
    this.logger.debug(`[${this.name}] First message, creating response`);

    const sessionWithTransport = this.session as RealtimeSession & {
      transport?: {
        sendEvent: (event: { type: string; [key: string]: unknown }) => void;
      };
    };

    const transport = sessionWithTransport.transport;
    if (!transport) {
      throw new Error("Realtime transport not available");
    }

    if (!this.eventHandler.isResponseActive()) {
      transport.sendEvent({
        type: "response.create",
      });
    }

    const timeout = this.config.responseTimeout ?? 60000;
    const response = await this.eventHandler.waitForResponse(timeout);

    // Emit audio response event
    this.audioEvents.emit("audioResponse", response);

    return this.responseFormatter.formatInitialResponse(response);
  }

  /**
   * Handles audio input from the user
   */
  private async handleAudioInput(
    audioData: string
  ): Promise<AssistantModelMessage> {
    const sessionWithTransport = this.session as RealtimeSession & {
      transport?: {
        sendEvent: (event: { type: string; [key: string]: unknown }) => void;
      };
    };

    const transport = sessionWithTransport.transport;
    if (!transport) {
      throw new Error("Realtime transport not available");
    }

    // Append audio to input buffer
    transport.sendEvent({
      type: "input_audio_buffer.append",
      audio: audioData,
    });

    // Commit the audio buffer
    transport.sendEvent({
      type: "input_audio_buffer.commit",
    });

    // Trigger response generation — guard against active-response race
    if (!this.eventHandler.isResponseActive()) {
      transport.sendEvent({
        type: "response.create",
      });
    }

    // Wait for audio response
    const timeout = this.config.responseTimeout ?? 60000;
    const response = await this.eventHandler.waitForResponse(timeout);

    // Emit audio response event
    this.audioEvents.emit("audioResponse", response);

    return this.responseFormatter.formatAudioResponse(response);
  }

  /**
   * Handles text input from the user
   */
  private async handleTextInput(text: string): Promise<string> {
    this.session.sendMessage(text);

    // Wait for response
    const timeout = this.config.responseTimeout ?? 30000;
    const response = await this.eventHandler.waitForResponse(timeout);

    // Emit audio response event (Realtime API always responds with audio, even for text input)
    this.audioEvents.emit("audioResponse", response);

    return this.responseFormatter.formatTextResponse(response.transcript);
  }

  /**
   * Subscribe to audio response events
   *
   * @param callback - Function called when an audio response completes
   */
  onAudioResponse(callback: (event: AudioResponseEvent) => void): void {
    this.audioEvents.on("audioResponse", callback);
  }

  /**
   * Remove audio response listener
   *
   * @param callback - The callback function to remove
   */
  offAudioResponse(callback: (event: AudioResponseEvent) => void): void {
    this.audioEvents.off("audioResponse", callback);
  }
}