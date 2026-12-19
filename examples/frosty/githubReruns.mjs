import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const read = file => JSON.parse(readFileSync(file, "utf8"));
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function queueRerun(home, payload) {
  const dir = join(home, "reruns");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = hash(payload);
  const pending = join(dir, id + ".pending");
  const receipt = join(dir, id + ".result");
  if (existsSync(receipt)) {
    const result = read(receipt);
    if (result.status === "unknown") return { ...result, note: "Inspect the current attempt on GitHub. The worker will not resubmit." };
    if (existsSync(pending) || !["expired", "denied"].includes(result.status)) return result;
    unlinkSync(receipt);
  }
  const tmp = join(dir, randomUUID());
  writeFileSync(tmp, JSON.stringify({ payload, requestId: randomUUID() }), { mode: 0o600 });
  try {
    linkSync(tmp, pending);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  } finally { unlinkSync(tmp); }
  return { status: "queued", note: "Review the exact rerun in the Stageflow Inbox. The worker follows the decision." };
}

export async function followReruns(home, targets, ask, gh) {
  const dir = join(home, "reruns");
  if (!existsSync(dir)) return;
  const failures = [];
  for (const name of readdirSync(dir).filter(n => n.endsWith(".pending"))) {
    try {
      await follow(name);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw failures[0];

  async function follow(name) {
    const file = join(dir, name);
    const { requestId, payload } = read(file);
    const { repo, run_id, attempt, sha } = payload;
    const receipt = join(dir, hash(payload) + ".result");
    const save = status => {
      const tmp = join(dir, randomUUID());
      writeFileSync(tmp, JSON.stringify({ status, payload, requestId }), { mode: 0o600 });
      renameSync(tmp, receipt);
      if (existsSync(file)) unlinkSync(file);
    };
    if (existsSync(receipt)) { unlinkSync(file); return; }
    if (!targets.some(t => t.repo.toLowerCase() === repo)) { save("removed"); return; }
    const action = "rerun_failed_jobs";
    const approval = await ask({ requestId, payload, action });
    if (approval.tool !== "external:" + action || !isDeepStrictEqual(approval.payload, payload)) throw Error("Rerun approval changed.");
    if (approval.status === "pending") return;
    if (approval.status !== "approved" || approval.actor?.kind !== "operator") { save(approval.status); return; }
    const path = "repos/" + repo + "/actions/runs/" + run_id;
    const run = JSON.parse(gh("api", path));
    if (run.id !== run_id || run.head_sha !== sha || run.run_attempt !== attempt ||
        run.status !== "completed" || run.conclusion !== "failure") {
      save("superseded");
      return;
    }
    // A lost response must never cause a second POST.
    save("unknown");
    gh("api", path + "/rerun-failed-jobs", "--method", "POST", "--silent");
    save("submitted");
  }
}
