import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual, parseArgs, promisify } from "node:util";
import { parse } from "yaml";
import { digest, reviewedPipelines, stageResult } from "./delivery.mjs";

const execute = promisify(execFile);

async function hostRead(route) {
  const token = process.env.STAGEFLOW_CONTROL_TOKEN;
  const response = await fetch(new URL(route, process.env.STAGEFLOW_URL), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    redirect: "error", signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Cannot verify Host evidence (HTTP ${response.status}).`);
  return response.json();
}

async function verifyRun(id, definition, goal, input) {
  const stage = definition.stages[0].id;
  const route = "/api/runs/" + encodeURIComponent(id);
  const run = await hostRead(route + "/export");
  const manifest = run.run_manifest;
  if (run.run_id !== id || run.project_root !== input.project_root ||
      !isDeepStrictEqual(manifest?.pipeline.body, definition) ||
      !isDeepStrictEqual(parse(manifest.task.body), { id: definition.id, goal, input })) {
    throw new Error(`Host ${stage} run does not match the approved plan.`);
  }
  const { attempts } = await hostRead(route + "/stages/" + stage + "/verification");
  return stageResult(run, attempts, stage);
}

// The handoff supplies run IDs. Only the Host supplies verdicts, attempts and candidate IDs.
async function verifiedCandidate({ plan, runs }, approval) {
  if (digest(plan) !== approval || plan.mode !== "draft-pr") throw new Error("Expected an approved draft PR plan.");
  const definitions = reviewedPipelines(plan.model, plan.review_model, plan.check, plan.base);
  if (digest(definitions) !== plan.pipeline_sha256) throw new Error("Use the approved pipeline version.");
  let remaining = definitions.implement.stages[0].on_verify_fail.max_attempts;
  let feedback;
  for (const [i, round] of runs.entries()) {
    definitions.implement.stages[0].on_verify_fail.max_attempts = remaining;
    const work = await verifyRun(round.implementation, definitions.implement, plan.spec,
      { ...plan, approval, ...(feedback ? { feedback } : {}) });
    remaining -= work.attempts;
    const candidate = work.evidence("candidate");
    if (remaining < 0 || work.evidence("checked") !== candidate) throw new Error("Check evidence does not match.");
    const review = await verifyRun(round.review, definitions.review, "Review the candidate against the approved spec.",
      { ...plan, approval, candidate, ...(feedback ? { implementer_claims: work.envelope.summary } : {}) });
    if (review.evidence("reviewed") !== candidate) throw new Error("Review evidence does not match.");
    const verdict = review.envelope.payload?.verdict;
    if (verdict === "approve" && i === runs.length - 1) return candidate;
    if (verdict !== "changes_requested" || !remaining) break;
    feedback = review.envelope.summary;
  }
  throw new Error("No approved candidate.");
}

async function publish(cwd, directory, plan, approval, candidate) {
  const { repo, branch } = plan.target;
  const remote = "git@github.com:" + repo + ".git";
  const head = "frosty/" + approval;
  const ref = "refs/heads/" + head;
  const git = async (...args) => (await execute("git", args, { cwd })).stdout.trim();
  const gh = async (...args) => (await execute("gh", ["pr", ...args, "--repo", repo], { cwd })).stdout.trim();
  const tip = async name => (await git("ls-remote", "--refs", remote, name)).split("\t")[0];
  const baseRef = "refs/heads/" + branch;

  await git("init", "--bare", "--quiet");
  await git("fetch", "--quiet", "--no-tags", remote, baseRef);
  if (await git("rev-parse", "FETCH_HEAD") !== plan.base) throw new Error("Remote base moved. Preview again.");
  // Read a bundle as data in a private bare repo. Never run Git or gh in the sender's checkout.
  const bundle = path.join(cwd, "candidate.bundle");
  await copyFile(path.join(directory, "candidate.bundle"), bundle);
  await git("fetch", "--quiet", "--no-tags", bundle, "HEAD");
  if (await git("rev-list", "--parents", "-1", "FETCH_HEAD") !== candidate + " " + plan.base) {
    throw new Error("Bundle does not contain the reviewed commit on the approved base.");
  }

  const fields = "baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository,state,url";
  function confirm(pr) {
    if (pr.state !== "OPEN" || pr.isCrossRepository || pr.baseRefName !== branch || pr.baseRefOid !== plan.base ||
        pr.headRefName !== head || pr.headRefOid !== candidate) {
      throw new Error("PR changed or closed. Inspect " + pr.url);
    }
    return pr.url;
  }
  const prs = JSON.parse(await gh("list", "--state", "all", "--head", head, "--json", fields));
  const existing = prs.find(pr => !pr.isCrossRepository);
  const current = await tip(ref);
  if (current && current !== candidate) throw new Error("Publication branch already has another commit.");
  if (existing) return confirm(existing);
  // The empty lease permits creation only, even if another writer raced the lookup.
  if (!current) await git("push", "--force-with-lease=" + ref + ":", remote, candidate + ":" + ref);
  if (await tip(ref) !== candidate || await tip(baseRef) !== plan.base) {
    throw new Error("Remote changed before draft creation. Inspect the publication branch.");
  }
  const url = await gh("create", "--draft", "--base", branch, "--head", head,
    "--title", "Frosty: " + plan.key, "--body", `Reviewed candidate ${candidate} on ${plan.base}. Human merge required.`);
  return confirm(JSON.parse(await gh("view", url, "--json", fields)));
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { approve: { type: "string" } } });
  if (positionals.length !== 1 || !values.approve) throw new Error("Use publish.mjs HANDOFF --approve SHA256");
  const directory = path.resolve(positionals[0]);
  const handoff = JSON.parse(await readFile(path.join(directory, "delivery.json"), "utf8"));
  const candidate = await verifiedCandidate(handoff, values.approve);
  const cwd = await mkdtemp(path.join(tmpdir(), "frosty-publish-"));
  try {
    const url = await publish(cwd, directory, handoff.plan, values.approve, candidate);
    console.log(JSON.stringify({ url, candidate }));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
