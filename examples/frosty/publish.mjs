import { execFile } from "node:child_process";
import { constants, copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs, promisify } from "node:util";
import { parse } from "yaml";
import { readyAfterCi } from "./ci.mjs";
import { digest, reviewedPipelines, stageResult } from "./delivery.mjs";

const execute = promisify(execFile);

async function hostRead(route) {
  const token = process.env.STAGEFLOW_CONTROL_TOKEN;
  const url = new URL(route, process.env.STAGEFLOW_URL);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Use an HTTPS Stageflow URL or a loopback SSH tunnel.");
  }
  const response = await fetch(url, {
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
export async function verifiedCandidate({ plan, runs }, approval) {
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
    if (verdict === "approve" && i === runs.length - 1) return { candidate, remaining };
    if (verdict !== "changes_requested" || !remaining) break;
    feedback = review.envelope.summary;
  }
  throw new Error("No approved candidate.");
}

export function gitAt(cwd, env = process.env) {
  return async (...args) => (await execute("git", args, { cwd, env, timeout: 120_000, killSignal: "SIGKILL" })).stdout.trim();
}

export async function importCandidate(cwd, directory, plan, candidate) {
  const git = gitAt(cwd);
  // Read a bundle as data in a private bare repo. Never run Git or gh in the sender's checkout.
  const bundle = path.join(cwd, "candidate.bundle");
  await copyFile(path.join(directory, "candidate.bundle"), bundle);
  await git("fetch", "--quiet", "--no-tags", bundle, "HEAD");
  if (await git("rev-list", "--parents", "-1", "FETCH_HEAD") !== candidate + " " + plan.base) {
    throw new Error("Bundle does not contain the reviewed commit on the approved base.");
  }
}

export async function previewRebase(cwd, base, tip, candidate, output) {
  if (base === tip) return { replay: "current" };
  const git = gitAt(cwd);
  let tree;
  try {
    tree = await git("merge-tree", "--write-tree", "--merge-base=" + base, "--name-only", "--no-messages", "-z", tip, candidate);
  } catch (error) {
    if (error.code !== 1 || !error.stdout) throw error;
    return { replay: "conflict", paths: error.stdout.split("\0").slice(1).filter(Boolean) };
  }
  tree = tree.split("\0")[0];
  if (tree === await git("rev-parse", tip + "^{tree}")) return { replay: "already_included" };

  // Keep commit identity stable across retries, regardless of the publisher's clock and Git identity.
  const date = await git("show", "-s", "--format=%cI", candidate);
  const commit = gitAt(cwd, {
    ...process.env, GIT_AUTHOR_NAME: "Frosty", GIT_COMMITTER_NAME: "Frosty",
    GIT_AUTHOR_EMAIL: "frosty@localhost", GIT_COMMITTER_EMAIL: "frosty@localhost",
    GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
  });
  const replayed = await commit("commit-tree", tree, "-p", tip, "-m", "Replay Frosty candidate " + candidate);
  if (output === undefined) return { replay: "needs_verification", replayed_commit: replayed };
  const ref = "refs/heads/replay";
  await git("update-ref", ref, replayed);
  await git("bundle", "create", "replay.bundle", ref, "^" + tip);
  await copyFile(path.join(cwd, "replay.bundle"), output, constants.COPYFILE_EXCL);
  return { replay: "needs_verification", replayed_commit: replayed, bundle: output };
}

async function publish(cwd, directory, plan, approval, candidate, preview) {
  const { repo, branch, push_to: pushTo, summary } = plan.target;
  const crossRepo = pushTo.toLowerCase() !== repo.toLowerCase();
  const head = "frosty/" + approval;
  const ref = "refs/heads/" + head;
  const git = gitAt(cwd);
  const ghOptions = { cwd, timeout: 30_000, killSignal: "SIGKILL" };
  const api = async (...args) => JSON.parse((await execute("gh", ["api", "--hostname", "github.com", ...args], ghOptions)).stdout);
  const target = await api("repos/" + repo);
  const source = crossRepo ? await api("repos/" + pushTo) : target;
  if (crossRepo && (!source.fork || source.id === target.id || source.full_name.toLowerCase() !== pushTo.toLowerCase() ||
      source.source?.id !== (target.source?.id ?? target.id))) {
    throw new Error("The approved fork must be a distinct fork in the target repository network.");
  }
  const remote = "git@github.com:" + pushTo + ".git";
  const tip = async () => (await git("ls-remote", "--refs", remote, ref)).split("\t")[0];
  let baseTip;
  async function checkBase() {
    await git("fetch", "--quiet", "--no-tags", "git@github.com:" + repo + ".git", "refs/heads/" + branch);
    baseTip = await git("rev-parse", "FETCH_HEAD");
    if (await git("merge-base", plan.base, baseTip).catch(() => "") !== plan.base) {
      throw new Error("The target branch no longer contains the approved base. Preview again.");
    }
  }

  await git("init", "--bare", "--quiet");
  await checkBase();
  await importCandidate(cwd, directory, plan, candidate);

  const pulls = "repos/" + repo + "/pulls";
  const [owner, name] = pushTo.split("/");
  const label = owner + ":" + head;
  function confirm(pr) {
    if (pr.state !== "open" || pr.base.repo.id !== target.id || pr.base.ref !== branch ||
        pr.head.repo?.id !== source.id || pr.head.ref !== head || pr.head.sha !== candidate) {
      throw new Error("PR changed or closed. Inspect " + pr.html_url);
    }
    return pr;
  }
  async function finish(pr) {
    confirm(pr);
    const gh = async (action, ...args) => (await execute("gh", [
      "pr", action, String(pr.number), "--repo", "github.com/" + repo, ...args,
    ], ghOptions)).stdout;
    const reload = async () => confirm(await api(pulls + "/" + pr.number));
    const result = plan.target.ready_after_ci ? await readyAfterCi({ pr, api, gh, reload, checkBase }) : pr;
    await checkBase();
    return { url: result.html_url, draft: result.draft, base_tip: baseTip, base_advanced: baseTip !== plan.base };
  }
  const prs = await api(pulls + "?state=all&head=" + encodeURIComponent(label));
  const existing = prs.find(pr => pr.head.repo?.id === source.id);
  const current = await tip();
  if (current && current !== candidate) throw new Error("Publication branch already has another commit.");
  if (preview !== undefined) {
    if (!existing || !current) throw new Error("Preview requires an existing Frosty PR and branch.");
    const pr = confirm(await api(pulls + "/" + existing.number));
    // GitHub's PR base SHA can stay at the creation commit after the branch advances.
    await checkBase();
    return { url: pr.html_url, base_tip: baseTip, ...await previewRebase(cwd, plan.base, baseTip, candidate, preview) };
  }
  if (existing) {
    if (!current) throw new Error("Publication branch is missing. Inspect " + existing.html_url);
    return finish(existing);
  }
  // The empty lease permits creation only, even if another writer raced the lookup.
  if (!current) await git("push", "--force-with-lease=" + ref + ":", remote, candidate + ":" + ref);
  if (await tip() !== candidate) throw new Error("Publication branch changed before draft creation.");
  await checkBase();
  const body = [
    summary,
    `Frosty ran the approved acceptance command in a clean checkout and obtained independent model review of ${candidate}.`,
    `The change was developed against ${plan.base}. Check the diff and current CI before merging. A human decides whether to merge.`,
  ].filter(Boolean).join("\n\n");
  return finish(await api(pulls, "-X", "POST", "-F", "draft=true", "-f", "base=" + branch,
    "-f", "head=" + (crossRepo ? label : head), ...(crossRepo ? ["-f", "head_repo=" + name] : []),
    "-f", "title=Frosty: " + plan.key, "-f", "body=" + body));
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    approve: { type: "string" }, "preview-rebase": { type: "string" },
  } });
  if (positionals.length !== 1 || !values.approve || values["preview-rebase"] === "") {
    throw new Error("Use publish.mjs HANDOFF --approve SHA256 [--preview-rebase FILE]");
  }
  const directory = path.resolve(positionals[0]);
  const handoff = JSON.parse(await readFile(path.join(directory, "delivery.json"), "utf8"));
  const { candidate } = await verifiedCandidate(handoff, values.approve);
  const cwd = await mkdtemp(path.join(tmpdir(), "frosty-publish-"));
  try {
    const result = await publish(cwd, directory, handoff.plan, values.approve, candidate, values["preview-rebase"]);
    console.log(JSON.stringify({ ...result, candidate }));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
