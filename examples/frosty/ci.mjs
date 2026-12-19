import { setTimeout as delay } from "node:timers/promises";

async function requiredChecks(api, { repo, ref }) {
  const branch = encodeURIComponent(ref);
  const root = "repos/" + repo.full_name;
  const info = await api(root + "/branches/" + branch);
  const classic = info.protection?.required_status_checks;
  const names = new Set(classic?.contexts);
  for (const check of classic?.checks ?? []) names.add(check.context);
  const rules = await api(root + "/rules/branches/" + branch);
  for (const rule of rules) {
    if (rule.type !== "required_status_checks") continue;
    for (const check of rule.parameters.required_status_checks) names.add(check.context);
  }
  return names;
}

async function checks(gh) {
  try {
    return JSON.parse(await gh("checks", "--json", "name,bucket,event"));
  } catch (error) {
    if (/^no checks reported/i.test(error.stderr?.trim())) return [];
    throw error;
  }
}

export async function readyAfterCi({ pr, api, gh, reload, checkBase, update = false, pause = delay, now = Date.now, timeoutMs = 45 * 60_000 }) {
  if (!pr.draft && !update) return pr;
  console.error("Waiting for CI on " + pr.html_url);
  const start = now();
  const remaining = () => {
    const ms = start + timeoutMs - now();
    if (ms <= 0) throw new Error("Timed out waiting for CI on " + pr.html_url);
    return ms;
  };
  const required = await requiredChecks(api, pr.base);
  let lastStatus;
  while (pr.draft || update) {
    remaining();
    const reported = await checks(gh);
    // Actions reports push and PR jobs with the same name. External apps may have no event.
    const jobs = reported.filter(job => (!job.event || job.event === "pull_request") &&
      (!required.size || required.has(job.name)));
    const passed = new Set(jobs.filter(job => job.bucket === "pass").map(job => job.name));
    const missing = [...required].filter(name => !passed.has(name));
    const failed = jobs.filter(job => ["fail", "cancel"].includes(job.bucket));
    if (failed.length) throw new Error("CI did not pass: " + failed.map(job => job.name).join(", ") + " on " + pr.html_url);
    const registered = jobs.some(job => job.event === "pull_request") || now() - start >= 60_000;
    if (registered && passed.size && !missing.length && jobs.every(job => ["pass", "skipping"].includes(job.bucket))) {
      await checkBase();
      const current = await reload();
      if (!current.draft) return current;
      remaining();
      await gh("ready");
      const ready = await reload();
      if (ready.draft) throw new Error("PR is still a draft. Check " + ready.html_url);
      return ready;
    }
    if (!jobs.some(job => job.bucket !== "skipping") && now() - start >= 120_000) {
      throw new Error("No active checks reported for " + pr.html_url + ". Retry when PR CI starts.");
    }
    const status = missing.length ? "Awaiting " + missing.join(", ") : "Waiting for pull request checks";
    if (status !== lastStatus) console.error(status);
    lastStatus = status;
    await pause(Math.min(15_000, remaining()));
    pr = await reload();
  }
  return pr;
}
