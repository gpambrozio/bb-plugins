/**
 * The text the proposal view's editor starts from, of a file's three: what Apply will leave, else the
 * dream's version (a file the owner removed), else the memory's (one the dream deletes). The host uses
 * the same choice to say whether that text was cut for the view, which makes the file not editable.
 */
export function editorStart<T extends { text: string | null }>(result: T, proposed: T, current: T): T {
  if (result.text !== null) return result;
  if (proposed.text !== null) return proposed;
  return current;
}
