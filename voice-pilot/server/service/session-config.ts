// The settings a session of the voice service is opened with: the one event sent once its socket is open.
import { SOUND_RATE } from "../../shared/sound";
import type { ServiceEvent } from "../core/types";
import type { SessionConfig } from "../settings";

/** Sound on the wire to and from the service: the same samples the window sends and plays (shared/sound.ts). */
const PCM = { type: "audio/pcm", rate: SOUND_RATE };

/**
 * `instructions` is the whole standing text; `tools` are tool specs already in the service's shape. The model
 * is not here: it is in the socket's address.
 */
export function sessionUpdate(config: SessionConfig, instructions: string, tools: unknown[] = []): Record<string, unknown> {
  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions,
      output_modalities: ["audio"],
      reasoning: { effort: config.effort },
      audio: {
        input: {
          format: PCM,
          // English only: the rules over the user's written words are English.
          transcription: { model: "gpt-4o-mini-transcribe", language: "en" },
          // Laptop and phone speakers are the usual case; echo cancellation in the browser does the rest.
          noise_reduction: { type: "far_field" },
          // The service never answers by itself, and never stops a reply by itself: the server starts every
          // reply, and holds or cuts the one the user talks over once it knows what was said.
          turn_detection: { type: "semantic_vad", eagerness: config.eagerness, create_response: false, interrupt_response: false },
        },
        output: { format: PCM, voice: config.voice },
      },
      tools,
      tool_choice: "auto",
    },
  };
}

/**
 * The language the user's words are written down in, as the service's answer to the settings (`session.updated`)
 * names it; null when it names none. It is the service's own word, and no echo of what was asked for.
 */
export function writtenLanguage(answer: ServiceEvent): string | null {
  const session = answer.session as { audio?: { input?: { transcription?: { language?: unknown } | null } | null } | null } | null | undefined;
  const language = session?.audio?.input?.transcription?.language;
  return typeof language === "string" && language !== "" ? language : null;
}
