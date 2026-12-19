import { expect, it } from "vitest";
import { findContinuation } from "./continuationPath";

it("continues the latest open console conversation with its pinned revision and project", async () => {
  const latest = { agentId: "frosty", id: "active", source: "console", status: "waiting", revision: 5 } as const;
  const other = [
    { ...latest, source: "schedule" }, { ...latest, source: "mcp" },
    { ...latest, status: "closed" as const },
  ];
  expect(await findContinuation(async () => ({ sessions: other, nextCursor: null }))).toBeNull();
  const resume = await findContinuation(async cursor => cursor === "page2"
    ? { sessions: [latest, { ...latest, id: "old" }], nextCursor: null }
    : { sessions: other, nextCursor: "page2" }, "/project");
  expect(resume).toEqual({ path: "/agents/frosty/sessions/active?project_root=%2Fproject", revision: 5 });
});
