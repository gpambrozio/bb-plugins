// Carries out a proposal the user said yes to, through the port, and says what became of it. (Slice 2, task B.)
import type { ActionOutcome, Proposal } from "../catalog/types";
import type { ActionsPort } from "./port";

/** Never rejects: a failure is an outcome, "Not done: …" (F-3). */
export async function carryOut(_port: ActionsPort, _proposal: Proposal): Promise<ActionOutcome> {
  throw new Error("carryOut is not built yet.");
}
