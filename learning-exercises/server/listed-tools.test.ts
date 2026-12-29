import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it, vi } from "vitest";

import { AnswerFormSchema, FormItemSchema, parseAnswerForm } from "../shared/answer-form";
import { AnswerFormParameter, FormItemParameter } from "./form-parameter";
import { ORIENT_TOOL_NAMES, registerOrientationTools } from "./orientation-tools";
import { registerTools, sessionTools, TOOL_NAMES } from "./tools";

function register(refuseMark = false) {
  const { bb, harness } = createFakePluginHost({ pluginId: "learning-exercises" });
  const registerTool = bb.agents.registerTool.bind(bb.agents);
  const marked: string[] = [];
  vi.spyOn(bb.agents, "registerTool").mockImplementation(((tool: { name: string; experimental_alwaysListed?: boolean }) => {
    // As bb before 0.52 answers (SDK 0.6.104 to 0.6.216).
    if (refuseMark && "experimental_alwaysListed" in tool) throw new Error(`registerTool: tool "${tool.name}" contains unknown field: experimental_alwaysListed`);
    registerTool(tool as never);
    if (tool.experimental_alwaysListed === true) marked.push(tool.name);
  }) as never);
  registerTools(bb, sessionTools({} as never));
  registerOrientationTools(bb, {} as never);
  return { tools: harness.registrations.agentTools, marked };
}

/** What bb counts against its budget: a tool's name, description and input schema as UTF-8 JSON. */
const listedBytes = (names: readonly string[]) =>
  register()
    .tools.filter((tool) => names.includes(tool.name))
    .reduce((sum, { name, description, inputSchema }) => sum + Buffer.byteLength(JSON.stringify({ name, description, inputSchema }), "utf8"), 0);

describe("the tools' listing on Antigravity", () => {
  it("marks every tool as always listed", () => {
    const { tools, marked } = register();
    expect(marked.sort()).toEqual([...TOOL_NAMES, ...ORIENT_TOOL_NAMES].sort());
    expect(tools.map((tool) => tool.name).sort()).toEqual(marked);
  });

  it("registers them unmarked on a bb that does not know the mark", () => {
    const { tools, marked } = register(true);
    expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES, ...ORIENT_TOOL_NAMES].sort());
    expect(marked).toEqual([]);
  });

  it("does not hide another registration error", () => {
    const { bb } = createFakePluginHost({ pluginId: "learning-exercises" });
    vi.spyOn(bb.agents, "registerTool").mockImplementation(() => {
      throw new Error("invalid tool name");
    });
    expect(() => registerTools(bb, sessionTools({} as never))).toThrow("invalid tool name");
  });

  // bb 0.52 lists 16,000 bytes of marked tools, bb's own and every plugin's together.
  it("keeps each set small enough to share bb's 16,000-byte budget", () => {
    expect(listedBytes(TOOL_NAMES)).toBeLessThan(8_000);
    expect(listedBytes(ORIENT_TOOL_NAMES)).toBeLessThan(8_000);
  });
});

describe("the form parameter", () => {
  const kinds = FormItemSchema.options.map((schema) => ({ kind: schema.shape.kind.value, keys: Object.keys(schema.shape) }));

  it("has every kind and every key the form schema has", () => {
    expect([...FormItemParameter.shape.kind.options].sort()).toEqual(kinds.map(({ kind }) => kind).sort());
    expect(Object.keys(FormItemParameter.shape).sort()).toEqual([...new Set(kinds.flatMap(({ keys }) => keys))].sort());
  });

  it("passes a valid form of every kind on unchanged", () => {
    const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
    const base = { label: "L", help: "H", required: false, width: "half" };
    const form = {
      items: [
        { kind: "section", title: "S", help: "H" },
        { kind: "note", text: "N" },
        { kind: "text", id: "f1", ...base, placeholder: "p", default: "xy", minLength: 1, maxLength: 9 },
        { kind: "long-text", id: "f2", ...base, placeholder: "p", default: "xy", minLength: 1, maxLength: 9, rows: 3 },
        { kind: "code", id: "f3", ...base, language: "ts", placeholder: "p", default: "xy", maxLength: 9, rows: 3 },
        { kind: "number", id: "f4", ...base, placeholder: "p", min: 0, max: 9, step: 1, unit: "ms", default: 2 },
        { kind: "slider", id: "f5", ...base, min: 0, max: 9, step: 1, unit: "ms", minLabel: "lo", maxLabel: "hi", default: 2 },
        { kind: "choice", id: "f6", ...base, options, display: "radio", default: "a" },
        { kind: "multi-choice", id: "f7", ...base, options, minSelected: 1, maxSelected: 2, default: ["a"] },
        { kind: "yes-no", id: "f8", ...base, yesLabel: "y", noLabel: "n", default: true },
        { kind: "scale", id: "f9", ...base, min: 1, max: 3, minLabel: "lo", maxLabel: "hi", pointLabels: ["1", "2", "3"], default: 2 },
        { kind: "ranking", id: "f10", ...base, items: options },
        { kind: "matching", id: "f11", ...base, left: options, right: options, oneToOne: true },
        { kind: "list", id: "f12", ...base, placeholder: "p", minEntries: 1, maxEntries: 3, maxLength: 50 },
        { kind: "table", id: "f13", ...base, rows: [{ id: "r1", label: "R" }], columns: [{ id: "c1", label: "C", control: "choice", options, placeholder: "p" }] },
      ],
    };
    // The fixture uses every key of every kind, so a key this parameter dropped or mistyped would show.
    for (const { kind, keys } of kinds) expect(Object.keys(form.items.find((item) => item.kind === kind)!).sort()).toEqual([...keys].sort());
    expect(AnswerFormSchema.parse(form)).toEqual(form);
    expect(AnswerFormParameter.parse(form)).toEqual(form);
    expect(parseAnswerForm(AnswerFormParameter.parse(form))).toEqual({ form });
  });
});
