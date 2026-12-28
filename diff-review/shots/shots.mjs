// Shot list for Diff Review's Review item in a thread's context, and a thread working across two
// repositories: the thread context card's Review row with its open comments, the Review tab it opens
// with the files grouped by repository, the segment above the composer where no card fits, and the
// tab's own open count. Run with `npm run shots -- diff-review` in tools/shots; it writes into
// diff-review/docs/screenshots/.
//
// The thread runs in the project's own checkout (not a worktree), so the extra folder's repository is
// labelled `../acme-shared`, as bb's Changes panel labels it. Its changes and the review comments are
// written by the seed (files on disk, the plugin's RPCs): the scripted agent runs nothing.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const PROJECT = "Acme Web";
const PROMPT = "Keep the page you asked for across sign-in";

const SESSION_BEFORE = [
  'import { cookies } from "./cookies";',
  "",
  "export function signIn(user: User, next: string): Response {",
  "  const response = redirect(next);",
  '  cookies.set("session", user.token);',
  "  return response;",
  "}",
  "",
].join("\n");
const SESSION_AFTER = [
  'import { cookies } from "./cookies";',
  'import { safeRedirect } from "@acme/shared";',
  "",
  "export function signIn(user: User, next: string): Response {",
  '  cookies.set("session", user.token, { sameSite: "lax" });',
  "  return safeRedirect(next);",
  "}",
  "",
].join("\n");
const SHARED_BEFORE = ["export function redirect(to: string): Response {", "  return Response.redirect(to, 302);", "}", ""].join("\n");
const SHARED_AFTER = [
  "export function redirect(to: string): Response {",
  "  return Response.redirect(to, 302);",
  "}",
  "",
  "/** Only paths on this site: anything else goes home. */",
  "export function safeRedirect(to: string): Response {",
  '  return redirect(to.startsWith("/") && !to.startsWith("//") ? to : "/");',
  "}",
  "",
].join("\n");

export const turns = [
  {
    match: "page you asked for",
    reply:
      "The session cookie is now set before the redirect, and the redirect goes through a new safeRedirect in the shared package, which keeps only paths on this site.",
    tools: [
      { title: "Edit src/session.ts", kind: "edit" },
      { title: "Edit ../acme-shared/src/redirect.ts", kind: "edit" },
    ],
  },
];

/** A git repository with one commit, outside any bb project. */
function repository(path, files, home) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(path, name)), { recursive: true });
    writeFileSync(join(path, name), content);
  }
  const git = (...args) =>
    execFileSync("git", ["-C", path, "-c", "user.name=Demo", "-c", "user.email=demo@example.com", ...args], { stdio: "ignore", env: { PATH: process.env.PATH, HOME: home } });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "Initial commit");
}

export async function seed({ bb, seed }) {
  const project = seed.project(PROJECT, { "README.md": "# Acme Web\n", "src/session.ts": SESSION_BEFORE });
  const shared = join(dirname(project.path), "acme-shared");
  repository(shared, { "README.md": "# Acme shared\n", "src/redirect.ts": SHARED_BEFORE }, seed.home);
  bb.cli(["project", "folder", "add", project.id, shared]);

  const thread = bb.cliJson(["thread", "spawn", "--project", project.id, "--provider", "acp-demo", "--environment", project.path, "--title", "Keep the page across sign-in", "--prompt", PROMPT, "--json"]);
  await seed.waitForEvent(thread.id, "turn/completed", 1);
  // What the agent's edits would have left: one change in each repository.
  writeFileSync(join(project.path, "src/session.ts"), SESSION_AFTER);
  writeFileSync(join(shared, "src/redirect.ts"), SHARED_AFTER);

  const view = seed.rpc("diff-review", "getReview", { threadId: thread.id, target: { kind: "uncommitted" } });
  if (!view.ok) throw new Error(`the Review tab could not load: ${view.message}`);
  const paths = view.files.map((file) => file.path);
  if (!paths.includes("../acme-shared/src/redirect.ts")) throw new Error(`the shared repository's change is not in the view: ${paths.join(", ")}`);
  const comment = (filePath, line, anchorContent, severity, body) =>
    seed.rpc("diff-review", "createThread", { sessionId: view.sessionId, threadId: thread.id, filePath, side: "new", startLine: line, endLine: line, severity, anchorContent, body });
  comment("src/session.ts", 5, '  cookies.set("session", user.token, { sameSite: "lax" });', "question", "Does the session cookie need `secure: true` too?");
  comment("../acme-shared/src/redirect.ts", 7, '  return redirect(to.startsWith("/") && !to.startsWith("//") ? to : "/");', "suggestion", "A backslash path (`/\\evil.com`) gets through this check; reject those as well.");
}

