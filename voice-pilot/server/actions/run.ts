// Carries out a proposal the user said yes to, through the port, and says what became of it. The outcome's
// sentence is all the voice says of it (P-7), a failure included (F-3), and a light action's outcome holds what
// "undo that" would propose (ACT-6). Nothing here decides whether to act: whoever calls it has heard the yes.
import { TITLE_MAX, asSentence } from "../catalog/catalog";
import type { ActionId, ActionOutcome, Proposal } from "../catalog/types";
import type { BbReads } from "../reading/bb-reads";
import { spokenTitle } from "../reading/briefing";
import { cut, plain, scrub } from "../reading/spoken";
import type { ActionsPort } from "./port";

/** A failure whose message is this plugin's own words: said after "Not done:" as it is. Any other error's is bb's. */
export class NotDone extends Error {}

/** The most of bb's own reason that is said. */
const REASON_MAX = 200;
const NOT_WHOLE = "the proposal was not whole";
/**
 * What is said after "Queued for …", by what bb said the message waits for. A turn ends by itself; a question
 * waits for the user; of anything else (a machine that is offline, another plugin's hold) nothing is said.
 */
const QUEUED = { turn: ": it waits for the running turn to end.", question: ": it waits until the thread's question is answered.", other: "." };

/** S-2: what the agent is told beside a message or a new thread's request, and the user is not shown. */
export function voiceNote(words: string): string {
  return `This message came by voice through Voice Pilot. The user's words were: “${words}”`;
}

/**
 * What became of a proposal, with what the voice does not say: `fault` is the message of the error that stopped
 * it, for whoever keeps the log; null when it was done, or was not done for a reason this plugin words itself.
 */
export interface Carried extends ActionOutcome {
  fault: string | null;
}

/**
 * Why it failed, to say after "Not done:". What bb refused comes through its SDK as "HTTP 409: …", and only
 * that is bb's to quote: other people's text, so plain, cut, and named as bb's. Any other error is a fault of
 * this plugin or of the way to bb, in a program's words, which are not for speech (M-8).
 */
function reasonOf(error: unknown): string {
  if (error instanceof NotDone) return error.message;
  if (!(error instanceof Error) || !error.message.startsWith("HTTP ")) return "it could not be carried out";
  const said = cut(plain(error.message.replace(/^HTTP \d*:?\s*/, "")), REASON_MAX).replace(/[.!?]+$/, "");
  return said === "" ? "bb gave no reason" : `bb answered: ${said}`;
}

/** The error's own message, whole, for the log; an error that says nothing is known by its name. */
function faultOf(error: unknown): string | null {
  if (error instanceof NotDone) return null;
  return error instanceof Error ? error.message || error.name : String(error);
}

/** What a proposal must hold for its action. One that lacks it is not carried out in part. */
function held<T>(value: T | null): T {
  if (value === null) throw new NotDone(NOT_WHOLE);
  return value;
}

/**
 * Whether a title bb had can be proposed again as it is: read back whole and then written exactly so (ACT-6).
 * One with an id, a path or an address in it is never said (P-8), so renaming back to it is not offered.
 */
function canBeReadBack(title: string): boolean {
  return title.trim() !== "" && title.length <= TITLE_MAX && !/[\r\n]/.test(title) && scrub(title) === title;
}

async function run(port: ActionsPort, proposal: Proposal, reads: BbReads, wanted: () => boolean): Promise<ActionOutcome> {
  const where = `${proposal.threadTitle} in ${proposal.projectName}`;
  // The port for one call that changes bb, given only while the action is still wanted: asked just before each.
  const bb = (): ActionsPort => {
    if (!wanted()) throw new NotDone("it was no longer wanted");
    return port;
  };
  const done = (sentence: string, undo: ActionOutcome["undo"] = null): ActionOutcome => ({ ok: true, sentence, undo });
  const undo = (action: ActionId, text: string | null = null, threadTitle = proposal.threadTitle): ActionOutcome["undo"] => ({
    action,
    threadId: proposal.threadId,
    threadTitle,
    projectId: proposal.projectId,
    projectName: proposal.projectName,
    text,
  });
  switch (proposal.action) {
    case "send": {
      // The send alone: bb leaves the thread unread after it, and marking it read is an action of its own, with
      // its own read-back (ACT-1). A reply the user never heard keeps its mark.
      const sent = await bb().send({ threadId: held(proposal.threadId), text: held(proposal.text), note: voiceNote(proposal.words) });
      return done(sent.delivery === "queued" ? `Queued for ${where}${QUEUED[sent.waitsFor ?? "other"]}` : `Sent to ${where}.`);
    }
    case "start":
      await bb().start({ projectId: held(proposal.projectId), text: held(proposal.text), note: voiceNote(proposal.words) });
      return done(`Started a new thread in ${proposal.projectName}.`);
    case "stop":
      await bb().stop(held(proposal.threadId));
      return done(`Stopped ${where}.`);
    case "rename": {
      const threadId = held(proposal.threadId);
      const title = held(proposal.text);
      // The title it has now, not the one the read-back named: it is what "it was" says and what undo writes.
      // This read can be slow, so whether the rename is still wanted is asked after it, not before.
      const row = (await reads.threads()).rows.find((each) => each.id === threadId);
      if (row === undefined) throw new NotDone("that thread is no longer there");
      await bb().rename(threadId, title);
      const back = canBeReadBack(row.title) ? undo("rename", row.title, spokenTitle({ title })) : null;
      return done(`Renamed: it was ${spokenTitle(row)}, it is now ${asSentence(title)}`, back);
    }
    case "pin":
      await bb().pin(held(proposal.threadId));
      return done(`Pinned ${where}.`, undo("unpin"));
    case "unpin":
      await bb().unpin(held(proposal.threadId));
      return done(`Unpinned ${where}.`, undo("pin"));
    case "mark_read":
      await bb().markRead(held(proposal.threadId));
      return done(`Marked ${where} as read.`, undo("mark_unread"));
    case "mark_unread":
      await bb().markUnread(held(proposal.threadId));
      return done(`Marked ${where} as unread.`, undo("mark_read"));
    default:
      // The catalog has no such action, whatever the proposal says: the port is never reached.
      throw new NotDone(NOT_WHOLE);
  }
}

/**
 * Carries out exactly what the proposal holds, once (CF-4). Never rejects: a failure is an outcome, "Not done: …"
 * (F-3), with the error's message beside it for the log. `reads` is for a rename alone, which says what the
 * title was. `wanted` is asked just before bb is changed: once it says no (the action's time is up, the session
 * has ended), nothing is written, so that an action the voice has called unknown is not carried out afterwards.
 */
export async function carryOut(port: ActionsPort, proposal: Proposal, reads: BbReads, wanted: () => boolean = () => true): Promise<Carried> {
  try {
    return { ...(await run(port, proposal, reads, wanted)), fault: null };
  } catch (error) {
    return { ok: false, sentence: `Not done: ${reasonOf(error)}.`, undo: null, fault: faultOf(error) };
  }
}
