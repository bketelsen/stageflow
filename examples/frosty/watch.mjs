const hour = 3_600_000;
export const watchColumns = {
  enabled: "boolean", every_hours: "number", min_prs: "number", min_failures: "number",
  last_pass: "string", last_success: "string", next_due: "string", error: "string", attention: "string",
};
export const defaults = { enabled: false, every_hours: 24, min_prs: 1, min_failures: 1 };

function reasons(plan, summary) {
  const flags = [];
  if (plan.min_prs && summary.pull_requests >= plan.min_prs) flags.push(`Open PRs: ${summary.pull_requests}`);
  if (plan.min_failures && summary.failed_workflows >= plan.min_failures) flags.push(`Failing workflows: ${summary.failed_workflows}`);
  return flags.join(", ");
}

export async function runWatches({ repositories, read, call, refresh, previous }) {
  const table = "github_watch";
  const plans = await read(table);
  const save = (key, set) => call("write_table", { table, columns: watchColumns, rows: [{ key, set }] });
  const errors = [];
  for (const key of repositories) {
    const plan = plans.get(key);
    if (!plan) {
      await call("write_table", { table, columns: watchColumns, rows: [{ key, set: {}, on_insert: defaults }] });
      continue;
    }
    if (plan.enabled !== true) {
      if (plan.next_due || plan.attention || plan.error) await save(key, { next_due: "", attention: "", error: "" });
      continue;
    }
    const { every_hours, min_prs, min_failures } = plan;
    const next = (summary) => new Date((Math.floor(Date.parse(summary.observed_at) / hour) + every_hours) * hour);
    let summary = previous.get(key);
    if (![every_hours, min_prs, min_failures].every(Number.isSafeInteger) || every_hours < 1 ||
        min_prs < 0 || min_failures < 0 || !Number.isFinite(new Date(Date.now() + every_hours * hour).getTime())) {
      await save(key, { error: "Use positive whole hours and nonnegative whole thresholds." });
      errors.push(key);
      continue;
    }
    // An hourly tick may drift by seconds. Use the hour of the last successful
    // import, including a manual refresh or one saved just before a crash.
    if (!summary || summary.failed_workflows === undefined || !(next(summary).getTime() > Date.now())) {
      try {
        summary = await refresh(key);
      } catch {
        await save(key, { error: "Collection failed. Retrying on the next tick." });
        errors.push(key);
        continue;
      }
    }
    const result = {
      last_success: summary.observed_at, next_due: next(summary).toISOString(),
      attention: reasons(plan, summary), error: "",
    };
    if (Object.entries(result).some(([field, value]) => plan[field] !== value)) await save(key, result);
  }
  await save("worker", { last_pass: new Date().toISOString() });
  if (errors.length) throw new Error("Check github_watch for " + errors.join(", "));
}
