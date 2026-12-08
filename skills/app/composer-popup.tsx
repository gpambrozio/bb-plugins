/**
 * The Skills list in bb's own composer popup, opened by the composer button
 * and by the "browse skills" composer command. bb places it above or below the
 * composer as it does the mention menu, uses a drawer on a narrow window,
 * closes it on Escape or a click outside, and gives the editor its focus back
 * when it closes. Inside it, `useComposer()` is the composer that opened it.
 *
 * In a thread's composer, a button at the top opens the full panel, on the
 * skill being shown if any. The new-thread composer has no thread panel to
 * open, so it has no such button; its list is the selected project's, and a
 * change of selection under the open popup is a new list.
 */
import { type BbNavigate, useBbNavigate, useComposer } from "@get-bb/plugin-sdk/app";
import { type MouseEvent, useCallback, useRef } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

import type { SkillSubject } from "../shared/skills";
import { type Selection, SkillBrowser } from "./browser";
import { type LegacyPanelOpener, openSkillsTab, type SkillsTabRequest, usePanelController } from "./open-tab";
import { showsSkills, subjectOf } from "./subject";
import { useSkillList } from "./use-skills";

/** The popup's id in this plugin's composer customization. */
export const SKILLS_POPUP_ID = "skills";

/**
 * Opens the Skills popup in `composer`, or closes it if it is already open
 * there, so the button and the shortcut both toggle it.
 */
export function toggleSkillsPopup(composer: {
  experimental_openPopup(popupId: string): boolean;
  experimental_closePopup(): boolean;
}): void {
  if (composer.experimental_closePopup()) return;
  if (!composer.experimental_openPopup(SKILLS_POPUP_ID)) {
    toast.error("The Skills list opens only in a thread's message box or a new thread's.");
  }
}

/**
 * bb draws the popup inside the composer's form, and a press anywhere in that
 * form that is not on a control moves the focus to the editor — which closes
 * the popup. Kept here, a press on the list's text, a skill's body or the
 * scroll bar leaves the popup open, as the popover it replaced did. The root
 * takes the focus such a press would otherwise drop on the page, so Escape and
 * the browse command still reach the composer and close the popup.
 */
function keepPressInPopup(event: MouseEvent) {
  event.stopPropagation();
}

/** Only a thread has a side panel with the Skills tab in it. */
function hasPanel(subject: SkillSubject): boolean {
  return "threadId" in subject;
}

export function SkillsPopup() {
  const { scope } = useComposer();
  if (!showsSkills(scope)) return null;
  return <SkillsPopupContent />;
}

function SkillsPopupContent() {
  // bb 0.48 opens the tab through this surface's panel controller; bb
  // 0.45–0.47 have none, and open it through navigation instead.
  const panel = usePanelController();
  const navigate = useBbNavigate() as BbNavigate & { openThreadPanel?: LegacyPanelOpener };
  const composer = useComposer();
  const subject = subjectOf(composer.scope, composer.selection);
  // Mounted each time the popup opens, so each opening scans again; the
  // button's count follows, through the shared list.
  const { state } = useSkillList(subject);

  // The skill whose detail the popup shows, if any: **Open in panel** opens
  // the tab on it, as a tab of its own named after it.
  //
  // Changing screens removes the row or back link that had the focus, which
  // drops it on the page, outside the composer's form that handles Escape; the
  // root takes it back.
  const root = useRef<HTMLDivElement>(null);
  const selection = useRef<Selection | null>(null);
  const handleSelectionChange = useCallback((next: Selection | null) => {
    selection.current = next;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) root.current?.focus({ preventScroll: true });
  }, []);

  function tabRequest(): SkillsTabRequest {
    const skill = selection.current;
    if (skill === null) return {};
    const name =
      skill.kind === "reported"
        ? skill.name
        : state.status === "ready"
          ? state.data.skills.find((entry) => entry.id === skill.id)?.name
          : undefined;
    return { title: name === undefined ? "Skills" : `Skills: ${name}`, params: { skill } };
  }

  function openPanel() {
    const request = tabRequest();
    composer.experimental_closePopup();
    const legacy = navigate.openThreadPanel?.bind(navigate) ?? null;
    if (!openSkillsTab(panel, legacy, request)) {
      toast.error("This view has no side panel. Open the thread itself to see the Skills panel.");
    }
  }

  return (
    <div
      ref={root}
      className="flex max-h-[min(32rem,70vh)] flex-col outline-none"
      tabIndex={-1}
      data-testid="skills-popup"
      onMouseDown={keepPressInPopup}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <span className="text-sm font-medium text-foreground">Skills</span>
        {subject !== null && hasPanel(subject) ? (
          <Button type="button" variant="link" size="sm" className="h-auto px-0" onClick={openPanel}>
            Open in panel
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* The composer under this popup is already the subject's, so after
            Add to chat the popup only has to close; bb gives the editor its
            focus back as it does. */}
        {subject === null ? (
          // A new-thread composer whose project or provider bb has not resolved yet.
          <p className="p-3 text-sm text-muted-foreground">Loading skills…</p>
        ) : (
          <SkillBrowser
            subject={subject}
            frame="popup"
            list={state}
            onSelectionChange={handleSelectionChange}
            onAdded={() => composer.experimental_closePopup()}
          />
        )}
      </div>
    </div>
  );
}
