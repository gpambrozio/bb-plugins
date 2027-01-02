import { beforeEach, describe, expect, it } from "vitest";

import { taskThreads } from "./task-threads";
import { FakeThreads } from "./testing/fakes";

describe("taskThreads", () => {
  let threads: FakeThreads;
  beforeEach(() => {
    threads = new FakeThreads();
  });

  it("finds every thread tagged with the task, archived or live and whoever its parent is, newest first", async () => {
    threads.add({ id: "thr_first", title: "First try", parentThreadId: "thr_old_mate", updatedAt: 10, archivedAt: 20 });
    threads.add({ id: "thr_second", title: "Second try", parentThreadId: "thr_mate", updatedAt: 30 });
    threads.add({ id: "thr_other", title: "Another task", updatedAt: 40 });
    threads.setMetadata("thr_first", { role: "crew", task: "fix-login" });
    threads.setMetadata("thr_second", { role: "crew", task: "fix-login" });
    threads.setMetadata("thr_other", { role: "crew", task: "dark-mode" });

    expect(await taskThreads(threads, { taskId: "fix-login", threadId: "thr_first" })).toEqual({
      threads: [
        { threadId: "thr_second", title: "Second try", archived: false, at: 30 },
        { threadId: "thr_first", title: "First try", archived: true, at: 20 },
      ],
      gone: false,
    });
    expect(threads.callsTo("find")).toEqual([]);
  });

  it("adds the thread the line names when the plugin did not start it", async () => {
    threads.add({ id: "thr_by_hand", title: "By hand", updatedAt: 5, archivedAt: 7 });
    expect(await taskThreads(threads, { taskId: "fix-login", threadId: "thr_by_hand" })).toEqual({
      threads: [{ threadId: "thr_by_hand", title: "By hand", archived: true, at: 7 }],
      gone: false,
    });
  });

  it("says when the thread the line names is gone, and still lists the others", async () => {
    threads.add({ id: "thr_review", title: "Review", updatedAt: 5 });
    threads.setMetadata("thr_review", { task: "fix-login" });
    const found = await taskThreads(threads, { taskId: "fix-login", threadId: "thr_deleted" });
    expect(found.gone).toBe(true);
    expect(found.threads.map((thread) => thread.threadId)).toEqual(["thr_review"]);
  });

  it("finds nothing for a task no thread worked on, without calling that gone", async () => {
    expect(await taskThreads(threads, { taskId: "fix-login", threadId: null })).toEqual({ threads: [], gone: false });
  });
});
