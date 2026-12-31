// What the core's tests of the yes and of the echo share: the events a session gets, as short calls, what came
// out of playing them, and a session that was greeted. For tests only: no product code reads this file.
import { play } from "../../testing/play";
import { initial } from "../step";
import type { Effect, Event, State } from "../types";

export type Played = { state: State; effects: Effect[] };

/** An event from the session's connection to the voice service. */
export function svc(type: string, fields: Record<string, unknown>, at: number): Event {
  return { type: "service", at, event: { type, ...fields } };
}

/** What the relay tells of a reply's sound in the window. */
export function sound(what: "started" | "ended" | "cut", id: string, at: number, playedMs = 0, itemId: string | null = null): Event {
  return { type: "sound", at, what, responseId: id, playedMs, itemId };
}

export const began = (itemId: string, at: number): Event => svc("input_audio_buffer.speech_started", { item_id: itemId }, at);
export const committed = (itemId: string, at: number): Event => svc("input_audio_buffer.committed", { item_id: itemId }, at);
export const wrote = (itemId: string, words: string, at: number): Event => svc("conversation.item.input_audio_transcription.completed", { item_id: itemId, transcript: words }, at);
export const failed = (itemId: string, at: number): Event => svc("conversation.item.input_audio_transcription.failed", { item_id: itemId }, at);
export const created = (key: string, id: string, at: number): Event => svc("response.created", { response: { id, metadata: { vp: key } } }, at);
export const wordsOfReply = (id: string, words: string, at: number): Event => svc("response.output_audio_transcript.done", { response_id: id, transcript: words }, at);
export const done = (id: string, at: number, status = "completed"): Event => svc("response.done", { response: { id, status } }, at);

/** The user says one stretch of speech: it begins at `at`, and is committed and written down within the next 20 ms. */
export function said(itemId: string, words: string, at: number): Event[] {
  return [began(itemId, at), committed(itemId, at + 10), wrote(itemId, words, at + 20)];
}

/** A reply that says `words`: its sound starts at `at` and is heard to its end at `end`. */
export function spoken(key: string, id: string, words: string, at: number, end: number): Event[] {
  return [created(key, id, at), sound("started", id, at), wordsOfReply(id, words, at + 1), done(id, at + 2), sound("ended", id, end)];
}

/** What was sent to the service of one type, oldest first. */
export function sent(out: Played, type: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const effect of out.effects) if (effect.type === "service.send" && effect.event.type === type) events.push(effect.event);
  return events;
}

export interface Create {
  event_id: string;
  response: { metadata: { vp: string }; conversation?: string; tool_choice?: string; instructions?: string; input?: Array<{ role: string; content: Array<{ text: string }> }> };
}

/** The replies asked of the service, oldest first. */
export function creates(out: Played): Create[] {
  return sent(out, "response.create") as unknown as Create[];
}

/** The key of the one reply that was asked for. */
export function keyOf(out: Played): string {
  const asked = creates(out);
  if (asked.length !== 1) throw new Error(`Expected one reply to be asked for, and there were ${asked.length}.`);
  return asked[0].response.metadata.vp;
}

/** What the window's sound was told, oldest first. */
export function told(out: Played): string[] {
  return out.effects.flatMap((effect) => (effect.type === "sound.hold" || effect.type === "sound.resume" || effect.type === "sound.cut" ? [`${effect.type} ${effect.responseId}`] : []));
}

/** The log's entries, as "title: text". */
export function logs(out: Played, kind?: string): string[] {
  return out.effects.flatMap((effect) => (effect.type === "log" && (kind === undefined || effect.kind === kind) ? [`${effect.title}: ${effect.text}`] : []));
}

/** A session that was greeted: the greeting's sound ended at 1,000. */
const connecting = initial({ sessionId: "s1", holderId: "w1", at: 0, style: "" });
export const greeting = play(connecting, [{ type: "sound.connected", at: 1 }, { type: "greeting.facts", at: 2, facts: "FACTS" }]);
export const greeted = play(greeting.state, spoken(keyOf(greeting), "r_greeting", "Hello.", 10, 1_000)).state;
