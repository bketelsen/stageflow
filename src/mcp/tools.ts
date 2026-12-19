import { getRequestOwner } from "../owner/context.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerCatalogTools } from "./catalogTools.js";
import { registerCheckoutTools } from "./checkoutTools.js";
import { registerControlTools } from "./controlTools.js";
import { registerProjectMcpTools } from "./projectMcpTools.js";
import { registerPipelineAuthorTools } from "./pipelineAuthorTools.js";
import { registerProviderTools } from "./providerTools.js";
import { registerEvalTools } from "./evalTools.js";
import { registerTriggerTools } from "./triggerTools.js";
import type { McpToolDeps } from "./deps.js";
import { textResult } from "./toolResults.js";
import { DEFAULT_TIMEOUT_MS, waitRun } from "../runread/waitRun.js";

import { registerAgentTools } from "./agentTools.js";
import { registerArtifactTools } from "./artifactTools.js";
import { registerTableTools } from "./tableTools.js";
import { registerFunctionTools } from "./functionTools.js";
import { registerCatalogWriteTools } from "./catalogWriteTools.js";
import { registerConnectionTools } from "./connectionTools.js";
import { registerGetStartedTool } from "./getStartedTool.js";
import { registerMemoryHostTools } from "./memoryHostTools.js";
import { withToolDefaults } from "./defineTool.js";
import { withRunOwnerGuard } from "./runOwnerGuard.js";
import { runStartRun } from "./startRunMcpKinds.js";
import { startRunFlatSchema } from "../toolkit/runToolModes.js";
import { catalogReadErrorMessage, CatalogSourceError } from "../config/catalogSource.js";
import { PipelineValidationError } from "../runtime/pipelineValidationError.js";
import { PipelinePreflightError } from "../runtime/pipelineRunner.js";

export type { McpToolDeps };

export type RegisterMcpToolsOptions = {
  selectedTools?: readonly string[];
};

function serverWithToolSelection(rawServer: McpServer, selectedTools: readonly string[]): McpServer {
  const allowed = new Set(selectedTools);
  return new Proxy(rawServer, {
    get(target, prop, receiver) {
      if (prop === "registerTool") {
        return (name: string, config: unknown, handler: unknown) => {
          if (!allowed.has(name)) return undefined;
          return (target.registerTool as (n: string, c: unknown, h: unknown) => unknown)(name, config, handler);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as McpServer;
}

export function registerMcpTools(
  rawServer: McpServer,
  deps: McpToolDeps,
  options?: RegisterMcpToolsOptions,
): void {
  const base =
    options?.selectedTools !== undefined ? serverWithToolSelection(rawServer, options.selectedTools) : rawServer;
  const { store } = deps;
  const server = withRunOwnerGuard(withToolDefaults(base), store);

  registerGetStartedTool(server, deps);
  registerCatalogTools(server, deps);
  registerControlTools(server, deps);
  registerCheckoutTools(server, deps);
  registerProviderTools(server, deps);
  registerProjectMcpTools(server, deps);
  registerTriggerTools(server, deps);
  registerEvalTools(server, deps);
  registerPipelineAuthorTools(server, deps);
  registerCatalogWriteTools(server, deps);
  registerConnectionTools(server, deps);
  registerMemoryHostTools(server, deps);
  registerAgentTools(server, deps);
  registerTableTools(server, deps);
  registerFunctionTools(server, deps);
  registerArtifactTools(server, deps);

  server.registerTool(
    "start_run",
    {
      description:
        "Start pipeline or stage (relative path or inline, no uses) with task_path or task {id, goal, input?}. Pipeline needs id and stages. Task repository and checkout exclude each other. Use relative checkout. Run skills require SKILL.md. Or rerun from_run. Returns runId and optional queuePosition.",
      inputSchema: startRunFlatSchema,
    },
    async (args, ctx) => {
      try {
        return await runStartRun(deps, args, ctx.mcpReq.signal);
      } catch (err) {
        if (err instanceof PipelineValidationError) {
          return textResult({ error: "Pipeline validation failed", validation: err.result }, true);
        }
        if (err instanceof PipelinePreflightError) {
          return textResult(err.toNetworkBody(), true);
        }
        if (err instanceof CatalogSourceError) {
          return textResult(
            { error: catalogReadErrorMessage(err, String(err.path)), status: 400 },
            true,
          );
        }
        throw err;
      }
    },
  );

  server.registerTool(
    "wait_run",
    {
      description:
        "Wait for HITL, completion or timeout. Abort stops waiting. Set _meta.progressToken for progress.",
      inputSchema: z.object({
        runId: z.string(),
        timeout_ms: z
          .number()
          .optional()
          .describe(`Wait budget in ms (default ${DEFAULT_TIMEOUT_MS}, max 240000)`),
        until: z
          .enum(["any", "waiting", "terminal"])
          .optional()
          .describe('Wake predicate: "any" (default), "waiting", or "terminal"'),
      }),
    },
    async ({ runId, timeout_ms, until }, ctx) => {
      const progressToken = ctx.mcpReq._meta?.progressToken;
      const shuttingDown = (): boolean => deps.waitSignal?.aborted === true;
      const result = await waitRun({
        store,
        owner: getRequestOwner(),
        runId,
        timeoutMs: timeout_ms,
        until,
        signal:
          deps.waitSignal === undefined
            ? ctx.mcpReq.signal
            : AbortSignal.any([ctx.mcpReq.signal, deps.waitSignal]),
        onProgress:
          progressToken !== undefined
            ? async (info) => {
                try {
                  await ctx.mcpReq.notify({
                    method: "notifications/progress",
                    params: {
                      progressToken,
                      progress: info.progress,
                      message: info.message,
                    },
                  });
                } catch {
                }
              }
            : undefined,
      });
      if (!result.ok) {
        if (result.code === "aborted" && shuttingDown()) {
          return textResult(
            { error: "Host is shutting down", status: 503, code: "host_shutting_down" },
            true,
          );
        }
        return textResult(
          {
            error: result.error,
            ...(result.status !== undefined ? { status: result.status } : {}),
            ...(result.code !== undefined ? { code: result.code } : {}),
          },
          true,
        );
      }
      return textResult({
        reason: result.reason,
        elapsed_ms: result.elapsed_ms,
        until: result.until,
        run: result.run,
      });
    },
  );
}
