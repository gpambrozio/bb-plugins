/**
 * The answer form as `learning_ask` describes it to an agent: one item shape with every kind's keys, each
 * once. `AnswerFormSchema` spells the shared keys out for each of its fifteen kinds, which made the tool
 * 16.7 KB, more than bb's whole budget for the tools Antigravity lists (`listed-tools.ts`). The brief's
 * "Answer forms" says which keys each kind takes, and `SessionService.ask` checks what was sent against
 * `AnswerFormSchema` and refuses it with the reasons, so this only has to accept every valid form.
 */
import { z } from "zod";

import { FIELD_KINDS } from "../shared/answer-form";

const text = (description?: string) => (description === undefined ? z.string().optional() : z.string().optional().describe(description));
const number = (description?: string) => (description === undefined ? z.number().optional() : z.number().optional().describe(description));
const options = z.array(z.object({ value: z.string(), label: z.string() }));

export const FormItemParameter = z.object({
  kind: z.enum([...FIELD_KINDS, "section", "note"]).describe("A control the learner answers with, a section heading, or a note between fields"),
  id: text("Every field needs one, unique in the form: a letter, then up to 39 letters, digits, - or _. The answer is keyed by it"),
  label: text("Every field needs one: what the learner reads"),
  help: text("Markdown under a field's label or a section's title; backticked workspace paths open as links"),
  required: z.boolean().optional().describe("Defaults to true; false for a field the learner may leave empty"),
  width: z.enum(["full", "half", "third"]).optional().describe("full (default) takes the line; half and third share it with neighbours"),
  title: text("section: its heading"),
  text: text("note: its Markdown"),
  placeholder: text(),
  default: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional().describe("The answer at first, in the kind's own type; for choice an option value, for multi-choice a list of them"),
  minLength: number(),
  maxLength: number("Characters; for list, per entry"),
  rows: z
    .union([z.number(), z.array(z.object({ id: z.string(), label: z.string() }))])
    .optional()
    .describe("long-text and code: height in lines. table: its rows"),
  language: text("code: shown beside the label, e.g. ts"),
  min: number("number, scale (default 1), slider (needed)"),
  max: number("number, scale (default 5; at most 11 points), slider (needed)"),
  step: number(),
  unit: text(),
  minLabel: text("scale, slider: words at the low end"),
  maxLabel: text("scale, slider: words at the high end"),
  pointLabels: z.array(z.string()).optional().describe("scale: one per point, low to high"),
  options: options.optional().describe("choice, multi-choice: 2 to 20; the answer records the value"),
  display: z.enum(["auto", "radio", "dropdown"]).optional(),
  minSelected: number(),
  maxSelected: number(),
  yesLabel: text(),
  noLabel: text(),
  items: options.optional().describe("ranking: 2 to 12, in the order first shown; do not give away the answer"),
  left: options.optional().describe("matching: each gets one of right"),
  right: options.optional(),
  oneToOne: z.boolean().optional().describe("matching: use each right item once"),
  minEntries: number(),
  maxEntries: number("list: at most 12"),
  columns: z
    .array(z.object({ id: z.string(), label: z.string(), control: z.enum(["text", "number", "choice", "checkbox"]), options: options.optional(), placeholder: z.string().optional() }))
    .optional()
    .describe("table: at most 6; a choice column needs options"),
});

export const AnswerFormParameter = z.object({ items: z.array(FormItemParameter) });
