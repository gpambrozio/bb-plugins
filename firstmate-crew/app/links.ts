/** The web addresses written in a backlog line, as links a card can show: pull requests, artifacts and the rest. Pure. */
export type LinkKind = "pull" | "artifact" | "web";

export interface CardLink {
  href: string;
  kind: LinkKind;
  label: string;
}

const ADDRESS = /https?:\/\/[^\s<>"'`|]+/g;
const GITHUB = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+\/[^/\s]+)\/(pull|issues)\/(\d+)(.*)$/;
const ARTIFACT = /^https?:\/\/claude\.ai\/(?:code\/)?artifact\//;

/** An address as prose holds it, without the sentence's own punctuation: a closing bracket stays only if it was opened. */
function trimmed(raw: string): string {
  let href = raw;
  for (;;) {
    const last = href.at(-1) ?? "";
    const opener = last === ")" ? "(" : last === "]" ? "[" : null;
    const unopened = opener !== null && href.split(last).length > href.split(opener).length;
    if (!unopened && !/[.,;:!?*]/.test(last)) return href;
    href = href.slice(0, -1);
  }
}

/** A link for one address: "you/web#42", "Artifact", or the address without its scheme. */
export function linkOf(href: string): CardLink {
  const github = GITHUB.exec(href);
  if (github !== null) {
    const [, repository, kind, number, rest = ""] = github;
    const part = /^\/?$/.test(rest) ? "" : rest.includes("#") ? " (comment)" : ` (${rest.replace(/^\//, "")})`;
    return { href, kind: kind === "pull" ? "pull" : "web", label: `${repository}#${number}${part}` };
  }
  if (ARTIFACT.test(href)) return { href, kind: "artifact", label: "Artifact" };
  return { href, kind: "web", label: href.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") };
}

/** Every address in the texts, each once, pull requests first, then artifacts; several artifacts are numbered. */
export function linksIn(...texts: ReadonlyArray<string | null | undefined>): CardLink[] {
  const addresses = texts.flatMap((text) => [...(text ?? "").matchAll(ADDRESS)].map(([raw]) => trimmed(raw)));
  const links = [...new Set(addresses)].map(linkOf);
  const of = (kind: LinkKind) => links.filter((link) => link.kind === kind);
  const artifacts = of("artifact");
  return [
    ...of("pull"),
    ...(artifacts.length > 1 ? artifacts.map((link, index) => ({ ...link, label: `Artifact ${index + 1}` })) : artifacts),
    ...of("web"),
  ];
}
