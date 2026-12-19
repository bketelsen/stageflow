import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { digest, launch, reviewedPipelines, reviewedRun, stageResult, waitForAttempt, withHost } from "./delivery.mjs";
import { gitAt, importCandidate, previewRebase, verifiedCandidate } from "./publish.mjs";

async function verify(call, plan, approval, source, pipelines) {
  const directory = path.join(plan.project_root, ".frosty-dry-run-" + approval);
  await mkdir(directory, { recursive: true });
  const candidate = plan.replay_candidate;
  const review = await launch(call, plan, approval, {
    checkout: path.join(directory, "replay-review"), source, commit: candidate,
    definition: pipelines.replay, goal: "Review the candidate against the approved spec.", context: { candidate },
  });
  const { run, attempts } = await waitForAttempt(call, review.runId, "review");
  const latest = attempts.at(-1);
  const acceptance = latest?.checks.find(c => c.check_id === "acceptance");
  const reviewed = latest?.checks.find(c => c.check_id === "reviewed" && c.status === "passed");
  if (reviewed?.evidence?.stdout?.trim() !== candidate) throw new Error("Replay review did not confirm the candidate.");
  let feedback, verdict;
  if (acceptance?.status === "failed" && run.status === "failed") {
    // Failed verification suppresses the stage envelope. Keep an explicit scope decision even then.
    const decision = latest.checks.find(c => c.check_id === "decision" && c.status === "passed");
    const envelope = JSON.parse(decision?.evidence?.stdout || "null");
    if (!envelope?.payload?.verdict) throw new Error("Cannot recover the replay verdict. Inspect " + review.runId);
    const evidence = acceptance.evidence;
    feedback = [envelope.summary, "Clean acceptance failed.", evidence?.stderr, evidence?.stdout].filter(Boolean).join("\n");
    verdict = envelope.payload.verdict === "needs_scope" ? "needs_scope" : "changes_requested";
  } else {
    const { envelope } = stageResult(run, attempts, "review");
    if (acceptance?.status !== "passed") throw new Error("Missing replay acceptance evidence.");
    verdict = envelope.payload.verdict;
    feedback = envelope.summary;
  }
  const result = { approval, replay_review: review.runId, candidate, verdict, feedback };
  if (verdict === "approve") return { ...result, reviewed_commit: candidate, checkout: review.checkout };
  if (verdict !== "changes_requested" || !plan.remaining_corrections) return result;
  const corrections = await reviewedRun(call, plan, approval, directory, pipelines, {
    source, commit: candidate, feedback, remaining: plan.remaining_corrections,
  });
  return { ...result, ...corrections };
}

async function replay(cwd, directory, repository, values) {
  const handoff = JSON.parse(await readFile(path.join(directory, "delivery.json"), "utf8"));
  const { candidate, remaining } = await verifiedCandidate(handoff, values.original);
  const original = handoff.plan;
  const git = gitAt(cwd);
  const base = await gitAt(repository)("rev-parse", "--verify", "HEAD^{commit}");
  await git("init", "--quiet", "--bare");
  await git("fetch", "--quiet", "--no-tags", repository, base);
  if (await git("merge-base", original.base, base).catch(() => "") !== original.base) {
    throw new Error("Source must include the original base. Check the checkout and its history.");
  }
  await importCandidate(cwd, directory, original, candidate);
  const preview = await previewRebase(cwd, original.base, base, candidate);
  if (!preview.replayed_commit) {
    console.log(JSON.stringify({ ...preview, base, candidate }));
    if (values.approve) process.exitCode = 1;
    return;
  }

  const pipelines = reviewedPipelines(original.model, original.review_model, original.check, base);
  // A mechanical replay needs a fresh verdict and clean acceptance, but no implementation turn.
  pipelines.replay = structuredClone(pipelines.review);
  pipelines.replay.stages[0].verify.push(
    { id: "decision", type: "command", run: `attempts="$STAGEFLOW_RUN_WORKSPACE/stages/review/attempts"
latest=$(ls -1 "$attempts" | sort -n | tail -1)
file="$attempts/$latest/completion-candidate-envelope.json"
if test -f "$file"; then cat "$file"; fi` },
    pipelines.implement.stages[0].verify.find(c => c.id === "acceptance"),
  );
  const plan = {
    ...original, mode: "replay", repository, base, original_approval: values.original,
    original_candidate: candidate, replay_candidate: preview.replayed_commit, remaining_corrections: remaining,
    pipeline_sha256: digest(pipelines),
  };
  const approval = digest(plan);
  if (values.approve === undefined) {
    console.log(JSON.stringify({ plan, pipelines, approval }, null, 2));
    return;
  }
  if (values.approve !== approval) throw new Error("Approval does not match. Preview the current replay again.");
  const result = await withHost(call => verify(call, plan, approval, cwd, pipelines));
  console.log(JSON.stringify(result, null, 2));
  if (!result.reviewed_commit) process.exitCode = 1;
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    original: { type: "string" }, approve: { type: "string" },
  } });
  if (positionals.length !== 2 || !values.original) {
    throw new Error("Use replay.mjs HANDOFF SOURCE --original SHA256 [--approve SHA256]");
  }
  const cwd = await mkdtemp(path.join(tmpdir(), "frosty-replay-"));
  try {
    await replay(cwd, path.resolve(positionals[0]), await realpath(positionals[1]), values);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
