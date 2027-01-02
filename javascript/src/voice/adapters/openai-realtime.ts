/**
 * OpenAIRealtimeAgentAdapter — direct-to-model adapter where the model
 * IS the agent (or, when `role=AgentRole.USER`, the voice-enabled user
 * simulator).
 *
 * Port of `python/scenario/voice/adapters/openai_realtime.py` (source §5.6
 * and §7.2 L1164-1171). Unlike the wrapper adapters (Pipecat, Twilio,
 * etc.), this adapter speaks the OpenAI Realtime wire protocol itself.
 *
 * Wire protocol (GA, post-2026-05-22 — the Beta surface is gone):
 * - Endpoint: `wss://api.openai.com/v1/realtime?model=<model>`
 * - Headers: `Authorization: Bearer <api_key>` (the `OpenAI-Beta: realtime=v1`
 *   opt-in is rejected outright by the GA endpoint).
 * - On connect: emit `session.update` with `session.type: "realtime"`,
 *   audio formats under `session.audio.{input,output}.format`, voice under
 *   `session.audio.output.voice`, transcription/turn_detection nested
 *   under `session.audio.input`.
 * - Send audio: `input_audio_buffer.append` with base64-encoded PCM16.
 * - Receive audio: loop over server events until
 *   `response.output_audio.delta` (Beta-era `response.audio.delta` is
 *   also accepted); return decoded PCM16. Transcript events update
 *   instance attributes.
 * - Send text (role=USER): `conversation.item.create` (input_text) then
 *   `response.create`.
 */

import type { ModelMessage, ToolModelMessage, ToolResultPart } from "ai";
import WebSocket, { type RawData } from "ws";
import type { AgentReturnTypes, AgentInput } from "../../domain/agents";

import { AgentRole } from "../../domain/agents";
import { Logger } from "../../utils/logger";
import { VoiceAgentAdapter } from "../adapter";
import { AudioChunk } from "../audio-chunk";
import {
  accumulateRealtimeUsage,
  acquireRealtimeSocketKey,
  reportOpenAIRealtimeUsage,
  resolveRealtimeMintEndpoint,
  zeroRealtimeUsage,
  type RealtimeMintEndpoint,
  type RealtimeUsage,
} from "../broker";
import { AdapterCapabilities } from "../capabilities";
import { createAudioMessage, extractAudio } from "../messages";
import { resolveRealtimeUrl } from "../realtime-url";
import { currentSpan, setSpanAttributes, voiceSpan } from "../telemetry";
import { OPENAI_REALTIME_MODEL, OPENAI_STT_MODEL } from "../voice-models";

// LOG_LEVEL-gated logger so the degraded-path debug line below doesn't bypass
// the repo Logger (the rest of this file has zero direct console calls).
// Silent by default for library callers; matches how the Twilio adapter routes
// its operational signals through a Logger instead of bare console.* calls.
const logger = Logger.create("OpenAIRealtimeAgentAdapter");

/**
 * One logical realtime function call, accumulated across the several wire
 * events that describe it (Issue #630). `name`/`args` fill in as the
 * streaming-args deltas and the output-item shell arrive; `args` is the raw
 * JSON arguments STRING (never parsed-and-reraised — AC7).
 */
interface ToolCallAccumulator {
  name: string | null;
  args: string;
}

/** A finalized realtime function call for the current turn (Issue #630). */
interface CompletedToolCall {
  /** The Realtime `call_id`, used as the AI-SDK `toolCallId`. */
  id: string;
  /** Function name (`""` if the wire never carried one). */
  name: string;
  /** Raw JSON arguments string — `"{}"` when absent, verbatim when malformed. */
  arguments: string;
}

/**
 * Realtime tool definition — structural shape passed through to the
 * `session.update` payload. Tightened from `unknown[]` so call-site typos
 * surface at compile time; extra fields are still allowed via the
 * intersection index signature.
 */
export type RealtimeToolDef = {
  type: "function";
  name: string;
  description?: string;
  parameters?: unknown;
} & Record<string, unknown>;

export interface OpenAIRealtimeAgentAdapterInit {
  /** Realtime model id. Defaults to {@link OPENAI_REALTIME_MODEL}. */
  model?: string;
  /** Voice id (e.g. "alloy", "marin"). */
  voice?: string;
  /** System instructions passed via `session.update`. */
  instructions?: string;
  /** Tool definitions passed straight through to the Realtime session. */
  tools?: RealtimeToolDef[];
  /**
   * Explicit API key for dialing the vendor directly; falls back to
   * `process.env.OPENAI_REALTIME_API_KEY`, then `process.env.OPENAI_API_KEY`.
   *
   * This key is only used when the session is not minted, so it matters when
   * `OPENAI_BASE_URL` points at an endpoint with no mint route. See `mint`.
   */
  apiKey?: string;
  /**
   * `AGENT` (default) makes the model the agent under test. `USER` turns
   * it into the voice-enabled user simulator — scripted `user("text")`
   * steps route through `sendText` and bypass the TTS pipeline.
   */
  role?: AgentRole;
  /**
   * Override the Realtime endpoint URL. Defaults to
   * `wss://api.openai.com/v1/realtime?model=<model>`. Lets tests point at
   * a loopback WS server without subclassing the adapter.
   */
  url?: string;
  /**
   * Optional factory that creates the WebSocket instead of `new WebSocket(url,
   * headers)`. Intended for testing — lets tests inject a fake WS without
   * subclassing or monkey-patching. The factory receives the resolved URL and
   * Authorization header value.
   */
  wsFactory?: (url: string, authHeader: string) => WebSocket;
  /**
   * Where to mint the session credential, overriding `OPENAI_BASE_URL` and
   * `OPENAI_API_KEY`. `false` skips the mint and dials the vendor directly.
   *
   * `POST /v1/realtime/client_secrets` is OpenAI's own path, and a LangWatch
   * AI Gateway mirrors it, so the same request works against either. Against
   * OpenAI it returns an ephemeral client secret. Against a gateway it also
   * checks the virtual key's budget and open-session cap and opens one spend
   * record, naming the session on the `X-LangWatch-Session-Id` response
   * header. Usage is reported back only when that header is present.
   *
   * The media socket runs to the vendor either way, so latency and the wire
   * protocol do not change.
   */
  mint?: Partial<RealtimeMintEndpoint> | false;
}

/**
 * Exercise OpenAI's Realtime API as either the agent under test
 * (`role=AGENT`, default) or as the voice-enabled user simulator
 * (`role=USER`, per §7.2 L1164-1171).
 *
 * When `role=USER`, scripted `user("text")` steps route text through the
 * realtime session's text-input channel rather than triggering TTS.
 *
 * Transcript observability:
 * - `lastUserTranscript` — set from
 *   `conversation.item.input_audio_transcription.completed`
 * - `lastAgentTranscript` — accumulated from
 *   `response.audio_transcript.delta` / reset on done
 */
export class OpenAIRealtimeAgentAdapter extends VoiceAgentAdapter {
  override readonly hearsWhileTalking = false;
  override readonly dropsCancelledReply = true;
  readonly capabilities: AdapterCapabilities = new AdapterCapabilities({
    streamingTranscripts: true,
    nativeVad: true,
    dtmf: false,
    // OpenAI Realtime exposes `response.cancel` as a first-class interrupt
    // — the model stops generating immediately. Mapped in `interrupt()`.
    interruption: true,
    inputFormats: ["pcm16/24000"],
    outputFormats: ["pcm16/24000"],
  });

