// The session a call to the voice service is made with: the `session` field of the call's request.
import type { SessionConfig } from "../settings";

/** `instructions` is the whole standing text; `tools` are tool specs already in the service's shape. */
export function callSession(config: SessionConfig, instructions: string, tools: unknown[] = []): Record<string, unknown> {
  return {
    type: "realtime",
    model: config.model,
    instructions,
    reasoning: { effort: config.effort },
    audio: {
      input: {
        // English only: the rules over the user's written words are English.
        transcription: { model: "gpt-4o-mini-transcribe", language: "en" },
        // Laptop and phone speakers are the usual case; echo cancellation in the browser does the rest.
        noise_reduction: { type: "far_field" },
        // The service never answers by itself: the server starts every reply, once it has the user's
        // words and they are not noise. The service still stops a reply the user talks over.
        turn_detection: { type: "semantic_vad", eagerness: config.eagerness, create_response: false, interrupt_response: true },
      },
      output: { voice: config.voice },
    },
    tools,
    tool_choice: "auto",
  };
}
