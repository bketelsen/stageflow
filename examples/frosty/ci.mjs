import { setTimeout as delay } from "node:timers/promises";

async function checks(gh, required) {
  try {
    const result = await gh("checks", "--json", "name,bucket", ...(required ? ["--required"] : []));
    return JSON.parse(result);
  } catch (error) {
    if (/^no (required )?checks reported/i.test(error.stderr?.trim())) return [];
    throw error;
  }
}

export async function readyAfterCi({ pr, gh, reload, pause = delay }) {
  if (!pr.draft) return pr;
  console.error("Waiting for CI on " + pr.html_url);
  let empty = 0;
  while (pr.draft) {
    const required = await checks(gh, true);
    const jobs = required.length ? required : await checks(gh, false);
    const failed = jobs.filter(job => ["fail", "cancel"].includes(job.bucket));
    if (failed.length) throw new Error("CI did not pass: " + failed.map(job => job.name).join(", "));
    if (jobs.some(job => job.bucket === "pass") && jobs.every(job => ["pass", "skipping"].includes(job.bucket))) {
      const current = await reload();
      if (!current.draft) return current;
      await gh("ready");
      const ready = await reload();
      if (ready.draft) throw new Error("PR is still a draft. Check " + ready.html_url);
      return ready;
    }
    empty = jobs.some(job => job.bucket !== "skipping") ? 0 : empty + 1;
    if (empty >= 9) throw new Error("No active checks reported. The PR remains a draft. Retry when CI starts.");
    await pause(15_000);
    pr = await reload();
  }
  return pr;
}
