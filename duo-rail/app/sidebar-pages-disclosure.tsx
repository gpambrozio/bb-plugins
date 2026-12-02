// The sidebar-footer disclosure that answers the rail's and the editor's requests for bb's sidebar pages.
// bb draws it inside the sidebar, only while it is open; see sidebar-bridge.ts.
import { experimental_useSidebarNavigation, type ExperimentalSidebarFooterDisclosureProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useState, useSyncExternalStore } from "react";

import { sidebarBridge } from "./sidebar-bridge";

export function SidebarPagesDisclosure({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  const navigation = experimental_useSidebarNavigation();
  // A new request while the owner has it open is answered too.
  const requests = useSyncExternalStore(sidebarBridge.subscribe, sidebarBridge.version);
  // Drawn empty while it answers, so it does not flash its text on the way.
  const [answering, setAnswering] = useState(sidebarBridge.isWaiting);
  useEffect(() => {
    setAnswering(sidebarBridge.serve(navigation, dismiss));
  }, [navigation, dismiss, requests]);
  // Closed (by the owner, or by itself): an open it was handed and could not answer is abandoned.
  useEffect(() => () => sidebarBridge.closed(), []);
  if (answering) return null;
  // Opened by the owner from the footer: say what it is for.
  return (
    <p className="px-2 py-1 text-xs text-muted-foreground" data-testid="duo-rail-sidebar-pages">
      Duo Rail's buttons open bb's sidebar pages through this item. You can hide it from the footer; the buttons keep working.
    </p>
  );
}
