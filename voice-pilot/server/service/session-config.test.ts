import { describe, expect, it } from "vitest";

import { sessionConfig } from "../settings";
import { callSession } from "./session-config";

const config = sessionConfig({});

describe("the session a call is made with", () => {
  it("the session turns the service's own answering off and keeps interruption on", () => {
    const s = callSession(config, "RULES") as any;
    expect(s.audio.input.turn_detection).toEqual({ type: "semantic_vad", eagerness: "auto", create_response: false, interrupt_response: true });
    expect(s.audio.input.transcription).toEqual({ model: "gpt-4o-mini-transcribe", language: "en" });
    expect(s.audio.input.noise_reduction).toEqual({ type: "far_field" });
    expect(s.instructions).toBe("RULES");
  });

  it("carries the model, the reasoning, the voice and how soon it answers from the settings", () => {
    const chosen = sessionConfig({ model: "gpt-realtime-2.1-mini", reasoning: "medium", voice: "cedar", eagerness: "high" });
    const s = callSession(chosen, "RULES") as any;
    expect(s.type).toBe("realtime");
    expect(s.model).toBe("gpt-realtime-2.1-mini");
    expect(s.reasoning).toEqual({ effort: "medium" });
    expect(s.audio.output).toEqual({ voice: "cedar" });
    expect(s.audio.input.turn_detection.eagerness).toBe("high");
  });

  it("gives the model the tools it is handed and lets it choose among them", () => {
    const tools = [{ type: "function", name: "get_briefing", description: "What is going on.", parameters: { type: "object", properties: {} } }];
    const s = callSession(config, "RULES", tools) as any;
    expect(s.tools).toEqual(tools);
    expect(s.tool_choice).toBe("auto");
    expect((callSession(config, "RULES") as any).tools).toEqual([]);
  });

  it("holds nothing that is not the service's: no key, no connection, no setting of the window", () => {
    const withKey = sessionConfig({ openaiApiKey: "sk-test-key", connection: "api-key", headphoneMutePauses: true, style: "STYLE" });
    const sent = JSON.stringify(callSession(withKey, "RULES"));
    expect(sent).not.toContain("sk-test-key");
    expect(Object.keys(callSession(withKey, "RULES")).sort()).toEqual(["audio", "instructions", "model", "reasoning", "tool_choice", "tools", "type"]);
    expect(sent).not.toContain("STYLE");
  });
});
