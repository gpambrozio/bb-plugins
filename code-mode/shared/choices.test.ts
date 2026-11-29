import { describe, expect, it } from "vitest";

import { toggleReason, toggleState } from "./choices";

const config = { projectNames: { SurfTracker: true }, hosts: {} };

describe("the toggle's state", () => {
  it("follows the project's default until the owner clicks it there", () => {
    expect(toggleState({ projectNames: {}, allProjects: false }, config, "SurfTracker")).toEqual({ on: true, source: "default" });
    expect(toggleState({ projectNames: {}, allProjects: false }, config, "Billing API")).toEqual({ on: false, source: "default" });
  });

  it("then is the owner's choice for that project, either way", () => {
    expect(toggleState({ projectNames: { SurfTracker: false }, allProjects: false }, config, "SurfTracker")).toEqual({ on: false, source: "choice" });
    expect(toggleState({ projectNames: { "Billing API": true }, allProjects: false }, config, "Billing API")).toEqual({ on: true, source: "choice" });
  });

  it("reads the pre-release switch for every project as on wherever the owner hasn't chosen", () => {
    const earlier = { projectNames: { SurfTracker: false }, allProjects: true };
    expect(toggleState(earlier, config, "Billing API")).toEqual({ on: true, source: "earlier" });
    expect(toggleState(earlier, config, "SurfTracker")).toEqual({ on: false, source: "choice" });
  });

  it("ignores names inherited from Object.prototype", () => {
    expect(toggleState({ projectNames: {}, allProjects: false }, config, "constructor")).toEqual({ on: false, source: "default" });
  });

  it("gives each source its own reason", () => {
    expect(toggleReason({ on: true, source: "choice" })).toBe("your toolbar choice for this project");
    expect(toggleReason({ on: false, source: "choice" })).toBe("your toolbar choice for this project is off");
    expect(toggleReason({ on: true, source: "earlier" })).toBe("your earlier toolbar choice for every project");
    expect(toggleReason({ on: true, source: "default" })).toBe("the project's default");
  });
});
