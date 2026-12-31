import { describe, expect, it } from "vitest";

import { STAGED_EDIT_KEY, clearUnreadableStagedEdit } from "./style-edits";

function kv(rows: Record<string, unknown>) {
  return {
    rows,
    get: async <T>(key: string) => rows[key] as T | undefined,
    delete: async (key: string) => {
      delete rows[key];
    },
  };
}

describe("the staged edit an earlier version left", () => {
  it("is cleared: it is an edit of that version's instructions, in that version's shape", async () => {
    // The earlier version's row, as its prompt-edits wrote it.
    const earlier = { id: "edit_1", proposed: "Be brief.", base: "Be thorough.", summary: "Shorter answers", stagedAt: 1_700_000_000_000, replaced: null };
    const store = kv({ [STAGED_EDIT_KEY]: earlier, another: 1 });
    expect(await clearUnreadableStagedEdit(store)).toBe(true);
    expect(store.rows).toEqual({ another: 1 });
  });

  it.each([["text"], [42], [null], [{ kind: "style-edit" }], [[]]])("clears a row that holds %j", async (value) => {
    const store = kv({ [STAGED_EDIT_KEY]: value });
    expect(await clearUnreadableStagedEdit(store)).toBe(true);
    expect(store.rows).toEqual({});
  });

  it("keeps an edit in this version's shape, and does nothing when there is no row", async () => {
    const staged = { kind: "style-edit", proposed: "Call me Sam.", base: "Speak plainly.", stagedAt: 1_800_000_000_000 };
    const store = kv({ [STAGED_EDIT_KEY]: staged });
    expect(await clearUnreadableStagedEdit(store)).toBe(false);
    expect(store.rows).toEqual({ [STAGED_EDIT_KEY]: staged });
    expect(await clearUnreadableStagedEdit(kv({}))).toBe(false);
  });
});
