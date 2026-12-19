import { isDeepStrictEqual } from "node:util";
import { digest } from "./delivery.mjs";

export const requestColumns = {
  drafts: "string", mode: "string", status: "string", batch: "string", session: "string", error: "string", withdraw: "boolean",
};
export const historyColumns = {
  draft: "string", repo: "string", coder: "string", reviewer: "string", status: "string", url: "string",
  reviewed_commit: "string", run_id: "string", updated_at: "string", error: "string",
};

export function resolveModel(config, value) {
  const id = Object.hasOwn(config.models, value) ? config.models[value] : value;
  if (!id || !Object.values(config.models).includes(id)) throw Error("Unknown model. Check the operator configuration.");
  return id;
}

export function task(config, rows, key) {
  const row = rows.get(key);
  if (!row?.spec?.trim()) throw Error("Missing draft " + key);
  const target = config.targets.find(t => t.repo.toLowerCase() === row.repo?.toLowerCase());
  if (!target) throw Error("Choose an installed owner/name for " + key);
  return { key, target, spec: row.spec, model: resolveModel(config, row.coder || config.coder), reviewer: resolveModel(config, row.reviewer || config.reviewer) };
}

export function batchId(plans) {
  if (!plans.length || plans.some(p => digest(p.plan) !== p.approval)) throw Error("Invalid saved plan.");
  return plans.length === 1 ? plans[0].approval : digest(plans.map(p => p.approval));
}

export function requestFor(project, key, drafts, mode, plans) {
  const batch = batchId(plans);
  const action = mode === "dry-run" ? "rehearse_delivery" : "publish_pull_requests";
  const requestId = digest([project, key]);
  const payload = {
    operation: mode === "dry-run" ? "Implement, check and independently review. No publication."
      : "Implement, check and independently review. Open draft PRs and mark ready after CI. Humans merge.",
    corrections: "Up to three in-scope corrections per task, including test changes or rebuttal.",
    drafts, plans: plans.map(({ plan }) => plan), batch,
  };
  return { requestId, action, payload };
}

export async function processRequest(key, values, ops) {
  const { drafts, mode } = values;
  const keys = drafts?.trim().split(/\s+/) ?? [];
  if (!keys[0] || new Set(keys).size !== keys.length || !["draft-pr", "dry-run"].includes(mode)) {
    throw Error("Use distinct, space-separated draft keys and mode draft-pr or dry-run.");
  }
  const saved = await ops.load(key);
  if (saved && (saved.drafts !== drafts || saved.mode !== mode)) throw Error("Use a new request key for changed work.");
  if (saved?.done?.status === "withdrawn") {
    await ops.withdraw(digest([ops.project, key]));
    return saved.done;
  }
  if (saved?.done && !(values.status === "retry" && saved.done.status === "inspect history")) return saved.done;
  if (values.status === "retry" && !saved) throw Error("Missing original preview. Submit a fresh request.");
  const withdraw = async (job = saved, receipt = {}) => {
    const done = { ...receipt, status: "withdrawn" };
    await ops.save(key, { drafts, mode, ...job, done });
    await ops.withdraw(digest([ops.project, key]));
    return done;
  };
  if (values.withdraw) return withdraw();
  const plans = saved?.plans ?? await ops.preview(keys, mode === "dry-run");
  if (plans.length !== keys.length || plans.some(({ plan }, i) =>
    plan.key !== keys[i] || plan.mode !== mode || plan.project_root !== ops.project || !plan.review_model)) {
    throw Error("Saved preview differs from this request.");
  }
  const job = { drafts, mode, plans };
  if (!saved) await ops.save(key, job);
  const request = requestFor(ops.project, key, drafts, mode, plans);
  const stopped = async () => {
    const current = await ops.current(key);
    return current?.drafts !== drafts || current.mode !== mode || current.withdraw;
  };
  if (await stopped()) return withdraw(job);
  const approval = await ops.ask(request);
  if (approval.tool !== "external:" + request.action || !isDeepStrictEqual(approval.payload, request.payload)) {
    throw Error("Approval differs from the preview.");
  }
  const result = { status: approval.status, session: approval.sessionId, batch: request.payload.batch };
  if (await stopped()) return withdraw(job, result);
  if (approval.status === "pending") return result;
  if (approval.status === "approved" && approval.actor?.kind === "operator") {
    await ops.progress({ ...result, status: "running" });
    const outcome = await ops.run(plans, stopped);
    if (outcome === "withdrawn") return withdraw(job, result);
    result.status = outcome ? "finished" : "inspect history";
  } else if (!["denied", "expired"].includes(approval.status)) {
    throw Error("Missing operator decision.");
  }
  await ops.save(key, { ...job, done: result });
  return result;
}
