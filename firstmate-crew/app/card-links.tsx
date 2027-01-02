/** The pull requests, artifacts and other addresses of a card, each a link that opens as bb opens links. */
import { UrlLink } from "@get-bb/plugin-sdk/app";

import { Icon } from "../components/ui/icon";
import { cn } from "../lib/utils";
import type { CardLink, LinkKind } from "./links";
import { SMALL } from "./sizes";

const ICONS: Readonly<Record<LinkKind, string>> = { pull: "GitPullRequest", artifact: "AppWindow", web: "ExternalLink" };

export function CardLinks({ links }: { links: readonly CardLink[] }) {
  if (links.length === 0) return null;
  return (
    <ul aria-label="Links" className={cn("flex flex-col items-start gap-1 max-md:pointer-coarse:gap-2.5", SMALL)}>
      {links.map((link) => (
        <li key={link.href} className="flex max-w-full items-center gap-1.5">
          <Icon name={ICONS[link.kind]} className="size-4 shrink-0 text-muted-foreground" />
          <UrlLink href={link.href} className="truncate text-foreground underline decoration-input underline-offset-2 hover:decoration-current">
            {link.label}
          </UrlLink>
        </li>
      ))}
    </ul>
  );
}
