/**
 * Pure voice-segment / timeline post-processing helpers.
 *
 * These operate purely on {@link AudioSegment}[] + {@link VoiceEvent}[] — the
 * voice-subsystem output types — so they live in the voice subtree rather than
 * coupling the execution class to it (review H1). The execution class imports
 * them at result-assembly time; tests import them directly without driving a
 * real-time run.
 *
 * The marking + latency model assumes `user_interrupt` events are timestamped
 * on the SAME byte-accurate audio cursor as the segments (see
 * `voice/adapter.runtime.ts` `layNextSegment` + the executor's interrupt
 * emission). With both on the cursor, the containment check below is a
 * like-for-like comparison rather than the cross-clock guess the wall-clock
 * timestamps produced before (review BLOCKER — issue #372).
 */

import type { AudioSegment, VoiceEvent } from "./recording.types";

/**
 * Derive `interruptResponseTime` from the voice timeline: the shortest
 * `timeToSilence` of the cut-ins that stopped the agent. Event positions are
 * places in the recording, not clock times, so their distance says nothing
 * about how fast the agent stopped.
 */
export function deriveInterruptResponseTime(
  timeline: readonly VoiceEvent[],
): number | undefined {
  const times = timeline.flatMap((event) =>
    event.type === "user_interrupt" &&
    event.timeToSilence !== undefined &&
    !event.keptTalking
      ? [event.timeToSilence]
      : [],
  );
  return times.length > 0 ? Math.min(...times) : undefined;
}

/**
 * Mark every agent segment whose `[startTime, endTime]` span contains a
 * `user_interrupt` event as {@link AudioSegment.transcriptTruncated}: the
 * chunk-level transcript reflects the agent's INTENDED reply, not what played
 * to the user before the barge-in cut the audio. Mutates `segments` in place
 * (the recording object is shared with `result.audio`). Pure + exported so the
 * marking is unit-testable without real-time playback alignment. Mirrors Python
 * `ScenarioExecutor._attach_voice_output` (scenario_executor.py:728-740).
 *
 * Containment is inclusive on BOTH bounds (`<=`). The interrupt time is the
 * audio cursor captured at the barge-in instant, which equals the truncated
 * agent segment's `startTime` (slow transport: the segment is laid AFTER the
 * interrupt) or `endTime` (fast transport: the segment was already laid when
 * the interrupt fired). Both land exactly on a boundary, so the inclusive
 * bounds are load-bearing — an exclusive check would miss them.
 */
export function markTruncatedAgentSegments(
  segments: AudioSegment[],
  timeline: readonly VoiceEvent[],
): void {
  const interrupts = timeline.filter(
    (e) =>
      e.type === "user_interrupt" &&
      !(e.keptTalking && e.metadata?.cancel === false),
  );
  if (interrupts.length === 0) return;
  for (const seg of segments) {
    if (seg.speaker !== "agent") continue;
    for (const evt of interrupts) {
      if (seg.startTime <= evt.time && evt.time <= seg.endTime) {
        seg.transcriptTruncated = true;
        break;
      }
    }
  }
}
