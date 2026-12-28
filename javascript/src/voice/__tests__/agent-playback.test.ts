/**
 * Unit tests for the listener's side of an agent turn.
 * Spec: specs/voice-interruption-reaction.feature
 */
import { describe, expect, it } from "vitest";

import {
  AgentPlayback,
  agentPlayback,
  forgetAgentPlayback,
  leadingSilence,
} from "../agent-playback";
import { AudioChunk, silentChunk } from "../audio-chunk";
import { TalkingAgent, tone } from "./fixtures/talking-agent";

const GAP = 0.6;

function playbackWith(cutIn?: { start: number; end: number }): AgentPlayback {
  const playback = new AgentPlayback();
  playback.cutIn = cutIn;
  return playback;
}

describe("AgentPlayback", () => {
  it("plays sound that arrived early after the sound before it", () => {
    const playback = playbackWith({ start: 11, end: 11.5 });
    playback.push(tone(2), 10);
    playback.push(tone(2), 10.1);

    expect(playback.isPlaying(13.9)).toBe(true);
    const reaction = playback.reaction(GAP);
    expect(reaction?.timeToSilence).toBeCloseTo(3, 1);
    expect(reaction?.keptTalking).toBe(true);
  });

  it("ends where the sound was dropped", () => {
    const playback = playbackWith({ start: 11, end: 12 });
    playback.push(tone(4), 10);
    playback.dropUnplayed(11.5);

    expect(playback.cutShort).toBe(true);
    expect(playback.reaction(GAP)?.timeToSilence).toBeCloseTo(0.5, 1);
    expect(playback.reaction(GAP)?.keptTalking).toBe(false);
    expect(playback.heard().durationSeconds).toBeCloseTo(1.5, 2);
  });

  it("does not take a short pause between two words for silence", () => {
    const playback = playbackWith({ start: 10.5, end: 11 });
    playback.push(tone(1), 10);
    playback.push(tone(1), 11.3);

    expect(playback.reaction(GAP)?.timeToSilence).toBeCloseTo(1.8, 1);
  });

  it("splits off what comes after a silence that ends the talking", () => {
    const playback = playbackWith({ start: 10.5, end: 11 });
    playback.push(tone(1), 10);
    playback.push(tone(1), 12);

    expect(playback.reaction(GAP)?.timeToSilence).toBeCloseTo(0.5, 1);
    expect(playback.reaction(GAP)?.keptTalking).toBe(false);
    expect(playback.splitAtCutIn(GAP)?.durationSeconds).toBeCloseTo(1, 1);
    expect(playback.takeRest()?.durationSeconds).toBeCloseTo(1, 1);
  });

  it("splits at an early answer when a longer silence follows it", () => {
    const playback = playbackWith({ start: 10.5, end: 11 });
    playback.push(tone(1), 10);
    playback.push(tone(1), 11.5);
    playback.push(tone(1), 13.5);

    expect(playback.splitAtCutIn(GAP)?.durationSeconds).toBeCloseTo(1, 1);
    expect(playback.takeRest()?.durationSeconds).toBeCloseTo(2, 1);
  });

  it("splits off an answer to a cut-in that came after the reply", () => {
    const playback = playbackWith({ start: 12, end: 12.3 });
    playback.push(tone(1), 10);
    playback.push(tone(1), 12.4);

    expect(playback.reaction(GAP)).toBeUndefined();
    expect(playback.splitAtCutIn(GAP)?.durationSeconds).toBeCloseTo(1, 1);
    expect(playback.hasRest).toBe(true);
  });

  it("does not count line noise below the adapter's limit as talking", () => {
    const noise = new AudioChunk({
      data: new Uint8Array(new Int16Array(24_000 * 0.4).fill(700).buffer),
    });
    const playback = new AgentPlayback(800);
    playback.cutIn = { start: 10.5, end: 11 };
    playback.push(tone(1), 10);
    playback.push(noise, 11);

    expect(playback.reaction(GAP)?.timeToSilence).toBeCloseTo(0.5, 1);
  });

  it("treats silent frames from an open line as silence", () => {
    const playback = playbackWith({ start: 10.5, end: 11 });
    playback.push(tone(1), 10);
    playback.push(silentChunk(5), 11);

    expect(playback.reaction(GAP)?.timeToSilence).toBeCloseTo(0.5, 1);
  });

  it("splits an answer that follows within the same turn", () => {
    const playback = playbackWith({ start: 10.5, end: 11.2 });
    playback.push(tone(1), 10);
    playback.push(tone(2), 11.5);

    expect(playback.reaction(GAP)?.timeToSilence).toBeCloseTo(0.5, 1);
    expect(playback.splitAtCutIn(GAP)?.durationSeconds).toBeCloseTo(1, 1);
    expect(playback.takeRest()?.durationSeconds).toBeCloseTo(2, 1);
    expect(playback.hasRest).toBe(false);
  });

  it("does not split a slow stop that has a pause in it", () => {
    const playback = playbackWith({ start: 10.5, end: 13 });
    playback.push(tone(1), 10);
    playback.push(tone(0.5), 11.5);

    expect(playback.reaction(GAP)?.timeToSilence).toBeCloseTo(1.5, 1);
    expect(playback.splitAtCutIn(GAP)).toBeUndefined();
  });

  it("has no reaction when the agent was not talking", () => {
    expect(playbackWith({ start: 10, end: 11 }).reaction(GAP)).toBeUndefined();
    expect(playbackWith().reaction(GAP)).toBeUndefined();

    const early = playbackWith({ start: 12, end: 13 });
    early.push(tone(1), 10);
    expect(early.reaction(GAP)).toBeUndefined();
  });

  it("has no reaction when the agent started after the cut-in", () => {
    const playback = playbackWith({ start: 10, end: 10.5 });
    playback.push(tone(2), 10.8);

    expect(playback.reaction(GAP)).toBeUndefined();
    expect(playback.splitAtCutIn(GAP)).toBeUndefined();
  });

  it("forgets the previous turn", () => {
    const playback = playbackWith({ start: 10.5, end: 11 });
    playback.push(tone(4), 10);
    playback.dropUnplayed(11);
    playback.startTurn();

    expect(playback.cutShort).toBe(false);
    expect(playback.cutIn).toBeUndefined();
    expect(playback.isPlaying(11)).toBe(false);
    expect(playback.heard().data).toHaveLength(0);
  });
});

describe("forgetAgentPlayback", () => {
  it("leaves nothing of an earlier run to the next one", () => {
    const agent = new TalkingAgent({ replySeconds: 1 });
    const playback = agentPlayback(agent);
    playback.cutIn = { start: 10.5, end: 11.2 };
    playback.push(tone(1), 10);
    playback.push(tone(2), 11.5);
    playback.splitAtCutIn(GAP);
    expect(playback.hasRest).toBe(true);

    forgetAgentPlayback(agent);

    expect(agentPlayback(agent).hasRest).toBe(false);
  });
});

describe("leadingSilence", () => {
  it("finds the first sound in a clip", () => {
    const silence = silentChunk(0.3);
    const sound = tone(0.2);
    const data = new Uint8Array(silence.data.length + sound.data.length);
    data.set(silence.data);
    data.set(sound.data, silence.data.length);

    expect(leadingSilence(new AudioChunk({ data }))).toBeCloseTo(0.3, 2);
  });
});
