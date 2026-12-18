import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { scriptedFakeAgent } from "../src/agent/fakeAgent.js";
import { createHost, type StageflowHost } from "../src/host/index.js";
import { LOCAL_OWNER } from "../src/owner/ownerScope.js";
import { resetGlobalStageflowHomeForTests } from "../src/project/globalHome.js";
import { mcpCall } from "./helpers/mcpCall.js";

it("shares Frosty's evolved schema and refreshes the overview from the destination alone", async () => {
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
  const agent = async (project: string) => {
    const response = await fetch(host!.url + "/api/agents/frosty?project_root=" + encodeURIComponent(project));
    expect(response.ok).toBe(true);
    return response.json();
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
    expect(await agent(source)).toMatchObject({
      agent: { enabled: true, webChatUrl: null }, definition: { web_chat: { enabled: false } },
    });
    await table(source, "write_table", {
      columns: { reason: "string" },
      rows: [{ key: "private-row-alpha", set: { status: "deferred", reason: "private decision" } }],
    });
    const original = await table(source, "read_table");
    const schema = await table(source, "read_table", { limit: 0 });
    expect(schema.rows).toEqual([]);
    expect(schema.columns).toEqual(original.columns);
    expect(schema).not.toHaveProperty("next_key");
    await share("export", bundle, source);
    const files = (await readdir(bundle)).sort();
    expect(files).toEqual(["SHA256SUMS", "findings.json", "frosty.agent.yaml"]);
    for (const file of files) {
      const raw = await readFile(path.join(bundle, file), "utf8");
      expect(raw).not.toMatch(/private decision|private-row-alpha|local\/source/);
    }
    const preview = JSON.parse(await share("inspect", bundle));
    expect(preview).not.toHaveProperty("ignoredAgentFields");
    expect(preview.columns).toEqual(original.columns);
    expect(preview.definition).toEqual({
      id: "frosty", name: "Frosty", instructions: expect.stringContaining("rediscovery"),
      web_chat: { enabled: false },
      tools: { stageflow: { groups: ["tables", "artifacts.write"] } },
    });

    const yaml = path.join(bundle, "frosty.agent.yaml");
    const supplied = parse(await readFile(yaml, "utf8"));
    supplied.web_chat = { enabled: true };
    supplied.tools.builtin = ["shell"];
    supplied.enabled = true;
    const changed = stringify(supplied);
    await writeFile(yaml, changed);
    const sums = path.join(bundle, "SHA256SUMS");
    const digest = createHash("sha256").update(changed).digest("hex");
    await writeFile(sums, (await readFile(sums, "utf8")).replace(/^[a-f0-9]{64}/, digest));
    const edited = JSON.parse(await share("inspect", bundle));
    expect(edited.ignoredAgentFields.sort()).toEqual(["enabled", "tools", "web_chat"]);
    expect(edited.definition).toEqual(preview.definition);

    await share("install", bundle, target, "local/target");
    const detail = await agent(target);
    expect(detail.agent).toMatchObject({ enabled: false, webChatUrl: null });
    expect(detail.definition.web_chat.enabled).toBe(false);
    expect(detail.definition.tools.builtin).toEqual([]);
    expect(detail.definition.model.id).toBe("local/target");
    expect(await table(target, "read_table")).toMatchObject({ columns: original.columns, rows: [] });
    const key = "agent:frosty/overview";
    const refresh = async () => {
      const result = await mcpCall(host!.url, "refresh_artifact", { key, project_root: target });
      expect(result.isError, JSON.stringify(result.raw)).toBe(false);
      return result.payload;
    };
    const fn = path.join(target, "functions", "frosty_overview.function.yaml");
    const originalFn = await readFile("examples/frosty/frosty_overview.function.yaml", "utf8");
    await mkdir(path.dirname(fn), { recursive: true });
    await writeFile(fn, stringify({ ...parse(originalFn), timeout_ms: 100 }));
    await expect(share("overview", target)).rejects.toThrow("Review the existing frosty_overview");
    await writeFile(fn, originalFn);
    expect(await share("overview", target)).toContain("overview");
    expect((await refresh()).snapshots[0].value).toMatchObject({ total: 0, heading: "No findings yet" });
    await table(target, "write_table", { rows: [{ key: "private-row-alpha", set: { status: "open" } }] });
    const report = await refresh();
    expect(report.snapshots[0].value).toMatchObject({
      open: 1, deferred: 0, total: 1, rows: [{ key: "private-row-alpha", status: "open" }],
    });
    const openFindings = async () => {
      const response = await fetch(host!.url + "/api/artifacts/agent:frosty/overview/query?project_root=" + encodeURIComponent(target), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ binding_id: "findings", args: { status: "open" } }),
      });
      return response.json();
    };
    expect(await openFindings()).toMatchObject({ snapshot: { value: { open: 1 } } });
    await table(target, "write_table", {
      rows: [{ key: "private-row-alpha", set: { status: "deferred", reason: "wait for release" } }],
    });
    const updated = await refresh();
    expect(updated.snapshots[0].value).toMatchObject({
      open: 0, deferred: 1, rows: [{ status: "deferred", reason: "wait for release" }],
    });
    expect(await openFindings()).toMatchObject({ snapshot: { value: { deferred: 1, rows: [] } } });

    await table(target, "write_table", {
      rows: Array.from({ length: 200 }, (_, i) => ({ key: `repo-${i}`, set: { status: "open" } })),
    });
    const partial = await refresh();
    expect(partial.snapshots[0].value).toMatchObject({
      total: 200, open: 199, deferred: 1, asOf: expect.stringContaining("First 200 findings only"),
    });

    await table(target, "write_table", {
      rows: Array.from({ length: 200 }, (_, i) => ({ key: `repo-${i}`, set: { evidence: "雪".repeat(500) } })),
    });
    const large = await refresh();
    expect(large.errors).toEqual([]);
    const page = large.snapshots[0].value;
    expect(page.total).toBeGreaterThan(1);
    expect(page.total).toBeLessThan(200);
    expect(page.rows[1].evidence).toBe("雪".repeat(120) + "…");
    expect(page.asOf).toContain(`First ${page.total} findings only`);

    const current = await agent(target);
    const definition = parse(current.yaml);
    definition.tools.stageflow = { groups: ["artifacts.write"] };
    const saved = await fetch(host.url + "/api/agents/frosty/save?project_root=" + encodeURIComponent(target), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ definition, baseRevision: current.agent.revision }),
    });
    expect(saved.ok, await saved.text()).toBe(true);
    await table(target, "write_table", { rows: [{ key: "private-row-alpha", set: { status: "open" } }] });
    const denied = await refresh();
    expect(denied.errors).toEqual([{ binding_id: "findings", code: "artifact.binding_not_granted" }]);
    expect(denied.snapshots[0].value).toEqual(page);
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
