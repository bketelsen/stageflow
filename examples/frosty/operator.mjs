import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { digest, withHost as connect } from "./delivery.mjs";
import { batchId, historyColumns, processRequest, requestColumns, task } from "./dispatch.mjs";

const dir = resolve(process.env.FROSTY_HOME || ".frosty");
const read = file => JSON.parse(readFileSync(file, "utf8"));
const config = { ...read(join(dir, "operator.json")), targets: read(join(dir, "targets.json")) };
const { vm, project, base } = config;
const state = join(dir, "plans");
const file = id => join(state, id + ".json");
const job = key => file("request-" + digest([project, key]));

function save(path, data) {
  const temporary = path + "." + randomUUID();
  writeFileSync(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(temporary, path);
}

function exec(command, args, input = "ignore", timeout, env = process.env, output = "pipe") {
  const result = spawnSync(command, args, { env, encoding: "utf8", stdio: [input, output, "inherit"], maxBuffer: 8 * 1024 * 1024, timeout });
  if (result.status !== 0) {
    const error = Error(command + " failed. Check the operator log and Stageflow runs.");
    if (args.includes("--receipt") && result.stdout) {
      try {
        const { failure, rounds, verdict } = JSON.parse(result.stdout);
        if (failure) error.receipt = failure;
        else if (rounds?.length) error.receipt = { run_id: rounds.at(-1).publication_review ?? rounds.at(-1).review,
          error: verdict === "needs_scope" ? "Review needs a scope decision." : "Review requested changes after the last correction." };
      } catch { /* The helper stopped without a receipt. */ }
    }
    throw error;
  }
  return result.stdout?.trim();
}

function guest(args, input, timeout, output) {
  if (config.transport === "sudo") {
    return exec("sudo", ["-n", "-H", "-u", config.user, "--", ...args], input, timeout, process.env, output);
  }
  return exec("incus", ["exec", vm, "-T", "--", "runuser", "-u", config.user, "--", ...args], input, timeout, process.env, output);
}
const token = guest(["cat", config.tokenFile], "ignore", 30_000);
const withHost = action => connect(action, { base, token });
const env = ["env", "STAGEFLOW_URL=" + config.localUrl];
const source = t => join(config.sources, t.repo.split("/")[1]);

// Transfer Git objects to the stage account without the publisher's credentials.
function sync(target) {
  const { repo, branch } = target;
  const bare = join(dir, "sources", repo + ".git");
  const ref = "refs/heads/" + branch;
  const git = (...args) => exec("git", ["-C", bare, ...args], "ignore", 180_000);
  const local = (...args) => guest(["git", "-C", source(target), ...args], "ignore", 60_000);
  if (local("status", "--porcelain") || local("branch", "--show-current") !== branch) throw Error("Inspect " + source(target));
  git("fetch", "-q", "--no-tags", "git@github.com:" + repo + ".git", ref + ":" + ref);
  const head = local("rev-parse", "HEAD");
  const tip = git("rev-parse", ref);
  if (head === tip) return;
  git("merge-base", "--is-ancestor", head, tip);
  const temp = mkdtempSync(join(tmpdir(), "frosty-sync-"));
  try {
    const path = join(temp, "source.bundle");
    git("bundle", "create", path, ref, "^" + head);
    const fd = openSync(path, "r");
    try {
      guest(["bash", "-ec", `bundle=$(mktemp); trap 'rm -f "$bundle"' EXIT
        cat >"$bundle"
        git -C "$1" fetch -q --no-tags "$bundle" "$2"
        git -C "$1" merge -q --ff-only FETCH_HEAD`, "sync", source(target), ref], fd, 180_000);
    } finally { closeSync(fd); }
  } finally { rmSync(temp, { recursive: true, force: true }); }
  if (local("rev-parse", "HEAD") !== tip) throw Error("Branch changed during sync.");
}

function invokeDelivery(args, input) {
  return JSON.parse(guest([...env, "bash", "-ec", `
    export STAGEFLOW_CONTROL_TOKEN="$(cat "$1")"
    shift
    exec "$@"
  `, "delivery", config.tokenFile, config.node, config.helper, project, ...args], input));
}

function recoverScreenshots(approval, expected) {
  const fd = openSync(file(approval), "r");
  try {
    return invokeDelivery(["--retry-screenshots", "--approve", approval, "--receipt", ...(expected ? ["--expected-commit", expected] : [])], fd);
  } finally { closeSync(fd); }
}

function delivery(t, dry, approval) {
  const { target, model, reviewer, key, spec } = t;
  const out = invokeDelivery([source(target), key, "--model", model, "--review-model", reviewer, "--check", target.check,
    ...(dry ? [] : ["--publish-to", target.repo, "--base-branch", target.branch]), ...(approval ? ["--approve", approval, "--receipt"] : [])]);
  if (!approval && out.plan.spec !== spec) throw Error("Draft changed during preview.");
  return out;
}

function publish(id) {
  const handoff = mkdtempSync(join(tmpdir(), "frosty-handoff-"));
  try {
    for (const name of ["delivery.json", "candidate.bundle"]) {
      const fd = openSync(join(handoff, name), "wx", 0o600);
      try {
        guest(["cat", join(project, ".frosty-dry-run-" + id, "handoff", name)], "ignore", 180_000, fd);
      } finally { closeSync(fd); }
    }
    return JSON.parse(exec(process.execPath, [join(import.meta.dirname, "publish.mjs"), handoff, "--approve", id, "--receipt"], "ignore", undefined, {
      ...process.env, STAGEFLOW_CONTROL_TOKEN: token, STAGEFLOW_URL: base,
    }));
  } finally { rmSync(handoff, { recursive: true, force: true }); }
}

const write = (table, key, set) => withHost(call => call("write_table", { project_root: project, table, rows: [{ key, set }] }));

async function page(table) {
  return withHost(async call => {
    const rows = new Map();
    let after;
    do {
      const p = await call("read_table", { project_root: project, table, after });
      for (const r of p.rows) rows.set(r.key, r.values);
      after = p.next_key;
    } while (after);
    return rows;
  });
}

async function api(path = "", body) {
  const url = new URL("/api/agents/frosty" + path, base);
  url.searchParams.set("project_root", project);
  const response = await fetch(url, {
    redirect: "error", signal: AbortSignal.timeout(30_000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  }).catch(error => { throw Object.assign(error, { retry: true }); });
  if (!response.ok) throw Object.assign(Error("Host returned " + response.status), { retry: response.status >= 500 || response.status === 429 });
  return response.json().catch(error => { throw Object.assign(error, { retry: true }); });
}

async function preview(keys, dry) {
  if (!keys.length || new Set(keys).size !== keys.length) throw Error("Supply distinct draft keys.");
  const rows = await page("delivery_specs");
  const tasks = keys.map(key => task(config, rows, key));
  for (const target of new Set(tasks.map(t => t.target))) sync(target);
  const plans = tasks.map(t => delivery(t, dry));
  save(file(batchId(plans)), plans);
  return plans;
}

async function run(plans, stopped = () => false, retryScreenshots = false) {
  await withHost(call => call("write_table", { project_root: project, table: "delivery_history", columns: historyColumns }));
  const complete = ["dry run approved", "ready for human review", "draft"];
  let ok = true;
  for (const { plan, approval } of plans) {
    if (await stopped()) return "withdrawn";
    const receipt = file(approval) + ".result";
    const prior = existsSync(receipt) && read(receipt);
    const mirror = async set => {
      // A long child process can outlast the HTTP connection. Only replay the same keyed receipt.
      const update = () => write("delivery_history", approval, set);
      await update().catch(update).catch(() => {
        if (complete.includes(set.status)) ok = false;
        console.error("History unavailable. See " + receipt);
      });
    };
    if (prior && complete.includes(prior.status)) {
      await mirror(prior);
      continue;
    }
    if (!(await api()).agent.enabled) throw Error("Frosty is disabled.");
    const repo = plan.target?.repo ?? config.targets.find(t => source(t) === plan.repository)?.repo ?? "";
    let run_id = prior?.run_id || "";
    const record = async (status, extra = {}) => {
      const set = { draft: plan.key, repo, coder: plan.model, reviewer: plan.review_model, status, error: "",
        url: prior?.url || "", run_id, updated_at: new Date().toISOString(), ...extra };
      save(receipt, set);
      await mirror(set);
    };
    const dry = plan.mode === "dry-run";
    let stage = "preflight";
    let reviewed_commit = prior?.reviewed_commit || "";
    try {
      if (!reviewed_commit || retryScreenshots) {
        let t;
        if (!retryScreenshots) {
          const rows = await page("delivery_specs");
          try { t = task(config, rows, plan.key); } catch { /* Draft or configuration changed. */ }
        }
        if (!retryScreenshots && (!t || delivery(t, dry).approval !== approval)) {
          await record("needs fresh approval", { error: "Check draft, models and base, then resubmit this task." });
          ok = false;
          continue;
        }
        run_id = "";
        await record("starting", { reviewed_commit });
        if (await stopped()) {
          await record("withdrawn");
          return "withdrawn";
        }
        stage = "implementation or review";
        const result = retryScreenshots ? recoverScreenshots(approval, reviewed_commit) : delivery(t, dry, approval);
        if (!result.reviewed_commit || result.approval !== approval) throw Error("Review did not approve.");
        reviewed_commit = result.reviewed_commit;
        run_id = result.rounds.at(-1).publication_review ?? result.rounds.at(-1).review;
      }
      if (dry) {
        await record("dry run approved", { reviewed_commit });
        console.log(plan.key, reviewed_commit);
      } else {
        stage = "publication or CI";
        await record("publishing", { reviewed_commit });
        if (prior?.reviewed_commit && await stopped()) {
          await record("withdrawn", { reviewed_commit });
          return "withdrawn";
        }
        const pr = publish(approval);
        await record(pr.draft ? "draft" : "ready for human review", { reviewed_commit, url: pr.url });
        console.log(plan.key, pr.url);
      }
    } catch (error) {
      await record("inspect " + stage, { reviewed_commit, error: "Check " + stage + " in Runs and the worker log.", ...error.receipt });
      console.error(plan.key, error.message);
      ok = false;
    }
  }
  return ok;
}

async function tick() {
  if (!(await api()).agent.enabled) return console.log("Frosty is disabled.");
  const table = "delivery_requests";
  await withHost(call => call("write_table", {
    project_root: project, table, columns: requestColumns,
  }));
  for (const [key, values] of await page(table)) {
    if (!["requested", "pending", "running", "retry"].includes(values.status)) continue;
    const progress = patch => write(table, key, { error: "", ...patch });
    try {
      const result = await processRequest(key, values, {
        project, preview, run, progress, current: async k => (await page(table)).get(k),
        load: k => existsSync(job(k)) ? read(job(k)) : undefined,
        save: (k, data) => save(job(k), data),
        withdraw: requestId => api("/external-approvals/withdraw", { requestId }),
        ask: async body => (await api("/external-approvals", body)).approval,
      });
      if (values.error || result.status !== values.status || values.session !== result.session || values.batch !== result.batch) await progress(result);
    } catch (error) {
      console.error(key, error.message);
      await progress({ status: error.retry ? values.status : "inspect", error: error.message.slice(0, 500) });
      process.exitCode = 1;
    }
  }
}

async function main() {
  if (new Set(config.targets.map(t => source(t).toLowerCase())).size !== config.targets.length) throw Error("Use distinct checkout names.");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const [action, ...args] = process.argv.slice(2);
  if (action === "tick") return tick();
  if (action === "reviews") {
    if (!(await api()).agent.enabled) return console.log("Frosty is disabled.");
    const { followReruns } = await import("./githubReruns.mjs");
    await followReruns(dir, config.targets, async body => (await api("/external-approvals", body)).approval,
      (...args) => exec("gh", [...args, "--hostname", "github.com"], "ignore", 30_000)).catch(error => {
        console.error("Check Actions reruns:", error.message);
        process.exitCode = 1;
      });
    const { reviews } = await import("./review.mjs");
    const receipt = id => file("review-" + id);
    return reviews({ config, dir, exec, guest, source, withHost, page, write,
      load: id => existsSync(receipt(id)) ? read(receipt(id)) : undefined,
      save: (id, data) => save(receipt(id), data),
    });
  }
  if (action === "list") {
    for (const [key, v] of await page("delivery_specs")) console.log(key, v.repo, v.coder || config.coder, v.reviewer || config.reviewer);
    for (const [, v] of await page("delivery_history")) console.log(v.draft, v.status, v.url || "");
    return;
  }
  if (action === "preview") {
    const dry = args[0] === "--dry-run";
    const plans = await preview(dry ? args.slice(1) : args, dry);
    console.log(JSON.stringify(plans, null, 2));
    console.log("Review the full batch. To approve, run frosty run " + batchId(plans));
    return;
  }
  if (!["run", "retry-screenshots"].includes(action) || args.length !== 1 || !/^[a-f0-9]{64}$/.test(args[0])) throw Error("Use list, tick, reviews, preview [--dry-run] KEY... run DIGEST or retry-screenshots DIGEST.");
  const plans = read(file(args[0]));
  if (batchId(plans) !== args[0]) throw Error("Preview changed.");
  const retry = action === "retry-screenshots";
  if (retry && (plans.length !== 1 || plans[0].plan.mode !== "draft-pr")) throw Error("Use a single PR delivery.");
  if (!await run(plans, undefined, retry)) process.exitCode = 1;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
