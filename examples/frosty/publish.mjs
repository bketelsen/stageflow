import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { constants, copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs, promisify } from "node:util";
import { parse, stringify } from "yaml";
import { readyAfterCi } from "./ci.mjs";
import { approvedPipelines, digest, replayDecision, replayPlan, stageResult } from "./delivery.mjs";
import { evidenceFor, publishEvidence, reviewContext } from "./evidence.mjs";
import { isMain } from "./isMain.mjs";

const execute = promisify(execFile);

async function hostRead(route, binary = false) {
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
  return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
}

function matchesTask(task, expected) {
  // The Host hashes the inline YAML before redaction. Even a public draft key can mask a whole line.
  const hash = text => createHash("sha256").update(text).digest("hex");
  if (hash(stringify(expected)) === task.bytes_sha256) return true;
  // Keep accepting equivalent YAML from other serializer versions only when the export is intact.
  return hash(task.body) === task.bytes_sha256 && isDeepStrictEqual(parse(task.body), expected);
}

async function verifyRun(id, definition, goal, input, result = stageResult) {
  const stage = definition.stages[0].id;
  const route = "/api/runs/" + encodeURIComponent(id);
  const run = await hostRead(route + "/export");
  const manifest = run.run_manifest;
  if (run.run_id !== id || run.project_root !== input.project_root ||
      !isDeepStrictEqual(manifest?.pipeline.body, definition) ||
      !matchesTask(manifest.task, { id: definition.id, goal, input })) {
    throw new Error(`Host ${stage} run does not match the approved plan.`);
  }
  const { attempts } = await hostRead(route + "/stages/" + stage + "/verification");
  return result(run, attempts, stage);
}

// The handoff supplies run IDs. Only the Host supplies verdicts, attempts and candidate IDs.
export async function verifiedCandidate(handoff, approval) {
  const { plan, runs } = handoff;
  if (plan.mode === "update-pr") return verifiedUpdate(handoff, approval);
  if (digest(plan) !== approval || plan.mode !== "draft-pr") throw new Error("Expected an approved draft PR plan.");
  const { definitions, legacy } = approvedPipelines(plan);
  const verified = await verifyRounds(plan, approval, definitions, runs, definitions.implement.stages[0].on_verify_fail.max_attempts, undefined, legacy);
  return { ...verified, branchApproval: approval };
}

async function verifiedUpdate({ plan, original, replay_review, runs }, approval) {
  if (digest(plan) !== approval) throw new Error("Expected the approved PR update plan.");
  const prior = await verifiedCandidate(original, plan.original_approval);
  const current = replayPlan(original.plan, prior, plan);
  const legacy = current.plan.pipeline_sha256 !== plan.pipeline_sha256;
  const { plan: expected, pipelines: definitions } = legacy ? replayPlan(original.plan, prior, plan, true) : current;
  if (!isDeepStrictEqual(plan, expected)) throw new Error("Update does not match the original delivery.");
  const candidate = plan.replay_candidate;
  const decision = await verifyRun(replay_review, definitions.replay, "Review the candidate against the approved spec.",
    { ...plan, approval, candidate }, (run, attempts) => replayDecision(run, attempts, candidate));
  if (decision.verdict === "approve" && !runs.length) return { ...prior, candidate, evidence: undefined };
  if (decision.verdict !== "changes_requested" || !prior.remaining) throw new Error("No approved update.");
  const corrected = await verifyRounds(plan, approval, definitions, runs, prior.remaining, decision.feedback, legacy);
  return { ...corrected, branchApproval: prior.branchApproval };
}

