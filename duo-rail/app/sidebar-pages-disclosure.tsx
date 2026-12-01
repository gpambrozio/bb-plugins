// SPIKE: the sidebar-footer disclosure that answers the rail's requests for a sidebar page. See
// sidebar-bridge.ts.
import { experimental_useSidebarNavigation, type ExperimentalSidebarFooterDisclosureProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";

import { sidebarBridge } from "./sidebar-bridge";

export function SidebarPagesDisclosure({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  const navigation = experimental_useSidebarNavigation();
  // Drawn empty while it answers the rail, so it does not flash a list on the way.
  const [answering, setAnswering] = useState(sidebarBridge.isWaiting);
  useEffect(() => {
    setAnswering(sidebarBridge.serve(navigation, dismiss));
  }, [navigation, dismiss]);
  if (answering) return null;
  return (
    <div className="flex flex-col gap-1 px-2 py-1 text-xs" data-testid="duo-rail-sidebar-pages">
      <p className="text-muted-foreground">Duo Rail (test): the sidebar pages it can open</p>
      {navigation.items.map((item) => (
        <p key={item.id} className="truncate">
          {item.label} <span className="text-muted-foreground">{item.id}</span>
        </p>
      ))}
    </div>
  );
}
