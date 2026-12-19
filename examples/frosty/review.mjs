import { randomUUID } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveModel } from "./dispatch.mjs";
import { parse } from "yaml";
import { digest, stageResult, waitForAttempt } from "./delivery.mjs";

const table = "pr_reviews";
export const reviewColumns = {
  repo: "string", number: "number", focus: "string", reviewer: "string", model: "string", status: "string",
  reviewed_ref: "string", branch: "string", head: "string", merge_base: "string", run_id: "string", verdict: "string", summary: "string", error: "string",
};

function metadata(exec, repo, number) {
  const result = JSON.parse(exec("gh", ["api", "repos/" + repo + "/pulls/" + number,
    "--hostname", "github.com", "--jq", "{repo:.base.repo.full_name,branch:.base.ref,head:.head.sha,state}"], "ignore", 30_000));
  if (result.repo.toLowerCase() !== repo.toLowerCase() || !/^[a-f0-9]{40}$/.test(result.head)) throw Error("Check the PR identity.");
  return result;
}

function fetchRefs({ dir, exec }, target, number, observed) {
  const { repo } = target;
  const { branch, head, state } = observed ?? metadata(exec, repo, number);
  if (state !== "open") throw Error("This PR is closed.");
  const git = (...args) => exec("git", ["-C", join(dir, "sources", repo + ".git"), ...args], "ignore", 180_000);
  git("check-ref-format", "refs/heads/" + branch);
  const ref = "refs/frosty/review-head";
  const base = "refs/frosty/review-base";
  git("fetch", "-q", "--no-tags", "git@github.com:" + repo + ".git",
    "+refs/pull/" + number + "/head:" + ref, "+refs/heads/" + branch + ":" + base);
  if (git("rev-parse", ref) !== head) throw Error("PR moved during fetch. Request a fresh review.");
  const merge_base = git("merge-base", base, head);
  return { git, branch, head, ref, merge_base };
}

function prepare(ops, target, number, checkout) {
  const { config, guest, source } = ops;
  const { git, branch, head, ref, merge_base } = fetchRefs(ops, target, number);
  const seed = guest(["git", "-C", source(target), "rev-parse", "HEAD"], "ignore", 30_000);
  const temp = mkdtempSync(join(tmpdir(), "frosty-review-"));
  try {
    // Transfer only history missing from the VM's service clone, including fork commits.
    const path = join(temp, "head.bundle");
    const needsBundle = git("merge-base", head, seed) !== head;
    if (needsBundle) git("bundle", "create", path, ref, "^" + seed);
    const fd = needsBundle ? openSync(path, "r") : undefined;
    try {
      guest(["bash", "-ec", `
        cd "$1"
        mkdir -- "$2"
        cd "$2"
        git init -q
        git fetch -q --no-tags "$3" "$4"
        if [ "$5" = bundle ]; then
          bundle=$(mktemp); trap 'rm -f "$bundle"' EXIT
          cat > "$bundle"
          git fetch -q --no-tags "$bundle" "$6"
        fi
        git checkout -q --detach "$7"
        git merge-base --is-ancestor "$8" HEAD
      `, "review", config.project, checkout, source(target), seed, needsBundle ? "bundle" : "local", ref, head, merge_base],
      fd ?? "ignore", 180_000);
    } finally { if (fd !== undefined) closeSync(fd); }
  } finally { rmSync(temp, { recursive: true, force: true }); }
  return { branch, head, merge_base };
}

