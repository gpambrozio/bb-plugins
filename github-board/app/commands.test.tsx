// @vitest-environment jsdom
/**
 * The palette commands open the board through the navigator bb hands their
 * `run` (bb 0.51), bound to the surface that ran them.
 */
import type { BbNavigate, PluginCommandContext } from "@get-bb/plugin-sdk/app";
import { loadPluginApp } from "@get-bb/plugin-sdk/testing/app";
import { describe, expect, it, vi } from "vitest";

function commandContext(toPluginPanel: BbNavigate["toPluginPanel"]): PluginCommandContext {
  return { navigate: { toPluginPanel } as BbNavigate, threadId: null, projectId: null } as PluginCommandContext;
}

describe("the palette commands", () => {
  it("open the board and the prompt templates through the navigator of the surface that ran them", async () => {
    const app = await loadPluginApp(() => import("../app"));
    const commands = new Map(app.commands.map((command) => [command.id, command]));
    expect([...commands.keys()]).toEqual(["open-board", "board-settings"]);

    const toPluginPanel = vi.fn();
    await commands.get("open-board")!.run(commandContext(toPluginPanel));
    expect(toPluginPanel).toHaveBeenLastCalledWith("board");
    await commands.get("board-settings")!.run(commandContext(toPluginPanel));
    expect(toPluginPanel).toHaveBeenLastCalledWith("board", { subPath: "prompts" });
  });

  it("need no app overlay to have mounted first", async () => {
    const app = await loadPluginApp(() => import("../app"));
    const toPluginPanel = vi.fn();
    // No overlay is rendered here: the command works from its context alone.
    await app.commands[0]!.run(commandContext(toPluginPanel));
    expect(toPluginPanel).toHaveBeenCalledTimes(1);
  });
});
