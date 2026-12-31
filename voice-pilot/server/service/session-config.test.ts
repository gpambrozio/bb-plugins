import { describe, expect, it } from "vitest";

import { sessionConfig } from "../settings";
import { sessionUpdate, writtenLanguage } from "./session-config";

const config = sessionConfig({});

function session(update: Record<string, unknown>): any {
  return update.session;
}

describe("the settings a session is opened with", () => {
  it("is the one event the service is sent once its socket is open", () => {
    const update = sessionUpdate(config, "RULES");
    expect(Object.keys(update)).toEqual(["type", "session"]);
    expect(update.type).toBe("session.update");
    expect(session(update).type).toBe("realtime");
    expect(session(update).instructions).toBe("RULES");
  });

  it("asks for sound only, as 16-bit samples at 24 kHz both ways", () => {
    const s = session(sessionUpdate(config, "RULES"));
    expect(s.output_modalities).toEqual(["audio"]);
    expect(s.audio.input.format).toEqual({ type: "audio/pcm", rate: 24000 });
    expect(s.audio.output.format).toEqual({ type: "audio/pcm", rate: 24000 });
  });

  it("has the user's words written down as English, and takes the room's noise out", () => {
    const s = session(sessionUpdate(config, "RULES"));
    expect(s.audio.input.transcription).toEqual({ model: "gpt-4o-mini-transcribe", language: "en" });
    expect(s.audio.input.noise_reduction).toEqual({ type: "far_field" });
  });

  it("turns off the service's own answering and its own interrupting: the server starts and stops every reply", () => {
    const s = session(sessionUpdate(config, "RULES"));
    expect(s.audio.input.turn_detection).toEqual({ type: "semantic_vad", eagerness: "auto", create_response: false, interrupt_response: false });
  });

  it("carries the reasoning, the voice and how soon it answers from the settings, and the model nowhere: that is in the address", () => {
    const chosen = sessionConfig({ model: "gpt-realtime-2.1-mini", reasoning: "medium", voice: "cedar", eagerness: "high" });
    const update = sessionUpdate(chosen, "RULES");
    const s = session(update);
    expect(s.reasoning).toEqual({ effort: "medium" });
    expect(s.audio.output.voice).toBe("cedar");
    expect(s.audio.input.turn_detection.eagerness).toBe("high");
    expect(JSON.stringify(update)).not.toContain("gpt-realtime");
  });

  it("gives the model the tools it is handed and lets it choose among them", () => {
    const tools = [{ type: "function", name: "get_briefing", description: "What is going on.", parameters: { type: "object", properties: {} } }];
    const s = session(sessionUpdate(config, "RULES", tools));
    expect(s.tools).toEqual(tools);
    expect(s.tool_choice).toBe("auto");
    expect(session(sessionUpdate(config, "RULES")).tools).toEqual([]);
  });

  it("holds nothing that is not the service's: no key, no connection, no setting of the window", () => {
    const withKey = sessionConfig({ openaiApiKey: "sk-test-key", connection: "api-key", headphoneMutePauses: true, style: "STYLE" });
    const update = sessionUpdate(withKey, "RULES");
    const sent = JSON.stringify(update);
    expect(sent).not.toContain("sk-test-key");
    expect(Object.keys(session(update)).sort()).toEqual(["audio", "instructions", "output_modalities", "reasoning", "tool_choice", "tools", "type"]);
    expect(sent).not.toContain("STYLE");
  });
});

describe("the service's answer to the settings", () => {
  /** The service answers with the session as it now has it. */
  function answer(session: unknown) {
    return { type: "session.updated", session };
  }

  it("names the language the user's words are written down in, as the service itself has it", () => {
    expect(writtenLanguage(answer(sessionUpdate(config, "RULES").session))).toBe("en");
    // Its own word, and no echo of what was asked for.
    expect(writtenLanguage(answer({ audio: { input: { transcription: { model: "gpt-4o-mini-transcribe", language: "de" } } } }))).toBe("de");
  });

  it("names none when the answer holds none, whatever else it holds", () => {
    const transcriptions = [undefined, null, "en", {}, { model: "gpt-4o-mini-transcribe" }, { language: null }, { language: "" }, { language: 7 }];
    const sessions = [undefined, null, "realtime", {}, { audio: null }, { audio: { input: null } }, ...transcriptions.map((transcription) => ({ audio: { input: { transcription } } }))];
    for (const session of sessions) expect(writtenLanguage(answer(session)), JSON.stringify(session)).toBeNull();
  });
});
