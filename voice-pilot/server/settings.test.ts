import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { DEFAULT_STYLE } from "./instructions";
import { SETTINGS, sessionConfig, type SessionConfig } from "./settings";

const DEFAULTS: SessionConfig = {
  connection: "auto",
  apiKey: undefined,
  model: "gpt-realtime-2.1",
  effort: "low",
  voice: "marin",
  eagerness: "auto",
  announce: "talked-to",
  headphonePressPauses: false,
  style: DEFAULT_STYLE,
};

describe("the settings", () => {
  it("keep the installed version's keys, add style, and do not define the old instructions key", () => {
    expect(Object.keys(SETTINGS)).toEqual(["connection", "openaiApiKey", "model", "reasoning", "voice", "eagerness", "announce", "headphoneMutePauses", "style"]);
  });

  it("offer the installed version's choices", () => {
    expect(SETTINGS.connection.options).toEqual(["auto", "api-key", "chatgpt"]);
    expect(SETTINGS.model.options).toEqual(["gpt-realtime-2.1", "gpt-realtime-2.1-mini"]);
    expect(SETTINGS.reasoning.options).toEqual(["minimal", "low", "medium", "high"]);
    expect(SETTINGS.voice.options).toEqual(["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"]);
    expect(SETTINGS.eagerness.options).toEqual(["auto", "low", "medium", "high"]);
    expect(SETTINGS.announce.options).toEqual(["talked-to", "all", "off"]);
  });

  it("keep the key as a secret and take the instructions as a text of several lines", () => {
    expect(SETTINGS.openaiApiKey).toMatchObject({ type: "string", secret: true });
    expect(SETTINGS.style).toMatchObject({ type: "string", label: "Instructions", experimental_multiline: true, default: DEFAULT_STYLE });
    expect(SETTINGS.eagerness.label).toBe("How soon it answers");
    expect(SETTINGS.headphoneMutePauses).toMatchObject({ type: "boolean", label: "Headphone press pauses", default: false });
  });

  it("are a definition bb takes, and its defaults make the default session", async () => {
    const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
    const settings = bb.settings.define(SETTINGS);
    expect(sessionConfig(await settings.get())).toEqual(DEFAULTS);
  });
});

describe("a session's configuration", () => {
  it("is all defaults when nothing is stored", () => {
    expect(sessionConfig({})).toEqual(DEFAULTS);
  });

  it("takes the stored values", () => {
    const stored = {
      connection: "chatgpt",
      openaiApiKey: "sk-test-key",
      model: "gpt-realtime-2.1-mini",
      reasoning: "high",
      voice: "cedar",
      eagerness: "low",
      announce: "off",
      headphoneMutePauses: true,
      style: "Speak slowly.",
    };
    expect(sessionConfig(stored)).toEqual({
      connection: "chatgpt",
      apiKey: "sk-test-key",
      model: "gpt-realtime-2.1-mini",
      effort: "high",
      voice: "cedar",
      eagerness: "low",
      announce: "off",
      headphonePressPauses: true,
      style: "Speak slowly.",
    });
  });

  it("falls back to the default for a stored choice that is no longer offered, or is not a choice at all", () => {
    const stale = { connection: "relay", model: "gpt-realtime", reasoning: "xhigh", voice: "nova", eagerness: 3, announce: null, headphoneMutePauses: "yes" };
    expect(sessionConfig(stale)).toEqual(DEFAULTS);
  });

  it("has no key when the stored one is blank, and drops the spaces around one", () => {
    expect(sessionConfig({ openaiApiKey: "   " }).apiKey).toBeUndefined();
    expect(sessionConfig({ openaiApiKey: 7 }).apiKey).toBeUndefined();
    expect(sessionConfig({ openaiApiKey: "  sk-test-key\n" }).apiKey).toBe("sk-test-key");
  });

  it("speaks in the default style when the instructions are cleared", () => {
    expect(sessionConfig({ style: "  \n " }).style).toBe(DEFAULT_STYLE);
    expect(sessionConfig({ style: "  Be brief.\n" }).style).toBe("Be brief.");
  });

  it("does not read the old instructions key", () => {
    expect(sessionConfig({ instructions: "You may archive threads." }).style).toBe(DEFAULT_STYLE);
  });
});

describe("the default style", () => {
  it("is a few sentences, under 600 characters", () => {
    expect(DEFAULT_STYLE.trim()).toBe(DEFAULT_STYLE);
    expect(DEFAULT_STYLE.length).toBeGreaterThan(100);
    expect(DEFAULT_STYLE.length).toBeLessThan(600);
  });
});