async function verifyRounds(plan, approval, definitions, runs, remaining, feedback, legacy = false) {
  for (const [i, round] of runs.entries()) {
    definitions.implement.stages[0].on_verify_fail.max_attempts = remaining;
    const work = await verifyRun(round.implementation, definitions.implement, plan.spec,
      { ...plan, approval, ...(feedback ? { feedback } : {}) });
    remaining -= work.attempts;
    const candidate = work.evidence("candidate");
    if (remaining < 0 || work.evidence("checked") !== candidate) throw new Error("Check evidence does not match.");
    const verifyReview = async (id, context) => {
      const checked = await verifyRun(id, definitions.review, "Review the candidate against the approved spec.",
        { ...plan, approval, candidate, ...context });
      if (checked.evidence("reviewed") !== candidate) throw new Error("Review evidence does not match.");
      return checked;
    };
    let review = await verifyReview(round.review, {
      ...(!legacy && reviewContext(work, round.implementation)), ...(feedback ? { implementer_claims: work.envelope.summary } : {}),
    });
    if (round.publication_review) {
      if (remaining || i !== runs.length - 1 || review.envelope.payload.verdict !== "changes_requested") break;
      review = await verifyReview(round.publication_review, reviewContext(work, round.implementation, round.review));
    }
    const verdict = review.envelope.payload?.verdict;
    if (verdict === "approve" && i === runs.length - 1) {
      const evidence = legacy && !round.publication_review ? undefined : evidenceFor(work, review, Boolean(round.publication_review));
      return { candidate, remaining, evidence };
    }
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

async function hasApproval(api, pull) {
  const pages = await api(pull + "/reviews?per_page=100", "--paginate", "--slurp");
  const decisions = new Map();
  for (const review of pages.flat()) {
    if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) {
      decisions.set(review.user?.id ?? "deleted-" + review.id, review.state);
    }
  }
  return [...decisions.values()].includes("APPROVED");
}

async function recordUpdate(api, pr, plan, candidate, remaining, attachments) {
  const route = "repos/" + plan.target.repo + "/issues/" + pr.number + "/comments";
  const marker = `<!-- frosty-update ${plan.original_candidate} ${candidate} -->`;
  const pages = await api(route + "?per_page=100", "--paginate", "--slurp");
  if (pages.flat().some(comment => comment.body?.includes(marker))) return;
  const count = plan.remaining_corrections - remaining;
  const kind = count === 0 ? "Mechanical replay" : `Replay with ${count} correction attempt${count === 1 ? "" : "s"}`;
  const body = [
    `**Frosty updated this PR.** ${kind} on \`${plan.base}\`.`,
    `Previous head \`${plan.original_candidate}\` → new head \`${candidate}\`.`,
    "Clean acceptance and independent model review passed. Please review the new head before merging. Earlier approvals may still appear on this PR.",
    attachments,
    marker,
  ].filter(Boolean).join("\n\n");
  await api(route, "-X", "POST", "-f", "body=" + body);
}

async function publish(cwd, directory, plan, { candidate, branchApproval, remaining, evidence }, preview, allowedHead) {
  const { repo, branch, push_to: pushTo, summary } = plan.target;
  const crossRepo = pushTo.toLowerCase() !== repo.toLowerCase();
  const update = plan.mode === "update-pr";
  const head = "frosty/" + branchApproval;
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
  const upload = () => publishEvidence({
    evidence, cwd, git, remote, repo: pushTo, candidate,
    read: ({ run, file }) => hostRead("/api/runs/" + encodeURIComponent(run) + "/artifact?path=" + encodeURIComponent(file), true),
  });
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
  function confirm(pr, expected = candidate) {
    if (pr.state !== "open" || pr.base.repo.id !== target.id || pr.base.ref !== branch ||
        pr.head.repo?.id !== source.id || pr.head.ref !== head || pr.head.sha !== expected) {
      throw new Error("PR changed or closed. Inspect " + pr.html_url);
    }
    return pr;
  }
  async function finish(pr) {
    try {
      return await follow(pr);
    } catch (error) {
      const reason = ["CI did not pass", "Timed out waiting for CI", "No active checks reported",
        "PR is still a draft", "PR changed or closed", "The target branch no longer contains the approved base"]
        .find(prefix => error.message.startsWith(prefix));
      error.receipt = { url: "https://github.com/" + repo + "/pull/" + pr.number, error: reason || "Check the PR and publisher log." };
      throw error;
    }
  }
  async function follow(pr) {
    confirm(pr);
    const gh = async (action, ...args) => (await execute("gh", [
      "pr", action, String(pr.number), "--repo", "github.com/" + repo, ...args,
    ], ghOptions)).stdout;
    const reload = async () => confirm(await api(pulls + "/" + pr.number));
    const result = plan.target.ready_after_ci ? await readyAfterCi({ pr, api, gh, reload, checkBase, update }) : pr;
    await checkBase();
    return { url: result.html_url, draft: result.draft, base_tip: baseTip, base_advanced: baseTip !== plan.base };
  }
  const prs = await api(pulls + "?state=all&head=" + encodeURIComponent(label));
  const existing = prs.find(pr => pr.head.repo?.id === source.id);
  const current = await tip();
  if (update && preview === undefined) {
    if (!existing || !current) throw new Error("Update requires the original open PR and branch.");
    const pull = pulls + "/" + existing.number;
    const refresh = () => api(pull);
    let attachments;
    if (current !== candidate) {
      if (current !== plan.original_candidate) throw new Error("Another commit replaced the reviewed head.");
      await checkBase();
      const pr = confirm(await refresh(), current);
      if (await hasApproval(api, pull) && allowedHead !== current) {
        throw new Error(`Existing approval on ${pr.html_url}. To replace this reviewed head, repeat with --allow-approved-head ${current}.`);
      }
      attachments = await upload();
      await git("push", "--force-with-lease=" + ref + ":" + current, remote, candidate + ":" + ref);
      if (await tip() !== candidate) throw new Error("PR head changed during update.");
    }
    // The PR API can briefly lag behind Git. Never read CI from the previous head.
    let pr = await refresh();
    for (const ms of [500, 1000, 2000, 4000]) {
      if (pr.head.sha !== plan.original_candidate) break;
      confirm(pr, plan.original_candidate);
      await delay(ms);
      pr = await refresh();
    }
    confirm(pr);
    await recordUpdate(api, pr, plan, candidate, remaining, attachments ?? await upload());
    return finish(pr);
  }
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
  const attachments = await upload();
  // The empty lease permits creation only, even if another writer raced the lookup.
  if (!current) await git("push", "--force-with-lease=" + ref + ":", remote, candidate + ":" + ref);
  if (await tip() !== candidate) throw new Error("Publication branch changed before draft creation.");
  await checkBase();
  const body = [
    summary, attachments,
    `Frosty opened this PR with ${candidate} on ${plan.base} after clean acceptance and independent model review.`,
    "The branch may be updated after review. Check the current head, diff and CI before merging. A human decides whether to merge.",
  ].filter(Boolean).join("\n\n");
  return finish(await api(pulls, "-X", "POST", "-F", "draft=true", "-f", "base=" + branch,
    "-f", "head=" + (crossRepo ? label : head), ...(crossRepo ? ["-f", "head_repo=" + name] : []),
    "-f", "title=Frosty: " + plan.key, "-f", "body=" + body));
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    approve: { type: "string" }, receipt: { type: "boolean" }, "preview-rebase": { type: "string" }, "allow-approved-head": { type: "string" },
  } });
  if (positionals.length !== 1 || !values.approve || values["preview-rebase"] === "") {
    throw new Error("Use publish.mjs HANDOFF --approve SHA256 [--preview-rebase FILE] [--allow-approved-head SHA]");
  }
  const directory = path.resolve(positionals[0]);
  const handoff = JSON.parse(await readFile(path.join(directory, "delivery.json"), "utf8"));
  const verified = await verifiedCandidate(handoff, values.approve);
  const cwd = await mkdtemp(path.join(tmpdir(), "frosty-publish-"));
  try {
    const result = await publish(cwd, directory, handoff.plan, verified, values["preview-rebase"], values["allow-approved-head"]);
    console.log(JSON.stringify({ ...result, candidate: verified.candidate }));
  } catch (error) {
    if (values.receipt && error.receipt) console.log(JSON.stringify({ failure: error.receipt }));
    throw error;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

if (isMain(import.meta)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
