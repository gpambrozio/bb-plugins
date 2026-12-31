import { expect, it } from "vitest";

import { isNoise } from "./words";

it.each(["", "  ", ".", "Hm.", "um", "Uh...", "mm-hmm", "Shh", "tsk"])("%j is noise", (t) => expect(isNoise(t)).toBe(true));
it.each(["yes", "no", "Stop.", "um, stop the login thread", "ok"])("%j is words", (t) => expect(isNoise(t)).toBe(false));

it.each(["Um, uh... hmm.", "…", "?!", "'", "-", "Mm-hmm. Mm."])("%j is only filler or punctuation, so noise", (t) =>
  expect(isNoise(t)).toBe(true),
);
it.each(["hmm, yes", "7", "don't", "oh no"])("%j holds a real word, so words", (t) => expect(isNoise(t)).toBe(false));

// The service is asked for English and still writes a filler the way another language spells it: the live run
// of 2026-12-31 got "ähm" for a spoken "Um.".
it.each(["ähm", "Ähm.", "äh", "öhm", "uhm", "ehm", "Eh...", "euh", "hmm"])("%j is a filler as another language writes it, so noise", (t) => expect(isNoise(t)).toBe(true));
it.each(["a", "A.", "am", "oh no", "eh, stop", "him", "er ist da"])("%j is not taken for a filler", (t) => expect(isNoise(t)).toBe(false));
