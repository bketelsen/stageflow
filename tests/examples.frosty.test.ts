import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { scriptedFakeAgent } from "../src/agent/fakeAgent.js";
import { createHost, type StageflowHost } from "../src/host/index.js";
import { LOCAL_OWNER } from "../src/owner/ownerScope.js";
import { resetGlobalStageflowHomeForTests } from "../src/project/globalHome.js";
import { mcpCall } from "./helpers/mcpCall.js";

it("shares Frosty's evolved schema while keeping the two installations independent", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sf-share-frosty-"));
  const source = path.join(dir, "source");
  const target = path.join(dir, "target");
  const sample = path.join(dir, "sample");
  const bundle = path.join(dir, "bundle");
  let host: StageflowHost | undefined;
  const share = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, ["examples/frosty/share.mjs", ...args], {
      env: { ...process.env, STAGEFLOW_URL: host!.url },
    });
    return stdout;
  };
  const table = async (project_root: string, tool: string, args: Record<string, unknown> = {}) => {
    const result = await mcpCall(host!.url, tool, { project_root, table: "findings", ...args });
    expect(result.isError, JSON.stringify(result.raw)).toBe(false);
    return result.payload;
  };
  try {
    vi.stubEnv("STAGEFLOW_HOME", path.join(dir, "home"));
    vi.stubEnv("STAGEFLOW_MCP_STATELESS", "1");
    resetGlobalStageflowHomeForTests();
    await Promise.all([mkdir(source), mkdir(target)]);
    host = await createHost({ cwd: source, rootDir: source, listen: { port: 0 }, agent: scriptedFakeAgent([]) });
    await host.store.ensureProject(LOCAL_OWNER, target);
    await share("sample", sample);
    await share("install", sample, source, "local/source");
    const enable = await mcpCall(host.url, "set_agent_enabled", { id: "frosty", enabled: true });
    expect(enable.isError).toBe(false);
    await table(source, "write_table", {
      columns: { reason: "string" },
      rows: [{ key: "alpha", set: { status: "deferred", reason: "private decision" } }],
    });
    const original = await table(source, "read_table");
    await share("export", bundle, source);
    expect((await readdir(bundle)).sort()).toEqual(["SHA256SUMS", "findings.json", "frosty.agent.yaml"]);
    const preview = JSON.parse(await share("inspect", bundle));
    expect(preview.columns).toEqual(original.columns);
    expect(preview.definition).toEqual({
      id: "frosty", name: "Frosty", instructions: expect.stringContaining("rediscovery"),
      tools: { stageflow: { groups: ["tables", "artifacts.write"] } },
    });

    await share("install", bundle, target, "local/target");
    const detail = await (await fetch(host.url + "/api/agents/frosty?project_root=" + encodeURIComponent(target))).json();
    expect(detail.agent.enabled).toBe(false);
    expect(detail.definition.model.id).toBe("local/target");
    expect(await table(target, "read_table")).toMatchObject({ columns: original.columns, rows: [] });
    await table(target, "write_table", { rows: [{ key: "alpha", set: { status: "open" } }] });
    await expect(share("install", bundle, target)).rejects.toThrow("already has a findings table");
    expect((await table(source, "read_table")).rows).toEqual(original.rows);
    await appendFile(path.join(bundle, "findings.json"), " ");
    await expect(share("inspect", bundle)).rejects.toThrow("SHA256SUMS");
  } finally {
    await host?.close();
    vi.unstubAllEnvs();
    resetGlobalStageflowHomeForTests();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
