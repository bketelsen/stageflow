import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export const screenshotInstructions = `When the specification asks for screenshots on the PR, capture and inspect them.
Save only the intended PR images as PNG files with simple names in $STAGEFLOW_STAGE_ARTIFACTS_DIR/screenshots/.
From that folder run sha256sum *.png > ../pr-screenshots.sha256 and declare pr-screenshots.sha256 in envelope.artifacts.
Do not commit generated evidence. The publisher uploads those images and writes the GitHub links.`;

export const reviewInstructions = `Request changes only for work the implementer can do in scope, such as fixing an actual
regression or capturing missing evidence. Uploads, links, PR text and other GitHub actions belong
to the publisher. Never request a correction for those. Approve sound code with adequate local
evidence even if no link exists yet. If a blocker requires the operator, use needs_scope.
When task input identifies an implementation run, inspect its evidence under
$STAGEFLOW_RUN_WORKSPACE/../<implementation_run>/stages/implement/attempts/<attempt>/artifacts/.
For requested screenshots check the manifest and PNGs are appropriate for the target repository.
If captures exist but need packaging, stage them in your review artifacts using the same format
(screenshots/*.png and a declared pr-screenshots.sha256). Never upload from a stage.
You can supply a concise, public-ready PR explanation by declaring pr-summary.md in your review
artifacts. Include findings, checks and limitations. Omit private paths and attachment placeholders.`;

export function reviewContext(work, id, previousReview) {
  return {
    implementation_run: id, attempt: work.attempt,
    ...(previousReview && {
      previous_review: previousReview,
      publication: `The operator requests independent re-review of this exact commit for screenshot publication.
${reviewInstructions}
If the original captures are archived, inspect them and stage the relevant PNGs as review artifacts.
Use the existing captures, without editing the checkout. Supply pr-summary.md with the results.
${screenshotInstructions}`,
    }),
  };
}

function declared(result, name) {
  const file = `stages/${result.stage}/attempts/${result.attempt}/artifacts/${name}`;
  if (result.envelope.artifacts?.includes(file)) return { run: result.runId, file };
}

export function evidenceFor(work, review, required = false) {
  const manifest = declared(review, "pr-screenshots.sha256") ?? declared(work, "pr-screenshots.sha256");
  const summary = declared(review, "pr-summary.md");
  if (required && !manifest) throw Error("Review did not identify the requested screenshots. Inspect the review artifacts.");
  return { manifest, summary };
}

export async function publishEvidence({ evidence, read, git, cwd, remote, repo, candidate }) {
  if (!evidence) return "";
  const parts = [];
  if (evidence.summary) {
    const summary = (await read(evidence.summary)).toString("utf8").trim();
    if (summary.length > 32_000) throw Error("Shorten the PR summary.");
    parts.push(summary);
  }
  if (!evidence.manifest) return parts.join("\n\n");

  const { run, file } = evidence.manifest;
  const manifest = (await read({ run, file })).toString("utf8").trim();
  const imageDir = file.slice(0, file.lastIndexOf("/")) + "/screenshots/";
  const names = new Set();
  let size = 0;
  for (const line of manifest.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64}) [ *]([a-zA-Z0-9_][a-zA-Z0-9_.-]*\.png)$/.exec(line);
    if (!match || names.has(match[2])) throw Error("Expected distinct PNG checksums in pr-screenshots.sha256.");
    const [, hash, name] = match;
    const bytes = await read({ run, file: imageDir + name });
    size += bytes.length;
    if (size > 100 * 1024 * 1024) throw Error("Screenshot set exceeds 100 MiB.");
    if (bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" || createHash("sha256").update(bytes).digest("hex") !== hash) {
      throw Error("Screenshot missing or changed since capture.");
    }
    names.add(name);
    await writeFile(join(cwd, "image"), bytes);
    const blob = await git("hash-object", "-w", "image");
    await git("update-index", "--add", "--cacheinfo", "100644," + blob + "," + name);
  }
  // The orphan tree contains only images. A stable ref makes interrupted pushes safe to repeat.
  const tree = await git("write-tree");
  const ref = "refs/heads/frosty-evidence/" + candidate;
  const tip = async () => (await git("ls-remote", "--refs", remote, ref)).split("\t")[0];
  let commit = await tip();
  if (!commit) {
    commit = await git("-c", "user.name=Frosty", "-c", "user.email=frosty@localhost",
      "commit-tree", tree, "-m", "PR screenshots for " + candidate + " [skip ci]");
    await git("push", "--force-with-lease=" + ref + ":", remote, commit + ":" + ref);
    if (await tip() !== commit) throw Error("Screenshot branch changed.");
  } else {
    await git("fetch", "--quiet", "--no-tags", remote, ref);
    if (await git("rev-parse", "FETCH_HEAD") !== commit || await git("rev-parse", "FETCH_HEAD^{tree}") !== tree) throw Error("Existing screenshot evidence differs.");
  }
  const root = "https://github.com/" + repo;
  parts.push(`### [All ${names.size} screenshot${names.size === 1 ? "" : "s"}](${root}/tree/${commit})`);
  for (const name of [...names].sort().slice(0, 4)) {
    parts.push(`[![${name}](${root}/blob/${commit}/${name}?raw=true)](${root}/blob/${commit}/${name})`);
  }
  return parts.join("\n\n");
}
