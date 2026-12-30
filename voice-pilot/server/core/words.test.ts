import { expect, it } from "vitest";

import { isNoise } from "./words";

it.each(["", "  ", ".", "Hm.", "um", "Uh...", "mm-hmm", "Shh", "tsk"])("%j is noise", (t) => expect(isNoise(t)).toBe(true));
it.each(["yes", "no", "Stop.", "um, stop the login thread", "ok"])("%j is words", (t) => expect(isNoise(t)).toBe(false));

it.each(["Um, uh... hmm.", "…", "?!", "'", "-", "Mm-hmm. Mm."])("%j is only filler or punctuation, so noise", (t) =>
  expect(isNoise(t)).toBe(true),
);
it.each(["hmm, yes", "7", "don't", "oh no"])("%j holds a real word, so words", (t) => expect(isNoise(t)).toBe(false));
