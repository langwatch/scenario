import { tone } from "./talking-agent";
import { AgentRole, UserSimulatorAgentAdapter } from "../../../domain";
import { createAudioMessage } from "../../messages";

export const CUT_IN_SECONDS = 0.3;

/** A user simulator whose every line is a short tone. */
export class VoicedUser extends UserSimulatorAgentAdapter {
  override role = AgentRole.USER;
  readonly voice = "openai/marin";
  async call() {
    return createAudioMessage(tone(CUT_IN_SECONDS, "a question"), "user");
  }
  async voiceifyText(text: string) {
    return createAudioMessage(tone(CUT_IN_SECONDS, text), "user");
  }
}