async function review(call, ops, key, row) {
  const { config, exec, save, load, write } = ops;
  const { project } = config;
  const { number, focus = "" } = row;
  const target = config.targets.find(t => t.repo.toLowerCase() === row.repo?.toLowerCase());
  if (!target || !Number.isSafeInteger(number) || number < 1) throw Error("Choose a configured repository and PR number.");
  const repo = target.repo;
  const id = digest([project, key]);
  let job = load(id);
  const reviewer = row.reviewer || job?.reviewer || config.prReviewer || config.reviewer;
  const request = digest([repo, number, focus, reviewer]);
  if (job && job.request !== request) throw Error("Use a new request for changed input.");
  if (job && !job.run_id) throw Error("Review start uncertain. Check Pipeline runs before retrying.");
  if (!job) {
    if (Buffer.byteLength(JSON.stringify(row)) > 24 * 1024) throw Error("Shorten the review request to leave room for the report.");
    const model = resolveModel(config, reviewer);
    const definition = config.reviewPipeline
      ? (await call("read_pipeline", { project_root: project, path: config.reviewPipeline, view: "package" })).draft.pipeline
      : parse(readFileSync(new URL("frosty-pr-review.pipeline.yaml", import.meta.url), "utf8"));
    const pipeline = config.reviewPipeline && (definition.stages[0].model ?? definition.model) === model
      ? config.reviewPipeline : { ...definition, model, stages: definition.stages.map(stage => ({ ...stage, model })) };
    const checkout = ".frosty-review-" + randomUUID();
    const refs = prepare(ops, target, number, checkout);
    const task = { id: "review-pr", goal: "Independently review " + repo + "#" + number, input: { repo, number, focus, ...refs } };
    job = { request, checkout, model, reviewer, ...refs, cleanup: config.cleanReviewCheckouts === true };
    save(id, job);
    const started = await call("start_run", { project_root: project, pipeline, task, checkout, git_sha: refs.head });
    job.run_id = started.runId;
    save(id, job);
  }
  const { branch, head, merge_base, run_id } = job;
  const receipt = { reviewed_ref: repo + "#" + number, branch, head, merge_base, run_id, reviewer, model: job.model, error: "" };
  const retry = error => { throw Object.assign(error, { retry: true }); };
  const checkRequest = async () => {
    const current = (await ops.page(table).catch(retry)).get(key);
    if (current?.repo !== row.repo || current.number !== number || (current.focus ?? "") !== focus ||
        (current.reviewer || reviewer) !== reviewer) throw Error("Use a new request key for changed input.");
    return current;
  };
  await checkRequest();
  await write(table, key, { ...receipt, status: "running" }).catch(retry);
  const { run, attempts } = await waitForAttempt(call, run_id, "review").catch(retry);
  const result = stageResult(run, attempts, "review");
  if (result.evidence("reviewed") !== head) throw Error("Checkout changed during review.");
  let status = "unconfirmed";
  try {
    const pr = metadata(exec, repo, number);
    const changed = pr.head !== head || pr.branch !== branch || pr.state !== "open";
    status = changed || fetchRefs(ops, target, number, pr).merge_base !== merge_base ? "outdated" : "finished";
  } catch { /* Keep the review even when GitHub cannot confirm the current head. */ }
  const current = await checkRequest();
  const report = { ...receipt, status, verdict: result.envelope.payload.verdict, summary: result.envelope.summary };
  if (Buffer.byteLength(JSON.stringify({ ...current, ...report })) > 32 * 1024) {
    report.summary = "Read the full review in the run envelope.";
  }
  await write(table, key, report).catch(retry);
  if (job.cleanup && /^\.frosty-review-[0-9a-f-]{36}$/.test(job.checkout)) {
    try {
      ops.guest(["bash", "-ec", `
        cd "$1"
        test -e "$2" || exit 0
        test ! -L "$2" && test -d "$2/.git" || exit 1
        test "$(git -C "$2" rev-parse HEAD)" = "$3"
        refs=$(git -C "$2" for-each-ref)
        test -z "$refs"
        changes=$(git -C "$2" status --porcelain --ignored)
        test -z "$changes"
        rm -r -- "$2"
      `, "cleanup", project, job.checkout, head], "ignore", 60_000);
    } catch {
      console.error("Review saved. Inspect checkout " + job.checkout);
    }
    save(id, { ...job, cleanup: false });
  }
}

export async function reviews(ops) {
  const { config, withHost, page, write } = ops;
  await withHost(call => call("write_table", { project_root: config.project, table, columns: reviewColumns }));
  for (const [key, row] of await page(table)) {
    if (row.status !== "requested" && row.status !== "running") continue;
    try {
      await withHost(call => review(call, ops, key, row));
    } catch (error) {
      console.error(key, error.message);
      await write(table, key, { status: error.retry ? "running" : "inspect", error: error.message.slice(0, 500) });
      process.exitCode = 1;
    }
  }
}
