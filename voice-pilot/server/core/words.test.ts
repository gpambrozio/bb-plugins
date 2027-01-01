import { expect, it } from "vitest";

import { endsInYes, isNoise, isOwnEnd, isOwnWords, isPlainYes, isShortWord, plain } from "./words";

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

// CF-3: the plain yes. The list is the product's, in English, and is never widened to another language's spelling.
it.each(["yes", "Yes.", "Yeah", "yep", "Okay.", "OK", "Go ahead.", "Do it!", "yes yes", "Okay, go ahead.", "Yes, send it.", "okay send it", "Go ahead and send it."])(
  "%j is a plain yes to an action whose verb is send",
  (t) => expect(isPlainYes(t, "send")).toBe(true),
);
// Ordinary English yeses that were lost: after the drop the user heard the read-back again and said the same.
it.each(["Yes, please.", "yes please", "Please do it.", "Please, yes.", "Yes, send it please.", "Yes, please send it.", "Sure.", "Yup.", "Um, yes.", "Uh, okay.", "Mm-hmm, yes.", "Go ahead and do it.", "Okay, and do it."])(
  "%j is a plain yes too: \"please\" adds nothing, and a filler sound before the yes is a breath",
  (t) => expect(isPlainYes(t, "send")).toBe(true),
);
it("a plain yes may carry the verb of its own action, and of no other", () => {
  expect(isPlainYes("Okay, stop it.", "stop")).toBe(true);
  expect(isPlainYes("Okay, stop it.", "send")).toBe(false);
  expect(isPlainYes("Yes, mark it.", "mark")).toBe(true);
});
it.each([
  "no",
  "um",
  "",
  "maybe",
  "yes?",
  "Yes, and tell it to add tests.",
  "Wait, which one is that?",
  "yes and",
  "yes send",
  "send it",
  "please",
  "please send it",
  "um",
  "um, please",
  "yes, um",
  "sure thing",
  "Yes, that's right.",
  "go ahead and",
  "go ahead and stop it",
  "not yes",
  "yes no",
  "Okay, but the other one.",
])("%j is not a plain yes", (t) => expect(isPlainYes(t, "send")).toBe(false));
// Seen live for short English words: the service wrote them in another language or script. None is a yes.
it.each(["ja", "sí", "si", "oui", "da", "hai", "はい", "да", "예", "jo", "yess", "yea", "k"])("%j is another spelling, and is not a yes", (t) => expect(isPlainYes(t, "send")).toBe(false));
// Such a word may have been a yes or a no: nobody can tell, so the voice asks again (proposal.ts).
it.each(["ja", "Ja.", "sí", "si", "oui", "da", "hai", "jo", "yea", "k", "Ne.", "ne", "non", "Yes?", "eh?"])("%j is one very short word, and no English no", (t) => expect(isShortWord(t)).toBe(true));
it.each(["No.", "no", "Nah.", "Bye.", "nope", "nein", "yess", "maybe", "Wait.", "Stop.", "ja ja", "No no.", "", "?", "はい, ja"])("%j is not such a word", (t) => expect(isShortWord(t)).toBe(false));
// A question is no yes, in whatever script the service wrote its mark.
it.each(["yes?", "Yes？", "yes؟", "¿Yes", "okay ?"])("%j is a question, and is not a yes", (t) => expect(isPlainYes(t, "send")).toBe(false));

it.each<[string, boolean]>([
  ["Rename Fix the login test in web to Okay?", true],
  ["Rename Fix the login test in web to Do it?", true],
  ["Stop Yes yes in web?", false],
  ["Rename Notes in web to Okay rename it?", true],
  // A yes can be longer than three words: every ending is tried.
  ["Rename Fix the login test in web to Go ahead rename it?", true],
  ["Rename Notes in web to Yes yes okay go ahead and do it?", true],
  ["Rename Notes in web to Um okay please?", true],
  ["Rename Notes in web to Please?", false],
  ["Rename Go ahead in web to Launch plan?", false],
  ["The message is: Add tests. Send it to Fix the login test in web?", false],
  ["Answer Fix the login test in web with Postgres. Send it?", false],
  ["Stop Fix the login test in web?", false],
])("a read-back may not end in what is itself a plain yes: %j ends in one: %j", (readBack, ends) => expect(endsInYes(readBack, "rename")).toBe(ends));

// The voice hearing itself: what comes back is a run of what it was saying.
const READ_BACK = "The message is: Add tests. Send it to Fix the login test in web?";
it.each(["web", "Web?", "in web", "send it to fix the login test in web", "The message is add tests", "Add tests. Send it", READ_BACK])("%j is a run of the read-back's own words", (heard) =>
  expect(isOwnWords(heard, READ_BACK)).toBe(true),
);
it.each(["yes", "", "...", "web in", "add the tests", "the message is send it", "webs", "we"])("%j is not a run of the read-back's words", (heard) => expect(isOwnWords(heard, READ_BACK)).toBe(false));
it("nothing is a run of nothing", () => expect(isOwnWords("hello", "")).toBe(false));

// Once its sound has ended, only the end of what the voice said can still be coming back.
it.each(["web", "Web?", "in web", "send it to fix the login test in web", READ_BACK])("%j is the end of the read-back", (heard) => expect(isOwnEnd(heard, READ_BACK)).toBe(true));
it.each(["Send it", "The message is add tests", "add tests", "in", "yes", "", "web web", "the web"])("%j is not the end of the read-back", (heard) => expect(isOwnEnd(heard, READ_BACK)).toBe(false));
it("nothing is the end of nothing", () => expect(isOwnEnd("hello", "")).toBe(false));

it("plain: a text with case, punctuation and spacing aside", () => {
  expect(plain("Rename  “Fix the log-in test” in web, to: Launch plan?")).toBe(plain("rename fix the login test in web to launch plan"));
  expect(plain("Send it.")).not.toBe(plain("Sent it."));
});
