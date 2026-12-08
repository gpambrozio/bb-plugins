/**
 * What every bb window loads at startup is app.tsx and what it imports;
 * the Terminals page loads from its own chunk (`experimental_lazy`). Before
 * that split the startup bundle was 706 KB, nearly all of it xterm, zod and
 * the page. This walks app.tsx's run-time imports (not `import type`, not
 * the lazy `import()`) and fails when one reaches the page, xterm or zod
 * again, which would put them back in every window's startup.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");

/** The specifiers a file imports at run time: static imports and re-exports, side-effect imports included. */
function runtimeImports(source: string): string[] {
  const specifiers: string[] = [];
  const statement = /^\s*(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?["']([^"']+)["']/gm;
  for (const match of source.matchAll(statement)) specifiers.push(match[1]!);
  return specifiers;
}

function resolveLocal(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = join(root, specifier.slice(2));
  else if (specifier.startsWith(".")) base = join(dirname(from), specifier);
  else return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (/\.(ts|tsx)$/.test(candidate) && existsSync(candidate)) return candidate;
  }
  if (/\.js$/.test(base)) return resolveLocal(from, specifier.replace(/\.js$/, ""));
  throw new Error(`${relative(root, from)}: cannot resolve ${specifier}`);
}

/** Every local file app.tsx reaches at run time, and every package any of them imports. */
function startupGraph(): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const pending = [join(root, "app.tsx")];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    for (const specifier of runtimeImports(readFileSync(file, "utf8"))) {
      const local = resolveLocal(file, specifier);
      if (local === null) packages.add(specifier);
      else pending.push(local);
    }
  }
  return { files, packages };
}

describe("the startup bundle", () => {
  const { files, packages } = startupGraph();
  const names = [...files].map((file) => relative(root, file));

  it("reads the imports it walks", () => {
    // A guard on the walk itself: the overlays and the settings section are in it.
    expect(names).toEqual(expect.arrayContaining(["app.tsx", "app/chat-delivery.tsx", "app/app-unload.ts", "app/agent-instructions-section.tsx"]));
    expect(packages).toContain("@get-bb/plugin-sdk/app");
  });

  it("leaves the Terminals page and the terminal itself to the page's chunk", () => {
    expect(names).not.toContain("app/terminals-page.tsx");
    expect(names).not.toContain("app/live-terminals.ts");
    expect([...packages].filter((name) => name.startsWith("@xterm/"))).toEqual([]);
  });

  it("does not bundle zod", () => {
    expect(packages).not.toContain("zod");
  });
});