  readonly model: string;
  readonly voice: string;
  readonly instructions: string;
  readonly tools: RealtimeToolDef[];
  override role: AgentRole;

  /** Most recent user-side transcript from the input transcription. */
  lastUserTranscript: string | null = null;
  /** Most recent finalized agent transcript (post `audio_transcript.done`). */
  lastAgentTranscript: string | null = null;

  private readonly _apiKey: string;
  private readonly _apiKeySource: string;
  private readonly _urlOverride: string | null;
  /** Where to mint, or null when there is no key to mint with. */
  private readonly _mint: RealtimeMintEndpoint | null;
  /** The gateway's id for the current session, empty unless a gateway minted it. */
  private _brokerSessionId = "";
  /** Running usage total for the session, sent when it ends. */
  private _sessionUsage: RealtimeUsage | null = null;
  private readonly _wsFactory:
    | ((url: string, authHeader: string) => WebSocket)
    | null;
  private _ws: WebSocket | null = null;
  // Streaming agent transcript buffer — accumulates deltas, flushed on done.
  private _agentTranscriptBuf = "";
  // Bytes appended to `input_audio_buffer` since the last commit. Non-zero
  // means `receiveAudio` must commit + request a response before awaiting.
  private _pendingAudioBytes = 0;
  // Inbound event queue + waiter handle. Bridges the `ws` callback-style
  // API into the awaitable loop in `receiveAudio`.
  private readonly _eventQueue: unknown[] = [];
  private _waitResolve: ((evt: unknown) => void) | null = null;
  private _waitReject: ((err: Error) => void) | null = null;
  private _closeReason: Error | null = null;

  // --- Issue #630: realtime function-call (tool-call) surfacing ---
  // In-progress function calls keyed by call_id, assembled from the streaming
  // `response.function_call_arguments.delta`/`.done` events and the
  // `response.output_item.added`/`.done` (function_call item) events.
  // receiveAudio() returns an AudioChunk, so it can't carry tool calls in its
  // return value — instead the function-call branches accumulate here and the
  // overridden call() drains them into the run's messages.
  private _toolCallAccumulators = new Map<string, ToolCallAccumulator>();
  // Finalized calls for the CURRENT turn, in arrival order. Reset at the start
  // of each call() so calls never leak across turns (mirrors the transcript
  // reset). De-duplicated on call_id so each call yields exactly one entry (AC6).
  private _completedToolCalls: CompletedToolCall[] = [];

  // --- Issue #662: response-lifecycle guard ---
  // True while the server has an active response in progress (set on
  // response.created, cleared on response.done / response.cancelled).
  // Prevents double-firing response.create from the receiveAudio preamble
  // or sendText while a response is already streaming.
  private _responseActive = false;
  // Set by interrupt(): the sound of the cancelled reply that is still on its
  // way is dropped, or the next turn would play it as the answer.
  private _cancelling = false;
  // Set to true by receiveAudio preamble or sendText when a response.create
  // was deferred due to _responseActive. Consumed (fired + cleared) by the
  // response.done / response.cancelled branch in the receiveAudio loop.
  private _deferredResponseCreate = false;

  constructor(init: OpenAIRealtimeAgentAdapterInit = {}) {
    super();
    this.model = init.model ?? OPENAI_REALTIME_MODEL;
    this.voice = init.voice ?? "alloy";
    this.instructions = init.instructions ?? "";
    this.tools = init.tools ?? [];
    this.role = init.role ?? AgentRole.AGENT;
    // The fallback key for dialing the vendor directly: explicit param, then
    // OPENAI_REALTIME_API_KEY, then OPENAI_API_KEY. OPENAI_REALTIME_API_KEY
    // exists so a deployment whose OPENAI_API_KEY is a virtual key can still
    // hold a real provider key for this socket.
    //
    // A minted session uses none of these on the socket. It dials with the
    // ephemeral secret the mint returned, so a long-lived key never reaches
    // the socket. See `mint`.
    this._apiKey =
      init.apiKey ??
      process.env.OPENAI_REALTIME_API_KEY ??
      process.env.OPENAI_API_KEY ??
      "";
    // Which of the three the key came from. Only used to name it in the
    // direct-dial warning, where naming the wrong one sends the reader to a
    // variable that is not set.
    this._apiKeySource =
      init.apiKey !== undefined
        ? "the apiKey passed to the adapter"
        : process.env.OPENAI_REALTIME_API_KEY !== undefined
          ? "OPENAI_REALTIME_API_KEY"
          : "OPENAI_API_KEY";
    this._urlOverride = init.url ?? null;
    this._wsFactory = init.wsFactory ?? null;
    this._mint =
      init.mint === false
        ? null
        : resolveRealtimeMintEndpoint(init.mint ?? undefined);
  }

  get url(): string {
    return resolveRealtimeUrl(
      this._urlOverride,
      this.model,
      this._mint?.baseUrl,
    );
  }

  /**
   * Whether the live session was minted by a gateway rather than the vendor.
   *
   * Only true after `connect()`, and only when the mint answered with
   * `X-LangWatch-Session-Id`. Configuration cannot set it, because the
   * response is the one thing that cannot be told a lie about what answered.
   */
  get brokered(): boolean {
    return this._brokerSessionId !== "";
  }

  /** Hide the API key when this object lands in error messages or logs. */
  toString(): string {
    return (
      `OpenAIRealtimeAgentAdapter(model='${this.model}', ` +
      `voice='${this.voice}', role='${this.role}', api_key='***')`
    );
  }

  // call() is overridden below (Issue #630) to append realtime tool calls
  // after the inherited audio turn. The audio loop itself is still driven by
  // the base defaultVoiceCall via super.call() (Gap #11).

  // ------------------------------------------------------------ lifecycle

