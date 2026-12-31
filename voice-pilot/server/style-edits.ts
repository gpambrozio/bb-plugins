// The voice's edit of its own instructions waits, staged, in one key-value row until the user applies or
// rejects it (I-1). Staging arrives with a later slice. Here is only the row's name and the shape it will have,
// because the earlier version kept an edit of its own under the same name: an edit of that version's
// instructions, which this one does not have. Such a row is cleared when the plugin loads.
import { z } from "zod";

export const STAGED_EDIT_KEY = "staged-instructions-edit";

/** A staged edit of the Instructions setting: the text proposed, and the text it was made against. */
export const StagedStyleEditSchema = z.object({
  /** Marks the row as this version's: the earlier version's has no such field. */
  kind: z.literal("style-edit"),
  proposed: z.string(),
  base: z.string(),
  stagedAt: z.number(),
});

/** Deletes the staged row when it is not an edit in this version's shape. Answers whether it deleted one. */
export async function clearUnreadableStagedEdit(kv: { get<T>(key: string): Promise<T | undefined>; delete(key: string): Promise<void> }): Promise<boolean> {
  const staged = await kv.get<unknown>(STAGED_EDIT_KEY);
  if (staged === undefined || StagedStyleEditSchema.safeParse(staged).success) return false;
  await kv.delete(STAGED_EDIT_KEY);
  return true;
}
