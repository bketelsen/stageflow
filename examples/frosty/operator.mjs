import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { digest, withHost as connect } from "./delivery.mjs";
import { batchId, processRequest, task } from "./dispatch.mjs";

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
  if (result.status !== 0) throw Error(command + " failed. Check the operator log and Stageflow runs.");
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

function delivery(t, dry, approval) {
  const { target, model, reviewer, key, spec } = t;
  const out = JSON.parse(guest([...env, "bash", "-ec", `
    export STAGEFLOW_CONTROL_TOKEN="$(cat "$1")"
    shift
    exec "$@"
  `, "delivery", config.tokenFile, config.node, config.helper, project, source(target), key,
  "--model", model, "--review-model", reviewer, "--check", target.check,
  ...(dry ? [] : ["--publish-to", target.repo, "--base-branch", target.branch]), ...(approval ? ["--approve", approval] : [])]));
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
    return JSON.parse(exec(process.execPath, [join(import.meta.dirname, "publish.mjs"), handoff, "--approve", id], "ignore", undefined, {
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

async function run(plans) {
  const rows = await page("delivery_specs");
  const tasks = plans.map(({ plan, approval }) => {
    const receipt = file(approval) + ".result";
    const prior = existsSync(receipt) && read(receipt);
    if (prior && ["dry run approved", "ready for human review"].includes(prior.status)) return { prior, approval };
    const t = task(config, rows, plan.key);
    const dry = plan.mode === "dry-run";
    if (delivery(t, dry).approval !== approval) throw Error("Preview again. Plan changed for " + t.key);
    return { t, dry, approval };
  });
  let ok = true;
  for (const { t, dry, approval, prior } of tasks) {
    if (prior) {
      await write("delivery_history", approval, prior);
      continue;
    }
    if (!(await api()).agent.enabled) throw Error("Frosty is disabled.");
    const receipt = file(approval) + ".result";
    const record = async (status, extra = {}) => {
      const set = { draft: t.key, repo: t.target.repo, coder: t.model, reviewer: t.reviewer, status, updated_at: new Date().toISOString(), ...extra };
      save(receipt, set);
      await write("delivery_history", approval, set).catch(() => console.error("History unavailable. See " + receipt));
    };
    let stage = "implementation or review";
    try {
      await record("starting");
      const result = delivery(t, dry, approval);
      if (!result.reviewed_commit || result.approval !== approval) throw Error("Review did not approve.");
      const reviewed_commit = result.reviewed_commit;
      if (dry) {
        await record("dry run approved", { reviewed_commit });
        console.log(t.key, reviewed_commit);
      } else {
        stage = "publication or CI";
        await record("publishing", { reviewed_commit });
        const pr = publish(approval);
        await record(pr.draft ? "draft" : "ready for human review", { reviewed_commit, url: pr.url });
        console.log(t.key, pr.url);
      }
    } catch (error) {
      await record("inspect " + stage);
      console.error(t.key, error.message);
      ok = false;
    }
  }
  return ok;
}

async function tick() {
  if (!(await api()).agent.enabled) return console.log("Frosty is disabled.");
  const table = "delivery_requests";
  await withHost(call => call("write_table", {
    project_root: project, table, columns: { drafts: "string", mode: "string", status: "string", batch: "string", session: "string", error: "string" },
  }));
  for (const [key, values] of await page(table)) {
    if (!["requested", "pending", "running", "retry"].includes(values.status)) continue;
    const progress = patch => write(table, key, { error: "", ...patch });
    try {
      const result = await processRequest(key, values, {
        project, preview, run, progress,
        load: k => existsSync(job(k)) ? read(job(k)) : undefined,
        save: (k, data) => save(job(k), data),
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
  if (action !== "run" || args.length !== 1 || !/^[a-f0-9]{64}$/.test(args[0])) throw Error("Use list, tick, reviews, preview [--dry-run] KEY... or run DIGEST.");
  const plans = read(file(args[0]));
  if (batchId(plans) !== args[0]) throw Error("Preview changed.");
  if (!await run(plans)) process.exitCode = 1;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
