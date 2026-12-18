import { createFauxCore, fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { parse } from "yaml";
import * as sessions from "../src/agent/piSessionFactory.js";
import { scriptedFakeAgent } from "../src/agent/fakeAgent.js";
import { createHost, type StageflowHost } from "../src/host/index.js";
import type { ModelAccess } from "../src/models/modelAccess.js";
import { resetGlobalStageflowHomeForTests } from "../src/project/globalHome.js";
import { mcpCall } from "./helpers/mcpCall.js";

const table = "findings";
const alpha = "demo/alpha#flaky-test";
const beta = "demo/beta#flaky-test";
const call = (name: string, args: Record<string, unknown>) => fauxAssistantMessage(fauxToolCall(name, args));
const ingest = (a: number, b: number) => call("stageflow_write_table", {
  table, columns: { status: "string", evidence: "string" },
  rows: [alpha, beta].map((key, i) => ({ key, set: { evidence: `log ${i ? b : a}` }, on_insert: { status: "open" } })),
});

function snapshot(context: TranscriptContext) {
  const last = context.messages.at(-1);
  if (last?.role !== "toolResult" || last.isError || last.content[0]?.type !== "text") throw new Error(JSON.stringify(last));
  const { rows, read_at } = JSON.parse(last.content[0].text);
  return call("publish_artifact", {
    id: "backlog", kind: "static.markdown", title: "Backlog",
    content: `# Backlog · ${read_at}\n\n` + rows.map(({ key, values }: { key: string; values: Record<string, unknown> }) =>
      `- ${key}: ${Object.values(values).join(", ")}`).join("\n"),
  });
}

it("keeps Frosty's decisions in a fresh Pi chat after a Host restart", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sf-frosty-"));
  const project = path.join(dir, "project");
  const home = path.join(dir, "home");
  const agent = path.join(home, "agent");
  const skill = path.join(agent, "skills", "ambient-skill");
  const opened = vi.spyOn(sessions, "createPiAgentSession");
  const faux = createFauxCore({ models: [{ id: "tiny", contextWindow: 100_000, maxTokens: 2000 }] });
  const modelAccess: ModelAccess = {
    async openModelRuntime() {
      const runtime = await ModelRuntime.create({ refreshOnCreate: false });
      runtime.registerProvider("faux-agent", {
        api: faux.api, streamSimple: faux.streamSimple, baseUrl: "http://localhost:0", apiKey: "test",
        models: [{ id: "tiny", name: "tiny", contextWindow: 100_000, maxTokens: 2000, reasoning: false, input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
      });
      return runtime;
    },
  };
  let host: StageflowHost | undefined;
  const start = () => createHost({ cwd: project, rootDir: project, listen: { port: 0 }, agent: scriptedFakeAgent([]), modelAccess });
  async function invoke(name: string, args: Record<string, unknown>) {
    const result = await mcpCall(host!.url, name, args);
    expect(result.isError, JSON.stringify(result.raw)).toBe(false);
    return result.payload;
  }
  const id = "frosty";
  async function chat(message: string, sessionId?: string) {
    const detail = await invoke("agent_chat", { id, message, sessionId });
    expect(detail.approvals).toEqual([]);
    expect(detail.messages.at(-1)?.text, JSON.stringify(detail.turns)).toBe("Published");
    return detail.session.id;
  }
  const report = () => invoke("get_artifact", { key: "agent:frosty/backlog", view: "content", project_root: project });
  const publish = [call("stageflow_read_table", { table }), snapshot, fauxAssistantMessage("Published")];
  try {
    vi.stubEnv("STAGEFLOW_HOME", home);
    vi.stubEnv("STAGEFLOW_CREDENTIAL_HOME", home);
    vi.stubEnv("PI_CODING_AGENT_DIR", agent);
    vi.stubEnv("STAGEFLOW_MCP_STATELESS", "1");
    vi.stubEnv("STAGEFLOW_ENSURE_PROJECT_ROOTS", project);
    resetGlobalStageflowHomeForTests();
    await mkdir(project);
    await mkdir(home, { mode: 0o700 });
    await mkdir(skill, { recursive: true });
    await writeFile(path.join(skill, "SKILL.md"), "---\nname: ambient-skill\ndescription: Test skill\n---\nAmbient");
    await writeFile(path.join(agent, "auth.json"), JSON.stringify({ "faux-agent": { type: "api_key", key: "test" } }));
    await writeFile(path.join(project, ".mcp.json"), JSON.stringify({
      mcpServers: { echo: { command: "node", args: [path.resolve("examples/stage-mcp/echo-mcp.mjs")] } },
    }));
    host = await start();
    const definition = parse(await readFile("tests/fixtures/agents/frosty.agent.yaml", "utf8"));
    await invoke("save_agent", { mode: "create", definition: { ...definition, model: { id: "faux-agent/tiny" } } });
    await invoke("set_agent_enabled", { id, enabled: true });
    faux.setResponses([ingest(17, 23), ...publish]);
    const first = await chat("Track both flaky tests.");
    expect((await report()).text.match(/open/g)).toHaveLength(2);
    faux.setResponses([call("stageflow_write_table", {
      table, columns: { reason: "string", revisit: "string" },
      rows: [{ key: alpha, set: { status: "deferred", reason: "new runner", revisit: "next release" } }],
    }), ...publish]);
    await chat("Defer Alpha until next release for the new runner.", first);
    const previous = await report();
    expect(previous.text).toContain("new runner");
    await host.close();
    host = await start();
    expect((await invoke("read_table", { table: "" })).tables).toEqual([table]);
    const invalid = await mcpCall(host.url, "read_table", { table, where: { typo: true } });
    expect(invalid.isError).toBe(true);
    expect(invalid.payload.message).toContain("typo");
    expect((await report()).text).toBe(previous.text);
    faux.setResponses([ingest(42, 51), ...publish]);
    expect(await chat("Update the evidence and show what is on hold.")).not.toBe(first);
    const rows = [
      { key: alpha, values: { status: "deferred", evidence: "log 42", reason: "new runner", revisit: "next release" } },
      { key: beta, values: { status: "open", evidence: "log 51" } },
    ];
    expect((await invoke("read_table", { table })).rows).toEqual(rows);
    expect((await invoke("read_table", { table, where: { status: "deferred" } })).rows).toEqual([rows[0]]);
    const latest = await report();
    expect(latest.text).toMatch(/^# Backlog · \d{4}-\d{2}-\d{2}T/);
    expect(latest.text).toContain("deferred, log 42, new runner, next release");
    expect(latest.text).toContain("open, log 51");
    expect(opened.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const [options] of opened.mock.calls) {
      expect(options.tools).toEqual(expect.arrayContaining(["stageflow_read_table", "stageflow_write_table", "publish_artifact", "working_state"]));
      expect(options.tools).not.toContain("echo_echo");
      expect(options.tools).not.toContain("mcp");
      expect(options.resourceLoader.getSkills().skills).toEqual([]);
    }
  } finally {
    await host?.close();
    opened.mockRestore();
    vi.unstubAllEnvs();
    resetGlobalStageflowHomeForTests();
    await rm(dir, { recursive: true, force: true });
  }
});
