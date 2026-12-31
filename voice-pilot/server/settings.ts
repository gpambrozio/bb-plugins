// The plugin's settings as bb draws them, and the plain values a session is started with.
//
// The keys are the installed version's, so stored values keep applying; `style` is new, and the old
// `instructions` key is not defined, so its stored text is not read.
import type { PluginSettingDescriptor } from "@get-bb/plugin-sdk";

import { DEFAULT_STYLE } from "./instructions";
import { CONNECTIONS, type Connection } from "./service/credentials";

const MODELS = ["gpt-realtime-2.1", "gpt-realtime-2.1-mini"] as const;
const EFFORTS = ["minimal", "low", "medium", "high"] as const;
const VOICES = ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"] as const;
const EAGERNESS = ["auto", "low", "medium", "high"] as const;
const ANNOUNCE = ["talked-to", "all", "off"] as const;

export const SETTINGS = {
  connection: {
    type: "select",
    label: "Connection",
    description:
      "How Voice Pilot reaches the voice service. Auto uses the OpenAI API key when one is set, else the ChatGPT subscription through the codex-realtime plugin, which must list voice-pilot among the plugins that may use the sign-in. Either way, your voice and the replies pass through this bb's server, and through bb Connect when you use bb remotely.",
    options: [...CONNECTIONS],
    experimental_optionLabels: { auto: "Auto", "api-key": "OpenAI API key", chatgpt: "ChatGPT subscription (codex-realtime)" },
    default: "auto",
  },
  openaiApiKey: {
    type: "string",
    label: "OpenAI API key",
    description: "Kept as a bb secret on the server, never sent to the app. Voice time is billed to this key.",
    secret: true,
  },
  model: {
    type: "select",
    label: "Voice model",
    description: "gpt-realtime-2.1 answers best; gpt-realtime-2.1-mini is cheaper on an API key and a little faster.",
    options: [...MODELS],
    default: "gpt-realtime-2.1",
  },
  reasoning: {
    type: "select",
    label: "Reasoning",
    description: "How much the voice model thinks before it speaks. Higher is slower.",
    options: [...EFFORTS],
    default: "low",
  },
  voice: {
    type: "select",
    label: "Voice",
    description: "The voice it speaks in.",
    options: [...VOICES],
    default: "marin",
  },
  eagerness: {
    type: "select",
    label: "How soon it answers",
    description: "How long it waits once you stop speaking. High answers sooner and may cut in on a pause.",
    options: [...EAGERNESS],
    default: "auto",
  },
  announce: {
    type: "select",
    label: "Announce",
    description:
      "Which threads it tells you about, by itself, when they finish a turn. With either of the first two it also tells you when a thread starts waiting on you or fails; Nothing silences those as well.",
    options: [...ANNOUNCE],
    experimental_optionLabels: { "talked-to": "Finished threads messaged by voice", all: "Every finished root thread", off: "Nothing" },
    default: "talked-to",
  },
  headphoneMutePauses: {
    type: "boolean",
    label: "Headphone press pauses",
    description: "Off: a press on the headphones mutes the microphone. On: it pauses the session instead, and the next press picks it up.",
    default: false,
  },
  style: {
    type: "string",
    label: "Instructions",
    description: "How the voice speaks and greets. What it may and may not do is fixed and is not changed here. Clear the text to go back to the default.",
    experimental_multiline: true,
    default: DEFAULT_STYLE,
  },
} satisfies Record<string, PluginSettingDescriptor>;

/** What one session is started with: the settings as they were at its start. */
export interface SessionConfig {
  connection: Connection;
  apiKey: string | undefined;
  model: string;
  effort: string;
  voice: string;
  eagerness: (typeof EAGERNESS)[number];
  announce: (typeof ANNOUNCE)[number];
  headphonePressPauses: boolean;
  style: string;
}

/**
 * The stored settings as a session's configuration. A choice that is not among those offered (one a later
 * version dropped, or a value of the wrong kind) is the default; a blank key is no key; blank instructions
 * are the default style.
 */
export function sessionConfig(values: Record<string, unknown>): SessionConfig {
  const key = text(values.openaiApiKey);
  const style = text(values.style);
  return {
    connection: choice(values.connection, CONNECTIONS, "auto"),
    apiKey: key === "" ? undefined : key,
    model: choice(values.model, MODELS, "gpt-realtime-2.1"),
    effort: choice(values.reasoning, EFFORTS, "low"),
    voice: choice(values.voice, VOICES, "marin"),
    eagerness: choice(values.eagerness, EAGERNESS, "auto"),
    announce: choice(values.announce, ANNOUNCE, "talked-to"),
    headphonePressPauses: values.headphoneMutePauses === true,
    style: style === "" ? DEFAULT_STYLE : style,
  };
}

function choice<T extends string>(value: unknown, offered: readonly T[], fallback: T): T {
  return offered.find((option) => option === value) ?? fallback;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
