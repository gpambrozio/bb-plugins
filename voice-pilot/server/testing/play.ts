// Plays a list of events into the session core, for tests: each acceptance scenario is such a list.
import { step } from "../core/step";
import type { Effect, Event, State } from "../core/types";

/** Steps the events in order from `state`. Returns the last state and every effect, oldest first. */
export function play(state: State, events: Event[]): { state: State; effects: Effect[] } {
  const effects: Effect[] = [];
  let current = state;
  for (const event of events) {
    const out = step(current, event);
    current = out.state;
    effects.push(...out.effects);
  }
  return { state: current, effects };
}
