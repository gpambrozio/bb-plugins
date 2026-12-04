// @vitest-environment jsdom
/**
 * A card's Files button: none without files, the count on it, a fresh list each time it opens (work first,
 * newest first, the first mate's instructions folded away), and a picked file opened in bb's preview
 * through the first mate's workspace.
 */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NO_FILES, type CardFile, type CardFiles } from "../shared/types";
import { CardFilesButton, iconFor } from "./card-files";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const NOW = Date.now();
const FILES: CardFiles = { taskId: "fix-login", paths: ["notes/plan.md"], count: 4, more: false };

function file(path: string, minutesAgo: number, kind: CardFile["kind"] = "work"): CardFile {
  const name = path.split("/").at(-1) ?? path;
  return { path, name, folder: path.slice(0, path.length - name.length - 1), size: 2048, modifiedMs: NOW - minutesAgo * 60_000, kind };
}

const LISTED = [
  file("data/fix-login/report.md", 2),
  file("data/fix-login/shots/home.png", 5),
  file("data/fix-login/brief.md", 60, "instruction"),
  file("notes/plan.md", 90),
];

function renderButton(
  files: CardFiles = FILES,
  list: () => unknown = () => ({ files: LISTED, more: false }),
  mateThreadId: string | null = "thr_mate",
) {
  return renderSlot(
    { component: CardFilesButton },
    { files, mateThreadId, subject: "fix-login" },
    {
      rpc: { "card.files": list },
      sdk: { threads: { get: async () => ({ id: "thr_mate", environmentId: "env_home" }) } } as never,
      openFilePreview: () => true,
    },
  );
}

const button = () => screen.getByRole("button", { name: /^Files of fix-login/ });

describe("CardFilesButton", () => {
  it("draws nothing for a card with no files, or with no first mate to open them through", () => {
    const none = renderButton(NO_FILES);
    expect(none.container.textContent).toBe("");
    cleanup();
    const noMate = renderButton(FILES, undefined, null);
    expect(noMate.container.textContent).toBe("");
  });

  it("shows the count, with a plus when the listing was capped", () => {
    renderButton();
    expect(button().getAttribute("aria-label")).toBe("Files of fix-login: 4");
    expect(button().textContent).toContain("4");
    cleanup();
    renderButton({ ...FILES, count: 200, more: true });
    expect(button().getAttribute("aria-label")).toBe("Files of fix-login: 200+");
  });

  it("lists the files when opened, what the work produced first and the instructions folded", async () => {
    const view = renderButton();
    fireEvent.click(button());
    await screen.findByRole("button", { name: "Open data/fix-login/report.md" });
    expect(view.rpcCalls).toEqual([{ method: "card.files", input: { taskId: "fix-login", paths: ["notes/plan.md"] } }]);
    const opens = screen.getAllByRole("button", { name: /^Open / }).map((row) => row.getAttribute("aria-label"));
    expect(opens).toEqual(["Open data/fix-login/report.md", "Open data/fix-login/shots/home.png", "Open notes/plan.md"]);
    const report = screen.getByRole("button", { name: "Open data/fix-login/report.md" });
    expect(within(report).getByText("data/fix-login · 2.0 KB · 2m ago")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "The first mate's instructions (1)" }));
    expect(screen.getByRole("button", { name: "Open data/fix-login/brief.md" })).toBeTruthy();
  });

  it("reads the list again every time it opens, so new files show", async () => {
    let listed = LISTED.slice(0, 1);
    const view = renderButton(FILES, () => ({ files: listed, more: false }));
    fireEvent.click(button());
    await screen.findByRole("button", { name: "Open data/fix-login/report.md" });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Open data/fix-login/report.md" })).toBeNull());

    listed = [file("data/fix-login/pass-2.md", 0), ...LISTED.slice(0, 1)];
    fireEvent.click(button());
    await screen.findByRole("button", { name: "Open data/fix-login/pass-2.md" });
    expect(view.rpcCalls.filter((call) => call.method === "card.files")).toHaveLength(2);
  });

  it("opens a picked file in bb's preview, in the first mate's workspace, and closes the list", async () => {
    const view = renderButton();
    fireEvent.click(button());
    fireEvent.click(await screen.findByRole("button", { name: "Open data/fix-login/shots/home.png" }));
    await waitFor(() =>
      expect(view.navigateCalls).toEqual([
        {
          method: "experimental_openFilePreview",
          options: { target: { kind: "workspace", environmentId: "env_home", path: "data/fix-login/shots/home.png" }, location: null },
        },
      ]),
    );
    expect(screen.queryByRole("button", { name: "Open data/fix-login/report.md" })).toBeNull();
  });

  it("says why when the list cannot be read", async () => {
    renderButton(FILES, () => {
      throw new Error("The home is not ready.");
    });
    fireEvent.click(button());
    expect((await screen.findByRole("alert")).textContent).toBe("Could not list the files: The home is not ready.");
  });
});

describe("iconFor", () => {
  it("draws text, code and other files apart", () => {
    expect(iconFor("report.md")).toBe("FileText");
    expect(iconFor("report.html")).toBe("Code");
    expect(iconFor("result.json")).toBe("Code");
    expect(iconFor("home.png")).toBe("File");
  });
});