function threadId(bb) {
  const listed = bb.cliJson(["thread", "list", "--json"]);
  const thread = (listed.threads ?? listed).find((row) => row.title === "Keep the page across sign-in");
  if (!thread) throw new Error("the seeded thread is missing");
  return thread.id;
}

/** bb shows the thread context card only beside a transcript wide enough for both; 1280 px is not. */
const WIDE = { width: 1680, height: 900 };
const ROW = (page) => page.locator("button[data-thread-context-card-row]").filter({ hasText: "Review" }).first();

async function openThread(shots, variant, id) {
  const page = await shots.page(variant, `/threads/${id}`);
  await page.getByText(/safeRedirect in the shared package/).first().waitFor();
  return page;
}

export async function shoot({ bb, shots, VARIANTS }) {
  const id = threadId(bb);
  const wideLight = { ...VARIANTS.desktopLight, name: "wide-light", viewport: WIDE };
  const wideDark = { ...VARIANTS.desktopDark, name: "wide-dark", viewport: WIDE };

  for (const [variant, file] of [
    [wideLight, "review-context-and-repositories-light.png"],
    [wideDark, "review-context-and-repositories-dark.png"],
  ]) {
    const page = await openThread(shots, variant, id);
    const row = ROW(page);
    await row.waitFor({ timeout: 20_000 });
    await row.click();
    await page.locator("[data-repo-header]").nth(1).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    await shots.still(page, file);
    await shots.closePage(page);
  }

  await shots.video(
    "review-context",
    wideLight,
    async (page) => {
      await page.goto(new URL(`/threads/${id}`, page.url()).href, { waitUntil: "networkidle" });
      const row = ROW(page);
      await row.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      await row.hover();
      await page.waitForTimeout(1200);
      await row.click();
      const shared = page.locator("[data-repo-header]").nth(1);
      await shared.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      await page.mouse.move(WIDE.width - 300, 500);
      for (let step = 0; step < 6; step += 1) {
        await page.mouse.wheel(0, 120);
        await page.waitForTimeout(250);
      }
      await page.waitForTimeout(2000);
      // Narrower than the context card needs: bb shows the item above the composer instead.
      await page.setViewportSize({ width: 1100, height: WIDE.height });
      await page.getByRole("button", { name: /open of 2 comment threads/ }).first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(2500);
    },
    { formats: ["gif"] },
  );

  // The tab's own count (bb 0.52.1), last because it resolves the seeded comments.
  await shots.video(
    "review-tab-count",
    { ...VARIANTS.desktopLight, name: "tab-count" },
    async (page) => {
      await page.goto(new URL(`/threads/${id}`, page.url()).href, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /open of 2 comment threads/ }).first().click();
      const tab = (text) => page.getByRole("button", { name: text, exact: true }).first();
      await tab("Review (2 open)").or(tab("Review(2 open)")).first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(2500);
      for (const left of ["1 open", null]) {
        await page.getByRole("button", { name: "Resolve", exact: true }).first().click();
        if (left !== null) await page.getByText(`(${left})`, { exact: true }).first().waitFor({ timeout: 20_000 });
        else await page.getByText(/^\(\d+ open\)$/).first().waitFor({ state: "hidden", timeout: 20_000 });
        await page.waitForTimeout(2500);
      }
    },
    { formats: ["gif"] },
  );
}
