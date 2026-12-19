import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PiAgentAdapter, resolveStageToolNames } from "../src/agent/piAdapter.js";
import type { StageRunInput } from "../src/agent/port.js";
import { runWithOwner } from "../src/owner/context.js";
import { LOCAL_OWNER } from "../src/owner/ownerScope.js";
import {
  bindPiAgentDirEnv,
  buildStageRoots,
} from "../src/runtime/stageRoots.js";
import { createPiAgentRuntime } from "../src/agents/runtime/piRuntime.js";
import { parseAgentDefinition } from "../src/config/loadAgent.js";
import { withIsolatedHome } from "./helpers/projectContext.js";

const captured = vi.hoisted(() => ({
  tools: [] as string[][],
  sessions: [] as AgentSession[],
}));

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@earendil-works/pi-coding-agent")>();
  return {
    ...actual,
    createAgentSession: async (
      options: Parameters<typeof actual.createAgentSession>[0],
    ) => {
      captured.tools.push([...(options?.tools ?? [])]);
      const result = await actual.createAgentSession(options);
      captured.sessions.push(result.session);
      result.session.prompt = async () => {};
      return result;
    },
  };
});

const ECHO_SERVER = path.resolve("examples/stage-mcp/echo-mcp.mjs");

describe("stage MCP with the real pi-mcp-adapter", () => {
  const cleanup: string[] = [];

  afterEach(async () => {
    captured.tools.length = 0;
    captured.sessions.length = 0;
    for (const dir of cleanup.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("opens a project agent with direct MCP tools on both cold and warm metadata", async () => {
    await withIsolatedHome(async home => {
      const roots = buildStageRoots(home, "chat");
      const authPath = path.join(home, ".stageflow", "agent", "auth.json");
      await mkdir(path.dirname(authPath), { recursive: true });
      await writeFile(authPath, JSON.stringify({ anthropic: { type: "api_key", key: "test" } }));
      const unbind = bindPiAgentDirEnv(roots.agentDir);
      const runtime = createPiAgentRuntime({ owner: LOCAL_OWNER, cwd: home, agentDir: roots.agentDir });
      try {
        await writeFile(path.join(home, ".mcp.json"), JSON.stringify({
          mcpServers: { echo: { command: process.execPath, args: [ECHO_SERVER] } },
        }));
        const agent = parseAgentDefinition({
          id: "helper", name: "Helper", instructions: "Help.", enabled: true,
          model: { id: "anthropic/claude-sonnet-4-5" }, tools: { mcp: { echo: ["echo"] } },
        });
        if (!agent.ok) throw Error(JSON.stringify(agent.issues));
        for (const sessionId of ["cold", "warm"]) {
          await runWithOwner(LOCAL_OWNER, () => runtime.complete({
            sessionId, projectRoot: home, definition: agent.value, messages: [{ role: "user", text: "hello" }],
            signal: new AbortController().signal, onDelta: () => undefined,
            hooks: { gate: async () => ({ allow: true }), toolStarted: vi.fn(), toolFinished: vi.fn(), modelFinished: vi.fn(), delegate: vi.fn() },
          }));
          const echo = captured.sessions.at(-1)!.agent.state.tools.find(tool => tool.name === "echo_echo");
          expect(echo).toBeDefined();
          const reply = await echo!.execute("call", { text: sessionId });
          expect(JSON.stringify(reply.content)).toContain(sessionId);
          await runtime.release!(sessionId);
        }
      } finally {
        await runtime.dispose?.();
        unbind();
      }
    });
  }, 45_000);

  it("exposes the declared direct tools on a cold metadata cache, without mcpScript or the mcp gateway", async () => {
    await withIsolatedHome(async () => {
      const runWs = await mkdtemp(path.join(tmpdir(), "sf-pi-real-mcp-"));
      cleanup.push(runWs);
      const roots = buildStageRoots(runWs, "clarify");
      const unbind = bindPiAgentDirEnv(roots.agentDir);
      try {
        const input: StageRunInput = {
          owner: LOCAL_OWNER,
          roots,
          stage: {
            id: "clarify",
            system_prompt: "x",
            model: "anthropic/claude-sonnet-4-5",
          },
          task: { id: "t", goal: "g" },
          priorEnvelope: null,
          resolvedMcpServers: {
            echo: { command: process.execPath, args: [ECHO_SERVER], cwd: process.cwd() },
          },
        };
        expect(existsSync(path.join(roots.agentDir, "mcp-cache.json"))).toBe(false);

        await new PiAgentAdapter().runStage(input);

        expect(captured.tools).toHaveLength(1);
        expect(captured.tools[0]).toEqual([
          ...resolveStageToolNames("emit_stage_envelope", "write_stage_artifact"),
          "working_state",
          "echo_echo",
        ]);
        const active = captured.sessions[0]!.getActiveToolNames();
        expect(active).toContain("echo_echo");
        expect(active).not.toContain("mcp");
        expect(active).not.toContain("mcpScript");
        expect(existsSync(path.join(roots.agentDir, "mcp-cache.json"))).toBe(true);
      } finally {
        unbind();
      }
    });
  }, 60_000);
});
