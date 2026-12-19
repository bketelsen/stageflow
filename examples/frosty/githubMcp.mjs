import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [mode, argument] = process.argv.slice(2);
const dist = process.env.STAGEFLOW_DIST;
if (mode === "connect") {
  const socket = createConnection(argument);
  process.stdin.pipe(socket).pipe(process.stdout);
  socket.on("close", () => process.stdin.destroy());
} else if (mode === "screen") {
  const { resolveTypesafeKey } = await import(join(dist, "evals/triage/credentials.js"));
  const { screenIssue } = await import("./issues.mjs");
  const { title, body } = JSON.parse(readFileSync(0, "utf8"));
  process.stdout.write(await screenIssue(title, body, resolveTypesafeKey(argument).key));
} else if (mode === "serve") {
  const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
  const { queueRerun } = await import("./githubReruns.mjs");
  const { githubServer } = await import("./githubTools.mjs");
  const { scrubSecrets } = await import(join(dist, "compaction/scrub.js"));
  const read = name => JSON.parse(readFileSync(join(process.env.FROSTY_HOME, name), "utf8"));
  const { user, node, project } = read("operator.json");
  const targets = read("targets.json");
  serveStdio(() => githubServer({
    targets, scrub: scrubSecrets, queue: argument === "--reruns" ? payload => queueRerun(process.env.FROSTY_HOME, payload) : undefined,
    token: () => execFileSync("gh", ["auth", "token", "--hostname", "github.com"], { encoding: "utf8" }).trim(),
    screen: async (title, body) => execFileSync("sudo", [
      "-n", "-H", "-u", user, "--", "env", "STAGEFLOW_DIST=" + dist,
      ...["STAGEFLOW_HOME", "STAGEFLOW_CREDENTIAL_HOME"].filter(k => process.env[k]).map(k => k + "=" + process.env[k]),
      node, fileURLToPath(import.meta.url), "screen", project,
    ], { input: JSON.stringify({ title, body }), encoding: "utf8", timeout: 15_000 }).trim(),
  }));
} else {
  throw Error("Use githubMcp.mjs serve [--reruns] or connect SOCKET.");
}