  /** Open the Realtime WebSocket and send the initial `session.update`. */
  async connect(): Promise<void> {
    // Issue #662 / reconnect hygiene: a reused adapter instance must start each
    // connection with a clean slate. Clear session-lifecycle state left over
    // from a prior connection — the guard flags AND `_closeReason` (which
    // `_nextEvent` rejects on immediately, so resetting the guard flags alone
    // would leave a reconnected adapter unable to receive).
    this._responseActive = false;
    this._deferredResponseCreate = false;
    this._closeReason = null;

    this._brokerSessionId = "";
    this._sessionUsage = null;

    // The socket's bearer is the ephemeral secret the mint returned: a
    // credential for exactly this call, so no long-lived key reaches the
    // socket. Whether OpenAI or a gateway answers the mint is a property of
    // OPENAI_BASE_URL, not of this adapter. `acquireRealtimeSocketKey` holds
    // the mint-or-dial rule for every adapter that opens a realtime socket.
    const credential = await acquireRealtimeSocketKey(
      this._mint,
      { apiKey: this._apiKey, source: this._apiKeySource },
      {
        model: this.model,
        noCredentialMessage:
          "OpenAIRealtimeAgentAdapter: no API key. Set OPENAI_API_KEY or " +
          "pass `{ apiKey }` to the constructor.",
      },
    );
    const socketKey = credential.socketKey;
    if (credential.minted) {
      this._brokerSessionId = credential.sessionId;
      // Start the session's total at zero rather than at nothing. A session
      // that never completes a response captures no usage, and a total of null
      // means disconnect() reports nothing at all, which leaves the record open
      // and holding one of the key's slots until the gateway's grace expires.
      // Zero is also the truth for a session that did no work.
      if (this._brokerSessionId) this._sessionUsage = zeroRealtimeUsage();
      setSpanAttributes(currentSpan(), {
        "voice.realtime.brokered": this.brokered,
        "voice.realtime.session_id": credential.sessionId,
      });
    }
    // No `OpenAI-Beta: realtime=v1` header — that opt-in is the deprecated
    // Beta. The GA endpoint at `/v1/realtime` rejects the header outright
    // with "The Realtime Beta API is no longer supported." (observed in
    // CI 2026-05-22). Python parity is intentionally broken here; track
    // for back-port.
    const authHeader = `Bearer ${socketKey}`;
    const ws = this._wsFactory
      ? this._wsFactory(this.url, authHeader)
      : new WebSocket(this.url, { headers: { Authorization: authHeader } });

    try {
      await new Promise<void>((resolve, reject) => {
        const onOpen = () => {
          ws.off("error", onError);
          resolve();
        };
        const onError = (err: Error) => {
          ws.off("open", onOpen);
          reject(err);
        };
        ws.once("open", onOpen);
        ws.once("error", onError);
      });
    } catch (error) {
      // The mint booked a session and the socket never opened, so nothing
      // will ever report against it. Closing it at zero is the truth: an
      // ephemeral secret that opened no socket used nothing. Leaving it open
      // would hold one of the key's session slots until the gateway's own
      // window expires, and book a call that never happened.
      await this._reportUsage();
      throw error;
    }

    ws.on("message", (raw: RawData) => this._handleMessage(raw));
    ws.on("close", () => {
      const err = new Error("OpenAIRealtimeAgentAdapter: socket closed");
      this._closeReason = err;
      if (this._waitReject) {
        const reject = this._waitReject;
        this._waitResolve = null;
        this._waitReject = null;
        reject(err);
      }
    });
    ws.on("error", (err: Error) => {
      this._closeReason = err;
      if (this._waitReject) {
        const reject = this._waitReject;
        this._waitResolve = null;
        this._waitReject = null;
        reject(err);
      }
    });

    this._ws = ws;

    // Configure session per the GA Realtime spec (RealtimeSessionCreateRequest
    // in openai-node `realtime.ts`): `session.type` discriminates the
    // session kind; audio formats live under `session.audio.{input,output}`;
    // turn detection sits under `session.audio.input` so it can be `null`
    // (which puts us in control of turn boundaries — we call commit +
    // response.create after each sendAudio).
    const sessionConfig: Record<string, unknown> = {
      type: "realtime",
      model: this.model,
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24000 },
          // Deliberate STT lock: the Realtime API's `input.transcription.model`
          // accepts only transcription-class models. `gpt-transcribe` starts
          // once a turn is committed, which is how this adapter ends every
          // turn, and it needs a WebSocket. It is NOT exposed as an adapter constructor option
          // because the Realtime session already transcribes the user's audio
          // internally — this field only controls the *inline transcript* side
          // channel, which OPENAI_STT_MODEL is already the current-gen choice
          // for. Callers who need a different model must subclass the adapter.
          transcription: { model: OPENAI_STT_MODEL },
          turn_detection: null,
        },
        output: {
          format: { type: "audio/pcm", rate: 24000 },
          voice: this.voice,
        },
      },
    };
    if (this.instructions) sessionConfig.instructions = this.instructions;
    if (this.tools.length > 0) sessionConfig.tools = this.tools;

    ws.send(JSON.stringify({ type: "session.update", session: sessionConfig }));

    // Stamp realtime-specific attrs onto the active voice.adapter.connect span
    // (opened by the executor connect loop). Base spans are name-owned; the
    // adapter contributes attributes, never a parallel span name (mirrors
    // ElevenLabs stamping voice.elevenlabs.agent_id).
    setSpanAttributes(currentSpan(), {
      "voice.realtime.model": this.model,
      "voice.realtime.voice": this.voice,
      "voice.realtime.session_type": "realtime",
      "voice.realtime.tool_count": this.tools.length,
    });
  }

  /** Whether the Realtime WebSocket is open (Gap #11). */
  override isConnected(): boolean {
    return this._ws !== null;
  }

  /** Close the WebSocket if open. */
  async disconnect(): Promise<void> {
    const ws = this._ws;
    if (!ws) return;
    this._ws = null;
    // Report before tearing the socket down. OpenAI reports usage over that
    // socket, so this is the only path by which the numbers reach the
    // gateway; a session that never reports settles as cost-unknown on the
    // gateway's grace rather than being lost.
    await this._reportUsage();
    // Issue #662: clear response-lifecycle guard state on teardown so a
    // reused adapter instance does not carry a stale active/deferred flag
    // into its next connection.
    this._responseActive = false;
    this._deferredResponseCreate = false;
    this._cancelling = false;
    // Synchronously fail any in-flight receiveAudio waiter so callers
    // unblock immediately on disconnect — don't rely on the async close
    // handler firing first. Also drain queued events: a partially-
    // delivered response is no longer reachable across a closed socket.
    const closeErr = new Error("OpenAIRealtimeAgentAdapter: disconnected");
    this._closeReason = closeErr;
    this._eventQueue.length = 0;
    if (this._waitReject) {
      const reject = this._waitReject;
      this._waitResolve = null;
      this._waitReject = null;
      reject(closeErr);
    }
    try {
      ws.close();
    } catch {
      // Best-effort: connection may already be half-closed or in an error
      // state when disconnect() is called. We're tearing down regardless;
      // propagating here would just leak the WS reference.
    }
  }

  // ------------------------------------------------------------------- I/O

  /**
   * Append a PCM16 audio chunk to the model's input audio buffer.
   *
   * Only emits `input_audio_buffer.append` — commit + response are deferred
   * to the next `receiveAudio` call. The executor may call `sendAudio` many
   * times for a single user turn (TTS streams audio as chunks); committing
   * per-chunk would confuse the server with sub-second turn boundaries.
   */
  async sendAudio(chunk: AudioChunk): Promise<void> {
    if (!this._ws) {
      throw new Error("OpenAIRealtimeAgentAdapter: not connected");
    }
    const b64 = Buffer.from(chunk.data).toString("base64");
    this._ws.send(
      JSON.stringify({ type: "input_audio_buffer.append", audio: b64 }),
    );
    this._pendingAudioBytes += chunk.data.length;
  }

  /**
   * Send `response.cancel` — the OpenAI Realtime API's first-class
   * interrupt. The model stops generating audio and text immediately. No
   * timing race against VAD: deterministic stop, then the next user turn
   * flows normally through `sendAudio` + `receiveAudio`.
   */
  async interrupt(): Promise<void> {
    if (!this._ws) {
      throw new Error("OpenAIRealtimeAgentAdapter: not connected");
    }
    this._cancelling = this._responseActive;
    this._ws.send(JSON.stringify({ type: "response.cancel" }));
  }

  /**
   * Commit any pending audio, request a response, and return the first
   * audio chunk the model produces.
   *
   * Loops over incoming events until a `response.output_audio.delta`
   * event arrives, then returns decoded PCM16. Transcript events update
   * `lastUserTranscript` / `lastAgentTranscript`. An `error` event throws.
   *
   * GA event names are `response.output_audio[_transcript].{delta,done}`
   * (the Beta `response.audio[_transcript].*` names are dead). We accept
   * both so back-port to a Beta endpoint stays trivial; production hits
   * the GA path.
   */
  async receiveAudio(timeout: number): Promise<AudioChunk> {
    if (!this._ws) {
      throw new Error("OpenAIRealtimeAgentAdapter: not connected");
    }

    if (this._pendingAudioBytes > 0) {
      this._ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      if (this._responseActive) {
        this._deferredResponseCreate = true;
      } else {
        this._ws.send(JSON.stringify({ type: "response.create" }));
      }
      this._pendingAudioBytes = 0;
    }

    const deadline = Date.now() + timeout * 1000;
    // Single source of truth for the timeout: `_nextEvent` arms a timer
    // against `remaining` and rejects with the timeout error when it
    // fires. The outer-loop guard is redundant — the inner timer always
    // wins the race.
    while (true) {
      const remaining = deadline - Date.now();
      const event = await this._nextEvent(remaining);
      const etype = (event as { type?: string }).type ?? "";

      if (
        etype === "response.output_audio.delta" ||
        etype === "response.audio.delta"
      ) {
        if (this._cancelling) continue;
        const delta = (event as { delta?: string }).delta ?? "";
        // PCM16 invariant: even byte count. The AudioChunk constructor
        // throws on odd-byte buffers — surface the upstream codec bug
        // there rather than silently truncating here.
        return new AudioChunk({ data: new Uint8Array(Buffer.from(delta, "base64")) });
      }

      if (
        etype === "response.output_audio_transcript.delta" ||
        etype === "response.audio_transcript.delta"
      ) {
        this._agentTranscriptBuf += (event as { delta?: string }).delta ?? "";
      } else if (
        etype === "response.output_audio_transcript.done" ||
        etype === "response.audio_transcript.done"
      ) {
        if (this._cancelling) continue;
        const transcript =
          (event as { transcript?: string }).transcript ?? "";
        if (transcript) {
          this.lastAgentTranscript = transcript;
        } else if (this._agentTranscriptBuf) {
          this.lastAgentTranscript = this._agentTranscriptBuf;
        }
        this._agentTranscriptBuf = "";
      } else if (
        etype === "conversation.item.input_audio_transcription.completed"
      ) {
        this.lastUserTranscript =
          (event as { transcript?: string }).transcript ?? "";
      } else if (etype === "response.function_call_arguments.delta") {
        // Issue #630: streaming arguments fragment for a function call.
        // Accumulate per call_id; finalized on `.done` or the output_item form.
        const e = event as { call_id?: string; delta?: string };
        this._accumulateToolCallDelta(e.call_id ?? "", e.delta ?? "");
      } else if (etype === "response.function_call_arguments.done") {
        // Issue #630: streaming-args path complete. `name` is typically NOT on
        // this event (it arrives via the output_item) — resolved from the
        // accumulator inside finalize. A missing call_id degrades safely (AC7).
        const e = event as {
          call_id?: string;
          name?: string;
          arguments?: string;
        };
        this._finalizeToolCall(e.call_id, e.name, e.arguments);
      } else if (
        etype === "response.output_item.added" ||
        etype === "response.output_item.done"
      ) {
        // Issue #630: the output-item form carries the authoritative `name` +
        // `call_id` (and, on `.done`, the full `arguments`). Non-function items
        // (e.g. an audio message item) are benign housekeeping — fall through.
        const item =
          (event as { item?: { type?: string } }).item ?? {};
        if (item && item.type === "function_call") {
          const fc = item as {
            call_id?: string;
            name?: string;
            arguments?: string;
          };
          if (etype === "response.output_item.added") {
            // Shell arrives before args stream — record the name so a later
            // delta/done can attach to it. Do not finalize yet.
            this._noteToolCallName(fc.call_id ?? "", fc.name);
          } else {
            // `.done`: authoritative full call. Finalize (idempotent on call_id
            // — merges with any streaming-args entry, AC6).
            this._finalizeToolCall(fc.call_id, fc.name, fc.arguments);
          }
        }
      } else if (etype === "response.created") {
        // R2 marker: record the response start on the active voice.audio.receive
        // span. Two of receiveAudio's three callers run inside that span's
        // ambient context — the AGENT base drain and the autonomous-USER
        // voice.audio.receive wrapper in _autonomousUserTurn — so the marker
        // lands there. The third caller, the scripted speakUserTurn/
        // _drainSpokenTurn path, is deliberately unwrapped (scope guard):
        // currentSpan() is root/undefined there, so the optional chain no-ops.
        currentSpan()?.addEvent("voice.realtime.response.created");
        this._responseActive = true;
      } else if (etype === "response.done" || etype === "response.cancelled") {
        this._responseActive = false;
        const endsCancelledTurn = this._cancelling && !this._deferredResponseCreate;
        if (this._cancelling) this._agentTranscriptBuf = "";
        this._cancelling = false;
        if (this._deferredResponseCreate) {
          this._ws.send(JSON.stringify({ type: "response.create" }));
          this._deferredResponseCreate = false;
          // Eager set (unlike the preamble/sendText sites, which let the server's
          // `response.created` echo flip the flag): this branch can `return` right
          // below via the tool-only early-exit BEFORE the loop ever reads the echo,
          // so without setting it here a follow-up send would see false and
          // double-fire. Mirrors Python (openai_realtime.py response.done handler).
          this._responseActive = true;
        }
        // R2 markers: record the response terminal as a span event and stamp the
        // FINAL tool-call count onto the active voice.audio.receive span. Done
        // BEFORE the tool-only empty-chunk return below so the count reflects THIS
        // response — set even when 0, for every response.done/.cancelled actually
        // observed. A drain that ends on tail-silence before a terminal event is
        // processed won't stamp it (pre-existing drain timing, not new here).
        currentSpan()?.addEvent(`voice.realtime.${etype}`);
        setSpanAttributes(currentSpan(), {
          "voice.realtime.tool_call_count": this._completedToolCalls.length,
        });
        // Issue #646: a tool-only turn (function call, NO audio delta) would
        // otherwise loop here forever and hit the receiveAudio timeout — the
        // accumulated tool call is parsed but never returned. When the response
        // is done and >=1 tool call has been finalized this turn, return an
        // empty chunk so the base drain (drainAgentResponse) terminates cleanly
        // and call() surfaces the role:"tool" message. A genuinely empty turn
        // (done + EMPTY accumulator) must still fall through to the timeout —
        // the non-empty accumulator is the discriminator, NOT response.done alone.
        if (this._completedToolCalls.length > 0 || endsCancelledTurn) {
          return new AudioChunk({ data: new Uint8Array(0) });
        }
      } else if (etype === "error") {
        const errDetail =
          (event as { error?: { code?: string; message?: string } }).error ?? {};
        // The reply was complete before the cancel arrived: nothing is wrong.
        if (errDetail.code === "response_cancel_not_active") {
          this._cancelling = false;
          continue;
        }
        const msg = errDetail.message ?? JSON.stringify(errDetail);
        throw new Error(`OpenAIRealtimeAgentAdapter: server error — ${msg}`);
      }
      // Housekeeping events (session.created, ...) are
      // ignored and the loop continues.
    }
  }

  // ------------------------------------------------------------- tool calls
  // Issue #630: surface OpenAI Realtime function-call events into the run's
  // messages. The Realtime wire describes ONE logical call across several
  // events (`response.function_call_arguments.delta` × N → `.done`, and/or
  // `response.output_item.added`/`.done` carrying the function_call item). We
  // accumulate per call_id, finalize into `_completedToolCalls`, de-duplicating
  // so each call_id yields exactly one call (AC6).
  //
  // NOTE on the surfaced shape (AC4 / AC11): the JS consumer
  // (`ScenarioExecutionState.hasToolCall` / `lastToolCall`) recognizes a tool
  // call ONLY as a `role:"tool"` message whose content has a part
  // `{ type:"tool-result", toolName: T }` (the AI-SDK `ToolModelMessage`
  // shape). So to make a realtime tool-call REQUEST visible we emit that
  // `tool-result` shape — but its `output` is just the call's ARGUMENTS, a
  // placeholder for the request, NOT a real tool-execution result (the result
  // round-trip is out of scope, AC11). This is the JS-native way to make the
  // call visible to `hasToolCall`.

  /** Append a streaming arguments fragment for `callId`. */
  private _accumulateToolCallDelta(callId: string, delta: string): void {
    const acc = this._getOrCreateAccumulator(callId);
    acc.args += delta ?? "";
  }

  /** Record the function name for `callId` (the output-item shell event). */
  private _noteToolCallName(callId: string, name?: string): void {
    if (!name) return;
    const acc = this._getOrCreateAccumulator(callId);
    acc.name = name;
  }

  private _getOrCreateAccumulator(callId: string): ToolCallAccumulator {
    let acc = this._toolCallAccumulators.get(callId);
    if (!acc) {
      acc = { name: null, args: "" };
      this._toolCallAccumulators.set(callId, acc);
    }
    return acc;
  }

  /**
   * Resolve one logical function call into `_completedToolCalls`.
   *
   * Idempotent on `callId` (AC6): the streaming-args path and the output-item
   * path both describe the SAME call, so a second finalize for an already-
   * completed `callId` MERGES (fills a missing name / upgrades to a more
   * complete arguments string) rather than appending a duplicate.
   *
   * Degrades safely (AC7): a finalize with NO `callId` is skipped with a debug
   * log and emits nothing. Missing arguments become `"{}"`; a malformed
   * (non-JSON) arguments string is passed through verbatim — never
   * parsed-and-reraised here.
   */
  private _finalizeToolCall(
    callId: string | undefined,
    name?: string,
    args?: string,
  ): void {
    if (!callId) {
      // AC7 degraded path: no call_id to key the call on. Skip, don't throw.
      logger.debug(
        "OpenAIRealtimeAgentAdapter: function-call event with no call_id; " +
          "skipping (AC7 degraded path)",
      );
      return;
    }

    const acc = this._toolCallAccumulators.get(callId);
    const resolvedName = name || acc?.name || "";
    // Most complete arguments source: explicit (item/done) arg if non-empty,
    // else the accumulated streaming deltas, else "{}".
    const candidates = [args, acc?.args];
    let resolvedArgs = candidates.find((c) => c != null && c !== "");
    if (resolvedArgs == null) resolvedArgs = "{}";

    // De-dup / merge on call_id (AC6).
    const existing = this._completedToolCalls.find((c) => c.id === callId);
    if (existing) {
      if (!existing.name && resolvedName) existing.name = resolvedName;
      // Upgrade to a longer/more-complete arguments string if the new source
      // carries more (item arguments arriving after the streaming deltas).
      if (
        resolvedArgs !== "" &&
        resolvedArgs !== "{}" &&
        resolvedArgs.length > existing.arguments.length
      ) {
        existing.arguments = resolvedArgs;
      }
      return;
    }

    this._completedToolCalls.push({
      id: callId,
      name: resolvedName,
      arguments: resolvedArgs,
    });
  }

  /**
   * Surface realtime tool calls alongside the spoken audio turn (#630).
   *
   * The base `call()` (defaultVoiceCall) returns a single assistant audio
   * message and does all the recording bookkeeping. We keep that intact and,
   * when the agent called any tools this turn, append ONE extra `role:"tool"`
   * message carrying every call as AI-SDK `tool-result` parts — the shape
   * `state.hasToolCall` / `state.lastToolCall` consume (AC4).
   *
   * Returns:
   * - the single audio message when no tools were called — byte-identical to
   *   the base behaviour (AC8 regression), OR
   * - `[audioMessage, toolMessage]` when ≥1 tool was called (AC4/AC10).
   *   `convertAgentReturnTypesToMessages` passes a list through verbatim into
   *   the run's messages.
   *
   * Per-turn tool state is reset HERE (turn start) so tool calls never leak
   * across turns; the function-call events for THIS turn are consumed inside
   * `super.call()`'s drain and finalized onto `_completedToolCalls`.
   */
  override async call(input: AgentInput): Promise<AgentReturnTypes> {
    // role=USER → AUTONOMOUS user-simulator drive (#705). The executor's
    // proceed() loop calls call() with NO scripted text, so we GENERATE and
    // speak the next customer line (conditioned on the agent's last turn) and
    // return it as the user's audio turn. We must NEVER fall through to
    // super.call()/defaultVoiceCall for a user: that path runs
    // extractIncomingAudio → sendAudio → drainAgentResponse, and with
    // turn_detection:null + no out-of-band response.create the drain only ever
    // times out (the prior fail-loud was a deliberate "not yet" around exactly
    // that gap). The bespoke generate+speak override replaces it. Scripted
    // `user("...")` turns never reach here — they route through speakUserTurn,
    // which the executor add+broadcasts without calling call().
    if (this.role === AgentRole.USER) {
      return this._autonomousUserTurn(input);
    }

    // Reset per-turn tool-call state so a prior turn's calls don't bleed
    // through. The transcript is turn-scoped by defaultVoiceCall (it nulls
    // `lastAgentTranscript` before the drain), which super.call() runs.
    this._completedToolCalls = [];
    this._toolCallAccumulators = new Map();

    const audioMessage = await super.call(input);

    if (this._completedToolCalls.length === 0) {
      return audioMessage;
    }

    return [audioMessage as ModelMessage, this._buildToolMessage()];
  }

  /**
   * Build the JS-native `ToolModelMessage` (`role:"tool"`) carrying every
   * completed call of the turn as a `tool-result` part — the exact shape
   * `hasToolCall`/`lastToolCall` match (`part.type === "tool-result" &&
   * part.toolName === T`). Multiple distinct calls → multiple parts (AC10).
   *
   * Each part's `output` is the call's ARGUMENTS (parsed to a JSON value when
   * valid, raw string otherwise — AC7), a placeholder for the REQUEST. It is
   * NOT a real tool-execution result; the result round-trip is out of scope
   * (AC11). The consumer only inspects `type` + `toolName`, so any valid
   * `ToolResultOutput` keeps the call visible.
   */
  private _buildToolMessage(): ToolModelMessage {
    const content: ToolResultPart[] = this._completedToolCalls.map((tc) => ({
      type: "tool-result" as const,
      toolCallId: tc.id,
      toolName: tc.name,
      output: this._argsToOutput(tc.arguments),
    }));
    return { role: "tool", content };
  }

  /**
   * Wrap the raw arguments string in an AI-SDK `ToolResultOutput`. Valid JSON
   * becomes `{ type:"json", value }`; a malformed/raw string is surfaced
   * verbatim as `{ type:"text", value }` (AC7 — no parse-and-reraise).
   */
  private _argsToOutput(args: string): ToolResultPart["output"] {
    try {
      return { type: "json", value: JSON.parse(args) };
    } catch {
      return { type: "text", value: args };
    }
  }

  /**
   * Inject scripted text into the realtime session as a user message.
   *
   * Used when this adapter is the user simulator (`role=USER`): scripted
   * `user("text")` steps route through here instead of spawning TTS. The
   * model synthesizes the text into spoken audio with natural prosody,
   * which is then delivered via `receiveAudio`.
   *
   * Per §7.2, OpenAI Realtime cannot populate assistant audio messages
   * retroactively; the downstream transcript reflects what the model
   * actually emitted, not what was scripted.
   */
  async sendText(text: string): Promise<void> {
    if (!this._ws) {
      throw new Error("OpenAIRealtimeAgentAdapter: not connected");
    }
    this._ws.send(
      JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text }],
        },
      }),
    );
    if (this._responseActive) {
      this._deferredResponseCreate = true;
    } else {
      this._ws.send(JSON.stringify({ type: "response.create" }));
    }
  }

  /**
   * Speak a scripted user line AND drain the spoken audio the realtime model
   * synthesizes for it — the bridge that lets a realtime USER feed a SEPARATE
   * agent-under-test (e.g. hosted ElevenLabs) through `scenario.run()` (#705).
   *
   * Why NOT `sendText` here: `sendText` adds the line as a `role:"user"`
   * conversation item and calls a bare `response.create`. Per the OpenAI
   * Realtime semantics, the model then treats the scripted line as USER input
   * and GENERATES an assistant reply to it — so a scripted user QUESTION ("what
   * are your support hours?") comes back ANSWERED ("our hours are 8am–8pm"),
   * which makes the realtime user sound like the agent and the conversation
   * incoherent (observed live, #705). For a user SIMULATOR we instead drive a
   * VERBATIM render: `response.create` with an `instructions` override telling
   * the model to SPEAK the line as the customer, not answer it. The spoken
   * audio then arrives as `response.output_audio.delta` frames.
   *
   * This method loops `receiveAudio` until the model stops speaking (the
   * realtime adapter THROWS a timeout once the audio deltas stop — that is the
   * natural end-of-turn signal, identical to the loop in the adapter-level demo
   * test), merges the PCM16, and returns ONE {@link AudioChunk} carrying:
   *  - the merged spoken bytes (the real user audio, recorded by the runtime), and
   *  - `transcript` = the model's own spoken transcript
   *    ({@link lastAgentTranscript}, populated from `response.output_audio_transcript.done`),
   *    falling back to the scripted `text` if the transcript never arrived.
   *
   * The transcript is load-bearing for the hosted EL transport: its default
   * `turnCommitMode:"text"` commits the user turn via a `user_message` event
   * built from the AudioChunk transcript (it does not ingest raw user audio).
   * So the realtime user genuinely speaks (audio out) AND the agent-under-test
   * receives a real, committed turn (transcript in) — realtime → realtime over
   * the scenario API, no TTS.
   *
   * Serial by construction: the turn is fully drained before returning, so the
   * realtime session never has two concurrent `response.create`s in flight —
   * sidestepping the active-response race (scenario#657) on the scripted path.
   *
   * CONTRACT (realtime user): `user("text")` is best-effort / INTENT, not exact.
   * The realtime model voices the line naturally and MAY rephrase it (it treats
   * "say it verbatim" as framing — live #705: the scripted "...account balance"
   * line came out reworded as "...check my current account balance"). This is
   * accepted as the speech-native behaviour (realtime over TTS); for EXACT,
   * word-for-word scripted lines, use a text or TTS user instead, where
   * `user("text")` is delivered verbatim. See decision
   * 2026-06-30-realtime-user-into-proceed.md (#38).
   *
   * @param text - The scripted user line to voice (best-effort verbatim — the
   *   model may rephrase; see CONTRACT above).
   * @param tailTimeoutS - Per-frame idle timeout while draining (seconds). The
   *   loop ends on the first frame that doesn't arrive within this window.
   *   Defaults to 15 (matches the demo test's drain window).
   * @returns The merged spoken-audio chunk (empty `data` if the model produced
   *   no audio), with `transcript` set as described above.
   */
  async speakUserTurn(text: string, tailTimeoutS = 15): Promise<AudioChunk> {
    // Reset BOTH per-turn transcript fields so the `?? text` fallback below
    // can't read a stale prior-turn transcript: `lastAgentTranscript` is only
    // written on `response.output_audio_transcript.done`, and `_agentTranscriptBuf`
    // (its delta accumulator + fallback source) is only zeroed when a `.done`
    // lands — a turn whose `.done` never arrives would otherwise leave its
    // deltas to bleed into the next turn.
    this.lastAgentTranscript = null;
    this._agentTranscriptBuf = "";
    this._speakVerbatim(text);
    // Drain the spoken audio via the shared loop; fall back to the scripted
    // `text` when the model emits no transcript so the downstream turn-commit
    // always has something to send.
    return this._drainSpokenTurn(tailTimeoutS, text);
  }

  /**
   * Drain ONE spoken turn the model is producing: loop {@link receiveAudio}
   * until the audio deltas stop (the adapter throws a per-frame idle timeout —
   * the natural end-of-turn — or a zero-length chunk arrives), merge the PCM16,
   * and return ONE {@link AudioChunk}. Shared by the SCRIPTED verbatim path
   * ({@link speakUserTurn}) and the AUTONOMOUS generative path
   * ({@link speakGeneratedUserTurn}) so end-of-turn detection + PCM merge can
   * never drift between them.
   *
   * `transcript` resolves to the model's own spoken transcript
   * ({@link lastAgentTranscript}, from `response.output_audio_transcript.done`),
   * falling back to `fallbackTranscript` when the model emitted audio but no
   * transcript event — the verbatim path passes the scripted text, the
   * generative path passes `undefined` (audio-presence is the gate, Risk R7).
   *
   * Serial by construction: the caller has already issued exactly ONE
   * `response.create`, so only one response is ever in flight while draining.
   *
   * @param tailTimeoutS - Per-frame idle timeout while draining (seconds).
   * @param fallbackTranscript - Transcript to use if none arrived on the wire.
   */
  private async _drainSpokenTurn(
    tailTimeoutS: number,
    fallbackTranscript?: string,
  ): Promise<AudioChunk> {
    const chunks: Uint8Array[] = [];
    // Bounded so a misbehaving stream can't loop forever; 400 frames at the
    // typical ~tens-of-ms cadence is many seconds of speech — far beyond a
    // one-sentence user line, while still finite.
    for (let i = 0; i < 400; i++) {
      let chunk: AudioChunk;
      try {
        chunk = await this.receiveAudio(tailTimeoutS);
      } catch {
        break; // timeout / socket close = end of the model's spoken turn
      }
      if (chunk.data.length === 0) break;
      chunks.push(chunk.data);
    }

    const total = chunks.reduce((s, c) => s + c.length, 0);
    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.length;
    }
    const transcript = this.lastAgentTranscript ?? fallbackTranscript;
    return new AudioChunk({ data: merged, transcript });
  }

  /**
   * Drive a VERBATIM spoken render of `text` as the user/customer — ONE
   * out-of-band `response.create` that voices the exact line and is fully
   * isolated from the session's conversation history.
   *
   * Three response fields make this deterministic (OpenAI Realtime
   * `response.create.response.*`):
   *  - `conversation: "none"` — out-of-band: the response is NOT appended to the
   *    default conversation AND prior context is bypassed.
   *  - `input: []` — explicitly removes ALL prior context for this generation.
   *  - `output_modalities: ["audio"]` — force a spoken (audio) response.
   *
   * Why isolation matters (#705, observed live): without it, each prior
   * verbatim response stays in session history as the model's own assistant
   * turn, so by ~turn 3 the model "continues the conversation" and ANSWERS the
   * scripted line instead of speaking it (the realtime user starts sounding like
   * the agent). `conversation:"none"` + `input:[]` removes that history entirely,
   * so every turn is rendered the same way — the line, spoken, nothing else.
   *
   * Persona anchor (#705): that same isolation strips the persona set via
   * `session.update`, and a per-response `instructions` OVERRIDES the session
   * default regardless, so the persona ({@link instructions}) is PREPENDED to the
   * per-response `instructions`. Without it the model has no domain anchor and
   * renders a wrong opener (live: "trouble with my internet connection" instead of
   * the scripted account-balance line), which then mis-sets the domain for every
   * following proceed() turn.
   *
   * Verbatim via `instructions` (not a `role:"user"` conversation item) because
   * a user item makes the model GENERATE a reply to the line rather than voice
   * it (see {@link speakUserTurn} jsdoc).
   */
  private _speakVerbatim(text: string): void {
    if (!this._ws) {
      throw new Error("OpenAIRealtimeAgentAdapter: not connected");
    }
    // Issue #662 carve-out (tracked: #792) — this out-of-band, parameterized
    // `response.create` is deliberately NOT `_responseActive`-guarded like the
    // agent-path sites (receiveAudio/sendText). It is single-flight by
    // construction: each USER turn is fully drained (`_drainSpokenTurn`) before
    // the next, and the executor drives turns serially. The `_responseActive`
    // defer-and-refire machinery re-fires a BARE `{type:"response.create"}`;
    // reusing it here would drop this send's `conversation:"none"` + `input:[]` +
    // persona `instructions` and reintroduce the #705 persona-drift bug. Only a
    // >15s mid-response inter-frame stall could strand `_responseActive` true
    // into the next turn — tracked in #792 (needs a non-bare-refire fix).
    this._ws.send(
      JSON.stringify({
        type: "response.create",
        response: {
          conversation: "none",
          input: [],
          output_modalities: ["audio"],
          instructions:
            // Prepend the persona (guarded for empty); see the Persona anchor note
            // in this method's JSDoc for why a per-response `instructions` must
            // re-inject it.
            (this.instructions ? this.instructions + "\n\n" : "") +
            "You are voicing ONE line spoken by a customer in a support call. " +
            "Say the line below OUT LOUD, in the first person, EXACTLY as written. " +
            "Do NOT answer it, do NOT respond to it, do NOT add or change any " +
            `words — just speak this line and nothing else: ${text}`,
        },
      }),
    );
  }

  // -------------------------------------------------- autonomous user (#705)

  /**
   * AUTONOMOUS user turn (#705) — the `proceed()`/generated drive for a realtime
   * USER, the autonomous sibling of the scripted {@link speakUserTurn} path.
   *
   * Bridge-faithful (fork B, audio-context): the realtime model HEARS the
   * agent-under-test's last turn — its audio is fed into the input buffer and
   * committed in-context — then SPEAKS the next customer line in reply, returned
   * as the user's audio turn (recorded + broadcast back to the AUT). Mirrors the
   * proven realtime↔realtime bridge pattern, minus the transport plumbing the
   * executor + EL adapter already own (single-flight, turn-boundary close,
   * idle-gap) — so this is just the drive logic.
   *
   * Returns ONE `role:"user"` audio {@link createAudioMessage}. Audio-presence,
   * NOT transcript-presence, is the contract (R7): even when no transcript
   * arrives, the AUT still hears the spoken audio.
   */
  private async _autonomousUserTurn(
    input: AgentInput,
  ): Promise<AgentReturnTypes> {
    if (!this._ws) {
      throw new Error("OpenAIRealtimeAgentAdapter: not connected");
    }
    // The USER path bypasses super.call()/defaultVoiceCall (#705), so it opens
    // NO base span on its own. Emit the base taxonomy here: one voice.turn span
    // per autonomous user turn, with the send/receive children nesting under it
    // (the R2 markers land on the receive span). Mirrors defaultVoiceCall's
    // voice.turn → voice.audio.send/receive shape.
    const turnIndex = (input as { scenarioState?: { currentTurn?: number } })
      .scenarioState?.currentTurn;
    return voiceSpan(
      "voice.turn",
      {
        "voice.adapter.class": this.constructor.name,
        "voice.turn.index": turnIndex,
      },
      async (turnSpan) => {
        const turnStart = performance.now(); // monotonic — matches #771
        // (1) HEAR the agent: feed the AUT's last-turn audio into the input buffer.
        // `_speakGeneratedTurn` commits it so the model has it in-context for this
        // generation. No heard audio (e.g. the very first user turn) still produces
        // a generated turn from the persona alone.
        const heard = this._extractHeardAudio(input);
        if (heard) {
          await voiceSpan(
            "voice.audio.send",
            { "voice.audio.bytes": heard.data.length },
            async () => {
              await this.sendAudio(heard);
            },
          );
        }
        // (2) GENERATE + speak the next customer line, conditioned on what was heard.
        const chunk = await voiceSpan("voice.audio.receive", {}, () =>
          this.speakGeneratedUserTurn(),
        );
        setSpanAttributes(turnSpan, {
          "voice.turn.latency_ms": Math.round(performance.now() - turnStart),
        });
        // (3) Return as the USER's audio turn.
        return createAudioMessage(chunk, "user");
      },
    );
  }

  /**
   * Pull the agent's last-turn audio from the incoming messages, dropping a
   * malformed (odd-byte, non-PCM16) payload rather than throwing — parity with
   * the runtime's `extractIncomingAudio`, so a bad frame degrades the turn to
   * persona-only generation instead of crashing it.
   */
  private _extractHeardAudio(input: AgentInput): AudioChunk | null {
    const msgs = input.newMessages;
    if (!msgs || msgs.length === 0) return null;
    try {
      return extractAudio(msgs[msgs.length - 1]);
    } catch {
      return null;
    }
  }

  /**
   * Speak the next customer line GENERATIVELY and drain it — the autonomous
   * sibling of {@link speakUserTurn}. Issues exactly ONE in-context
   * `response.create` (fork B: the committed heard audio + the customer
   * persona/nudge), then runs the SHARED {@link _drainSpokenTurn} loop. Returns
   * ONE {@link AudioChunk} (merged PCM + the model's spoken transcript, or no
   * transcript — audio-presence is the gate, R7).
   *
   * Cross-turn cleanliness (the commit `7d0d02d`-class bug): two pieces of
   * per-turn state must reset so turn N never bleeds into turn N+1 —
   *  1. {@link lastAgentTranscript} is reset to `null` HERE, so turn N+1's drain
   *     can never fall back to turn N's transcript; and
   *  2. the heard-audio append buffer (`_pendingAudioBytes` + the server-side
   *     input buffer) is committed + zeroed inside {@link _speakGeneratedTurn},
   *     so turn N+1 never carries turn N's bytes into its `response.create`.
   */
  private async speakGeneratedUserTurn(tailTimeoutS = 15): Promise<AudioChunk> {
    // RESET (transcript bleed): both lastAgentTranscript (written only on
    // `response.output_audio_transcript.done`) and _agentTranscriptBuf (its
    // delta accumulator, zeroed only when a `.done` lands) must clear at turn
    // start, so a turn that emits audio but NO `.done` event cannot return the
    // PREVIOUS turn's line.
    this.lastAgentTranscript = null;
    this._agentTranscriptBuf = "";
    this._speakGeneratedTurn();
    // No scripted text to fall back to → `undefined` transcript when the model
    // emits none (R7); the AUT still hears the audio.
    return this._drainSpokenTurn(tailTimeoutS);
  }

  /**
   * Drive ONE GENERATIVE spoken turn as the customer — a single
   * `response.create` that, UNLIKE {@link _speakVerbatim}, is IN-CONTEXT (fork
   * B): it sets NEITHER `conversation:"none"` NOR `input:[]`, so the committed
   * heard audio + the conversation so far condition the reply. The customer
   * persona/goal ({@link instructions}) is PREPENDED to the per-response
   * `instructions` here (see {@link _speakVerbatim} for why a per-response
   * `instructions` must re-inject the persona). The per-turn nudge then keeps the
   * model in the customer role (not answering as the agent).
   * `output_modalities:["audio"]` forces a spoken reply.
   *
   * RESET #2 (heard-audio buffer bleed): if heard audio was appended this turn,
   * commit it now and ZERO `_pendingAudioBytes` so (a) the drain loop's
   * `receiveAudio` does NOT auto-commit + fire a SECOND, bare `response.create`
   * (it only does so while `_pendingAudioBytes > 0`), and (b) the next turn's
   * append starts from an empty server-side buffer — turn N+1 never carries turn
   * N's bytes.
   */
  private _speakGeneratedTurn(): void {
    if (!this._ws) {
      throw new Error("OpenAIRealtimeAgentAdapter: not connected");
    }
    if (this._pendingAudioBytes > 0) {
      this._ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      this._pendingAudioBytes = 0;
    }
    // Issue #662 carve-out (tracked: #792) — like `_speakVerbatim`, this
    // parameterized `response.create` is deliberately NOT `_responseActive`-
    // guarded. It self-commits + zeroes `_pendingAudioBytes` (above) so the
    // drain's `receiveAudio` preamble cannot fire a second bare create, and each
    // USER turn is fully drained before the next (single-flight). The agent-path
    // defer-and-refire fires a BARE create, which would drop the persona
    // `instructions` below — so it must not be reused here. Residual >15s-stall
    // window tracked in #792.
    this._ws.send(
      JSON.stringify({
        type: "response.create",
        response: {
          output_modalities: ["audio"],
          instructions:
            // Prepend the persona so the customer goal/domain holds across the whole
            // generated conversation (guarded for empty); see _speakVerbatim's JSDoc
            // for why a per-response `instructions` must re-inject it.
            (this.instructions ? this.instructions + "\n\n" : "") +
            "You are the CUSTOMER on a support call — never the agent. Listen " +
            "to what the agent just said, then say your NEXT line: one short, " +
            "natural, first-person sentence that moves your own request forward " +
            "(ask your next question, or answer what the agent just asked). Stay " +
            "in character as the customer; do NOT answer as the agent, do NOT " +
            "repeat or echo the agent's words, do NOT offer to help. Speak only " +
            "your next line.",
        },
      }),
    );
  }

  // ----------------------------------------------------------------- inner

  private _handleMessage(raw: RawData): void {
    let payload: string;
    if (typeof raw === "string") {
      payload = raw;
    } else if (Buffer.isBuffer(raw)) {
      payload = raw.toString("utf8");
    } else if (Array.isArray(raw)) {
      payload = Buffer.concat(raw).toString("utf8");
    } else {
      payload = Buffer.from(raw as ArrayBuffer).toString("utf8");
    }

    let event: unknown;
    try {
      event = JSON.parse(payload);
    } catch {
      // Non-JSON frame — match Python adapter behavior and drop it.
      return;
    }
    this._captureUsage(event);
    this._enqueueEvent(event);
  }

  /**
   * Closes the session's spend record with what the socket measured.
   *
   * Also the failure path for a mint that succeeded and a socket that never
   * opened, because the total starts at zero: the report is the same request
   * either way, so there is one method rather than two that disagree. Zero is
   * the truth there, not a placeholder, since an ephemeral credential that
   * opened no socket consumed nothing at the vendor.
   *
   * Clearing the captured usage first is what makes a second disconnect a
   * no-op, so a session cannot be reported twice.
   */
  private async _reportUsage(): Promise<void> {
    if (!this._mint || !this._brokerSessionId || !this._sessionUsage) return;
    const usage = this._sessionUsage;
    const sessionId = this._brokerSessionId;
    this._sessionUsage = null;
    await reportOpenAIRealtimeUsage(this._mint, {
      sessionId,
      usage,
      onError: (error) =>
        logger.debug("voice broker usage report failed", { error }),
    });
  }

  /**
   * Adds the usage OpenAI reports on `response.done` into the session total.
   *
   * Read from the raw message rather than the receive loop because a drain
   * that ends on tail silence never reads the terminal event, and a session
   * whose usage was never captured bills as cost-unknown. Summed rather than
   * replaced because the vendor reports per response: see
   * {@link accumulateRealtimeUsage}.
   */
  private _captureUsage(event: unknown): void {
    if (!this._brokerSessionId || !event || typeof event !== "object") return;
    const record = event as Record<string, unknown>;
    if (record.type !== "response.done") return;
    const response = record.response;
    if (!response || typeof response !== "object") return;
    const usage = (response as Record<string, unknown>).usage;
    if (usage && typeof usage === "object") {
      this._sessionUsage = accumulateRealtimeUsage(
        this._sessionUsage,
        usage as RealtimeUsage,
      );
    }
  }

  private _enqueueEvent(event: unknown): void {
    if (this._waitResolve) {
      const resolve = this._waitResolve;
      this._waitResolve = null;
      this._waitReject = null;
      resolve(event);
      return;
    }
    this._eventQueue.push(event);
  }

  private _nextEvent(timeoutMs: number): Promise<unknown> {
    if (this._closeReason) {
      return Promise.reject(this._closeReason);
    }
    const queued = this._eventQueue.shift();
    if (queued !== undefined) {
      return Promise.resolve(queued);
    }
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this._waitResolve = null;
        this._waitReject = null;
        reject(
          new Error("OpenAIRealtimeAgentAdapter: receiveAudio timed out"),
        );
      }, Math.max(0, timeoutMs));
      this._waitResolve = (evt) => {
        clearTimeout(timer);
        resolve(evt);
      };
      this._waitReject = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });
  }
}
