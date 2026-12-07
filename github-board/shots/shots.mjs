// Shot list for GitHub Board's card in a thread's context: a thread started from a card, with the
// card as a row of the thread context card on a desktop window and as a segment above the composer at
// phone width, light and dark, and a GIF of the row. Run with `npm run shots -- github-board` in
// tools/shots; it writes into github-board/docs/screenshots/.
//
// The dev bb has no `gh`, so the board itself shows nothing here (the plugin reports that it needs
// configuration). The thread comes from the plugin's own `send`, which needs no `gh`: it spawns the
// thread on the scripted agent with the card as its plugin metadata, as Send to chat does. The card is
// made up; nothing reaches GitHub.

const PROJECT = "Acme Web";
const CARD = {
  id: "I_demo128",
  repository: "acme/web",
  number: 128,
  title: "Sign-in loses the page you asked for",
  url: "https://github.com/acme/web/issues/128",
  author: "octo-dev",
  labels: ["bug"],
};
const ROW = `web#${CARD.number}: ${CARD.title}`;
const PROMPT = `Fix acme/web#${CARD.number}: ${CARD.title}`;

export const turns = [
  {
    match: "Sign-in loses the page",
    reply:
      "The session cookie is written after the redirect, so the dashboard sees no session and sends you home. Setting it first keeps the page you asked for; a new test signs in from a deep link.",
    tools: [
      { title: "Read src/auth/login.ts", kind: "read" },
      { title: "Edit src/auth/login.ts", kind: "edit" },
      { title: "npm test", kind: "execute" },
    ],
  },
  { match: "changelog", reply: "Added an entry for the sign-in fix.", tools: [{ title: "Edit CHANGELOG.md", kind: "edit" }] },
];

export async function seed({ bb, seed }) {
  const project = seed.project(PROJECT, { "README.md": "# Acme Web\n\nThe Acme customer site.\n" });
  await seed.thread({ projectId: project.id, title: "Update the changelog", prompt: "Update the changelog" });
  // What Send to chat's composer would hand over for the scripted agent (its one model is "demo").
  const { threadId } = seed.rpc("github-board", "send", {
    card: CARD,
    request: {
      projectId: project.id,
      providerId: "acp-demo",
      model: "demo",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      executionInputSources: {},
      environment: { type: "project-default" },
      input: [{ type: "text", text: PROMPT }],
    },
  });
  await seed.waitForEvent(threadId, "turn/completed", 1);
}

function cardThreadId(bb) {
  const listed = bb.cliJson(["thread", "list", "--json"]);
  const thread = (listed.threads ?? listed).find((t) => t.originPluginId === "github-board");
  if (!thread) throw new Error(`no thread was started on #${CARD.number}`);
  return thread.id;
}

/** The thread with its reply drawn and the card shown, in the context card or above the composer. */
async function openThread(shots, variant, threadId, cardText) {
  const page = await shots.page(variant, `/threads/${threadId}`);
  await page.getByText(/Setting it first keeps the page/).first().waitFor();
  await page.getByText(cardText, { exact: true }).first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(600);
  return page;
}

/** bb shows the thread context card only beside a transcript wide enough for both; 1280 px is not. */
const WIDE = { width: 1680, height: 900 };

export async function shoot({ bb, shots, VARIANTS }) {
  const threadId = cardThreadId(bb);
  const wideLight = { ...VARIANTS.desktopLight, name: "wide-light", viewport: WIDE };
  const wideDark = { ...VARIANTS.desktopDark, name: "wide-dark", viewport: WIDE };
  for (const [variant, file] of [
    [wideLight, "thread-context-card-light.png"],
    [wideDark, "thread-context-card-dark.png"],
  ]) {
    const page = await openThread(shots, variant, threadId, ROW);
    await shots.still(page, file);
    await shots.closePage(page);
  }
  for (const [variant, file] of [
    [VARIANTS.phoneLight, "thread-context-row-phone-light.png"],
    [VARIANTS.phoneDark, "thread-context-row-phone-dark.png"],
  ]) {
    const page = await openThread(shots, variant, threadId, `web#${CARD.number}`);
    await shots.still(page, file);
    await shots.closePage(page);
  }
  await shots.video(
    "thread-context",
    wideLight,
    async (page) => {
      await page.goto(new URL(`/threads/${threadId}`, page.url()).href, { waitUntil: "networkidle" });
      const row = page.getByText(ROW, { exact: true }).first();
      await row.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      await row.hover();
      await page.waitForTimeout(2000);
      // Narrower than the context card needs: bb moves the card above the composer.
      await page.setViewportSize({ width: 1100, height: WIDE.height });
      await page.getByText(`web#${CARD.number}`, { exact: true }).first().waitFor();
      await page.waitForTimeout(2500);
    },
    { formats: ["gif"] },
  );
}
