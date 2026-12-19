import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const execute = promisify(execFile);
async function git(cwd, ...args) {
  return (await execute("git", args, { cwd })).stdout.trim();
}

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function pipeline(model, check) {
  return {
    id: "frosty-dry-run",
    stages: [{
      id: "implement", entry: true, model,
      system_prompt: `Work in the disposable checkout on the approved specification in task input.
Choose your own approach. Inspect the repository, implement the change and add relevant tests.
Diagnose failures from the evidence and the current files. You can change tactics, fix in-scope
prerequisites, run smaller checks and try again. Keep useful work from previous attempts.
If stuck, ask the operator for guidance. If you need broader scope, stop and explain what
the next specification should change. Fix tests and fixtures when in scope. Explain why any
changed expectations reflect the spec. Preserve meaningful coverage and run the approved check unchanged.
Leave changes in this checkout. Never push, publish, or edit the source repository.
Summarize the result and any unresolved concerns. The Host runs the approved check on success.`,
      gate_kinds: ["free_text"],
      io: { input: { schema: { type: "object" } }, output: { schema: { type: "object" } } },
      verify: [
        { id: "changes", type: "checkout_changes" },
        { id: "acceptance", type: "command", run: check },
      ],
      on_verify_fail: {
        mode: "repair", max_attempts: 4, retry_safety: "idempotent", include_failed_checks: true,
      },
    }],
  };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { model: { type: "string" }, check: { type: "string" }, approve: { type: "string" } },
  });
  const [project, source, key] = positionals;
  if (positionals.length !== 3 || !key || !values.model?.trim() || !values.check?.trim()) {
    throw new Error("Use delivery.mjs PROJECT SOURCE KEY --model MODEL --check COMMAND [--approve SHA256]");
  }
  const project_root = await realpath(project);
  const repository = await realpath(await git(source, "rev-parse", "--show-toplevel"));
  const head = () => git(repository, "rev-parse", "--verify", "HEAD^{commit}");
  const client = new Client({ name: "frosty-delivery", version: "1" });
  const token = process.env.STAGEFLOW_CONTROL_TOKEN;
  const base = process.env.STAGEFLOW_URL || "http://127.0.0.1:3847";
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: { project_root, ...args } });
    if (result.isError) {
      const message = result.content[0].text;
      const error = new Error(message);
      try {
        error.rejected = typeof JSON.parse(message).error === "string";
      } catch {
        // An unstructured error can arrive after the Host accepted a run.
      }
      throw error;
    }
    return JSON.parse(result.content[0].text);
  }
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp?toolsets=tables", base), {
      requestInit: { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    }));
    let spec, after;
    do {
      const page = await call("read_table", { table: "delivery_specs", after });
      spec = page.rows.find((row) => row.key === key)?.values.spec;
      after = page.next_key;
    } while (spec === undefined && after);
    if (typeof spec !== "string" || !spec.trim()) throw new Error("No draft spec for " + key);
    const definition = pipeline(values.model, values.check);
    const plan = {
      mode: "dry-run", project_root, repository, base: await head(), key, spec,
      model: values.model, check: values.check, pipeline_sha256: digest(definition),
    };
    const approval = digest(plan);
    if (values.approve === undefined) {
      console.log(JSON.stringify({ plan, pipeline: definition, approval }, null, 2));
      return;
    }
    if (values.approve !== approval) throw new Error("Approval does not match. Preview the current plan again.");

    // Reserving this path also covers concurrent launches and a lost start_run reply.
    const checkout = path.join(project_root, `.frosty-dry-run-${approval}`);
    const receipt = path.join(checkout, ".git", "frosty-run.json");
    try {
      await mkdir(checkout);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const saved = await readFile(receipt, "utf8").catch(() => undefined);
      if (!saved) throw new Error(`Start pending or uncertain for ${checkout}. Check Pipeline runs before retrying.`);
      console.log(saved);
      return;
    }
    let submitted = false;
    try {
      await git(checkout, "init", "--quiet");
      await git(checkout, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", repository, plan.base);
      await git(checkout, "checkout", "--quiet", "--detach", plan.base);
      if (await head() !== plan.base) throw new Error("Source HEAD moved. Preview the new base before running.");
      submitted = true;
      const result = await call("start_run", {
        pipeline: definition, checkout: path.relative(project_root, checkout),
        git_sha: plan.base,
        task: { id: "frosty-dry-run", goal: spec, input: { ...plan, approval } },
      });
      const output = JSON.stringify({ ...result, checkout, approval }, null, 2);
      await writeFile(receipt, output);
      console.log(output);
    } catch (error) {
      if (!submitted || error.rejected) await rm(checkout, { recursive: true, force: true });
      else console.error(`Keeping ${checkout}. Check Pipeline runs before retrying.`);
      throw error;
    }
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
