/** The action that opens a thread to tweak a waiting dry run, on the project card and the proposal view. */
import type { useBbNavigate } from "@get-bb/plugin-sdk/app";

export const TWEAK_LABEL = "Tweak in a thread";

/** Opens the thread beside the Dream page, so its tweaks show there; bb replaces the page where it cannot split. */
export function navigateToTweak(navigate: ReturnType<typeof useBbNavigate>, threadId: string): void {
  navigate.toThread(threadId, { split: true });
}
