# Share Frosty between projects

This walkthrough moves a working agent and the current shape of its findings table into another project. You can also [include your customized live overview](#share-a-customized-overview). Start with a fresh project. The script creates Frosty with both the agent and public web chat disabled. Enabling Frosty leaves web chat off. The destination operator chooses a model and decides whether to share a chat link.

If you installed an earlier version, check Web chat in the agent settings. Turn it off there if you want a private installation. Updating the example leaves existing agents unchanged.

Run the commands from a Stageflow checkout with dependencies installed. Point `STAGEFLOW_URL` at a running Host that supports `read_table` with `limit: 0` (default `http://127.0.0.1:3847`). If the Host requires a control token, supply it through `STAGEFLOW_CONTROL_TOKEN`. Use two distinct writable project roots registered on that Host. The paths must make sense on the Host.

## Start with a working Frosty

If you already have Frosty and a findings table, skip to the export. Otherwise set `SOURCE` and `TARGET` to the absolute paths of two fresh registered Git projects. Set `MODEL` to a connected model ID, such as the one you use for other agents.

```bash
work=$(mktemp -d)
node examples/frosty/share.mjs sample "$work/starter"
node examples/frosty/share.mjs inspect "$work/starter"
node examples/frosty/share.mjs install "$work/starter" "$SOURCE" "$MODEL"
```

In the console, select the source project, review Frosty and enable it. Send these two messages in the same conversation.

1. “Track flaky-test failures in demo/alpha (log 17) and demo/beta (log 23). Publish the backlog.”
2. “Defer Alpha until the next release because we’re waiting for the new runner. Update the report.”

## Give Frosty portfolio context

The [portfolio roadmap](../../docs/agents/frosty-roadmap.md) describes how inventory, discovery and delivery fit together. The starter can use portfolio tables when present. For an existing Frosty, copy the opening portfolio paragraphs from [the starter instructions](../../tests/fixtures/agents/frosty.agent.yaml) into that agent, preserving local choices.

The optional importer reads a local SQLite snapshot of the original Frostyard OpenBot tables. It sends selected rows to the Host using the same settings as above. Keep the database, relationship notes and imported project private. Reading a row in chat can send its contents to the configured model provider.

If you have a trusted SQL export, restore it into a new local database first. Only run SQL you trust. Use a fresh directory outside the checkout.

```bash
work=$(mktemp -d)
sqlite3 -bail "$work/portfolio.db" < "$EXPORT/schema.sql"
sqlite3 -bail "$work/portfolio.db" < "$EXPORT/data.sql"
node examples/frosty/portfolio.mjs "$SOURCE" "$work/portfolio.db" "$LINKS"
```

Omit `"$LINKS"` to start with an empty relationships table. The optional file is a JSON array of directed links interpreted from source evidence. Use the repository spelling in the inventory. For example, if the snapshot contains these two repositories, a link might look like this.

```json
[
  {
    "from_repo": "demo/setup",
    "relation": "installs images from",
    "to_repo": "demo/image",
    "status": "inferred",
    "source": "Installer design notes, section 2. Confirm which image variants are supported."
  }
]
```

| Project table | Source and lookup |
| --- | --- |
| `repositories` | `frostyard_repositories` by full repo name. The row key is lowercase. The repo column retains original spelling. |
| `groups`, `memberships` | `frostyard_groups` and `frostyard_group_memberships`. Match group name and repo. A repo can belong to several groups. |
| `relationships` | Direct links with source and status. Check both ends when assessing impact. |
| `knowledge` | `frostyard_knowledge` with type, status, rationale, provenance, dates and review context. References use `openbot-<id>`. |
| `knowledge_scope` | `frostyard_knowledge_scope` maps a ref to a repository, group or organization (`*`). Notes with no scope stay unscoped. |

Use one source inventory per project. The importer inserts missing keys only. A rerun keeps local edits, adds missing rows and never removes old ones. Writes commit per batch, so an interrupted import can be repeated. Use chat to reconcile changed facts. The importer leaves watches, jobs, approvals and delivery settings alone. Membership, priority and historical policies inform suggestions without restricting execution.

Try a fresh conversation. Ask “If we change how images are built, what else might be affected? Separate evidence from assumptions.” Then ask which goals are agreed, which questions remain open and why. Check that Frosty cites the relevant records.

## Read public Frostyard activity

From the checkout, use the same Host settings and project as above. Pass one or more short repository names. This command runs once, with no model calls.

```bash
node examples/frosty/github.mjs "$SOURCE" snosi firn chairlift
```

Ask Frosty “Which projects have open pull requests? Link them. Which recent runs failed or were cancelled? Include the observation time.” Existing installations can copy the GitHub paragraph from the [starter instructions](../../tests/fixtures/agents/frosty.agent.yaml) into their agent.

The script makes three anonymous GitHub GETs per repository. It collects repository metadata, up to 100 most recently updated open issues and PRs combined, and up to ten recent Actions runs filtered by the repository’s default branch. The counts cover runs, including repeat workflows. They do not summarize checks for each PR. No GitHub credentials, checkout, agent tools or schedule are needed for collection. GitHub rate limits apply.

Frosty can patch project tables and publish reports. The shared tables contain identifiers, links, GitHub statuses, the default branch and keyword hints. They exclude contributor prose, comments, logs, workflow names and fork branch names. Full issue text is [optional](#read-issue-titles-and-bodies).

Run one import at a time per project. Each successful repository gets one write to the project’s `github` table. The importer leaves `findings` alone. If GitHub fails, that repository keeps its previous snapshot and the command stops. Earlier repositories may already have updated. Rerun with the remaining names.

- Read `github` with `where: {kind: repository}` for each repository’s latest `observed_at`, counts and `snapshot`. Counts describe the fetched pages. `more_open` and `more_runs` indicate further pages.
- Filter by that `snapshot` for current details. Follow `next_key` until absent. A run records the branch filter, commit and conclusion or current status. It does not establish whether a PR is ready to merge.
- Use the `ref` field and `url` to identify an item. Each repository uses one summary row and reuses up to 110 detail slots. Slots left over from a longer page become empty `stale` rows. Never use a slot key as a finding key. Disappearance from a page does not establish closure. A report bound to the table sees only its first page, so check for partial results.

## Set up a daily review

Keep a local JSON file outside the project. Choose the exact repositories, base branches, checks and visibility yourself. For example, save this as `targets.json` and set `TARGETS` to its absolute path.

```json
[
  {"repo": "frostyard/snosi", "branch": "main", "check": "make verify"},
  {"repo": "example/internal", "branch": "stable", "check": "npm test", "private": true}
]
```

```bash
node examples/frosty/share.mjs onboard "$TARGETS" "$SOURCE"
node examples/frosty/share.mjs daily "$SOURCE"
node examples/frosty/github.mjs --due "$SOURCE" --targets "$TARGETS"
```

Onboarding enables new watches hourly. It preserves existing watch settings, including pauses, and records branch and check in `delivery_targets`. Changing either clears previous baseline evidence. Removing a target stops credentialed collection on the next pass. With [public watches](#ask-frosty-to-watch-repositories) enabled, pause its watch too or the worker will keep trying anonymously. Neither the table nor the dashboard authorizes execution. Keep secrets out of checks.

With `--targets`, supply `FROSTY_GITHUB_TOKEN` to the collector for private repositories or higher API limits. Prefer read access to metadata, issues and Actions for just those repositories. The collector checks the repository name and visibility before fetching issues. It sends this token only to GitHub. Shared project tables contain activity metadata for private repositories too. Adding `--screen-issues` immediately after `--due` sends **private as well as public** issue titles and bodies to Jev. Get permission first and follow the reader setup below. Use this same command in the [hourly timer](#ask-frosty-to-watch-repositories).

Open **Frosty · Daily review** under Artifacts. The ten table views refresh on opening and every minute while visible. They label partial pages. Filter watches by attention or show all. Actions open editable drafts in a new Frosty conversation in this project. Review the message before sending. Ask what fits this week, which evidence is missing or which checks need attention. Only the operator adopts proposals.

`daily` creates missing tables and attaches ten display functions with no grants or chat tools. Rerun after an interruption. Review local differences before using `daily "$SOURCE" --replace` to replace the view. Local function conflicts require reconciliation. Delivery requests and pull request reviews show their keys, progress, errors and results. **Check queues** asks Frosty what needs attention. **Withdraw a batch** opens a conversation to choose a request key. The drafts card shows model choices when recorded. The history card reads operator receipts from `delivery_history` keyed by approval, with string fields `draft`, `repo`, `coder`, `reviewer`, `status`, `url`, `reviewed_commit`, `run_id`, `error` and `updated_at`. The standalone delivery and publish commands below leave recording these receipts to the operator. An empty history only means no receipts are recorded.

## Read issue titles and bodies

Choose a registered project outside Stageflow home. The default workspace is protected from file grants. Run the collector beside the Host as the same OS user with the same absolute project path. Reserve `.sf-private/issues/` for disposable cache files. Exclude it from Git and sharing before the first import. Other processes with workspace access can see the cache.

**Upgrading from the original issue reader** — Pause the collector, move the old `.frosty-issues` outside the project, exclude `/.sf-private/` in Git and upgrade the Host. Rerun `readers` to migrate the original unchanged functions and attachments. It retains the local models and enablement. Review conflicts locally. Collect once without `--due` to populate the new cache. Confirm both readers in fresh conversations before retiring the old cache and resuming the timer.

1. Review the [reader](read_issue.function.yaml), the [research agent](frosty_research.agent.yaml) and the issue instructions in the [starter](../../tests/fixtures/agents/frosty.agent.yaml). Update older Frosty instructions, removing any claim that titles are unavailable.
2. Run `node examples/frosty/share.mjs readers "$SOURCE"` once. It creates two functions from the same source with different read paths, creates a disabled Frosty Research using Frosty's local model and attaches only `read_issue` to Frosty. These are separate saves. Retry an interrupted install to reuse matching resources. A conflicting local definition needs review. Enable Frosty Research in the console. Keep public chat off.
3. Supply `TYPESAFE_API_KEY` to the collector through the environment. Run `node examples/frosty/github.mjs --screen-issues "$SOURCE" snosi firn chairlift`. For ongoing collection insert `--screen-issues` after `--due` in the worker. The default collector never calls Jev and removes prior local issue text on refresh.
4. In a fresh chat, ask Frosty to read a specific issue, compare its claims to the portfolio and suggest a first check. Use Frosty Research for flagged or unavailable verdicts. Bring your conclusions back in your own words.

Screening sends a sampled issue’s full title and body together to TypeSafe Jev. The collector reuses a cleared or flagged verdict while the issue ref, title, body, model, question and threshold match the previous pass. Unclassified issues get another chance on the next refresh. It sends no portfolio, conversation, token for the Host or other project data. API charges may apply. The collector skips PRs. It stores the screening label on the issue row. Both readers match the row's slot, issue ref and snapshot to the cache. A refresh interrupted between file and table writes can make a page unavailable until the next import.

- **Cleared** requires Jev's explicit cleared choice with at least 0.70 confidence. Only these issues enter Frosty's read directory.
- **Flagged** or **unclassified** text stays in the Research directory. Research can read all sampled issues and project tables. It has no tool for writes, publication, networking or delivery. A missing key, ambiguous answer, request failure, timeout or input over 24,000 serialized characters leaves the issue unclassified. Each repository gets up to 30 seconds of screening, with ten seconds per request.
- Each page carries a warning and XML-escaped title and body inside `<untrusted_external_text>`. The model can still be misled. A false clearance exposes an agent with write tools to that text. Verify important conclusions against the source. Revoking access or changing a verdict cannot erase earlier chat history. Start a fresh chat when context changes.

## Ask what to investigate this week

Ask “Given our goals and what’s happening across the repositories, what should we investigate this week?” The [starter](../../tests/fixtures/agents/frosty.agent.yaml) asks Frosty to propose one concrete check, cite current evidence, explain which goal and repositories it touches, and state what remains uncertain. Existing agents can copy the weekly investigation paragraph into their instructions.

The regular GitHub import extracts two clues from each issue and PR title without saving the title in the table. `mentions` lists up to five other repository names (full owner/name across owners) found in the project inventory. `topics` uses a small fixed vocabulary in [github.mjs](github.mjs). Matching ignores case and treats punctuation as word breaks. A match can be coincidental. Confirm the issue and check recorded relationships before drawing conclusions. A fresh import picks up newly added inventory names. No additional GitHub requests or watch permissions are needed.

Recommendations are read-only. Ask Frosty to defer a specific issue with a reason and revisit condition. In a new chat ask the same planning question. Frosty consults `findings` by stable issue ref, link or problem key, even if the issue changes position in the GitHub page. A deferred item can warrant a reminder when the condition is met. Only the operator changes its disposition.

The agent weighs evidence in conversation. It can miss a relationship, especially when a title lacks useful keywords or a repository has no recent observations. An absence of signals is not a clean bill of health. The portfolio guides recommendations without changing dispatch, approvals or repository access.

## Plan by outcome

After a recommendation, ask “Propose a milestone for this issue. Which existing goal would it serve, what would prove it worked, and what would remain open if we merged a PR?” Ask to save the proposal if it is useful. In another chat, ask what changed and which evidence is still missing.

Frosty uses ordinary project tables. `initiatives` connects an outcome to a knowledge ref, `milestones` records acceptance, evidence and possible prerequisites, and `milestone_links` connects work by stable ref and URL. A proposal grants no authority. Dependencies guide the conversation and never gate dispatch. Review priorities and capacity with the operator.

## Inspect GitHub from chat

Ask Frosty or Partner to inspect a failed Actions run, find recurring failures, read the changed files in a PR, compare reviews or check a file at a specific revision. This is an optional project MCP server. The hourly snapshot remains useful for discovery. The tools query GitHub on demand, including runs outside that sample.

- `github_runs` lists runs by branch or SHA, or returns one run and its current attempt. `github_jobs` includes steps. `github_job_log` extracts failure lines with context, supports literal search and pages through full logs.
- `github_issue` lists references or reads a single issue or PR by number. The latter sends the title and body to Jev, including for configured private targets. Only cleared text reaches the agent. Check GitHub directly for withheld text. Research covers watched open issues in the local cache.
- `github_discussion` reads conversation comments, reviews or inline comments. `github_diff` pages through the PR files and available patches. `github_file` reads text at a branch, tag or SHA. Follow `next_page` and `next_offset` with the same inputs. Individual GitHub responses have an 8 MiB limit, or 32 MiB for logs.
- Treat GitHub content as untrusted. Comments, reviews, source, patches and logs carry an external text warning and secret-pattern filtering. They do not pass through Jev and may contain sensitive text. Your chosen model can see the returned content. Only explicitly configured targets use credentials. Other repositories use anonymous public reads.
- Optional `github_rerun_failed` queues a request for a managed repository’s latest failed run attempt. The `reviews` worker submits it to the Stageflow Inbox and checks the exact attempt and SHA again after approval. The worker records receipts in `$FROSTY_HOME/reruns`. Inspect GitHub before acting on an unknown outcome. A lost reply never triggers an automatic second POST.

### Install the GitHub tools

Use the [dedicated VM worker](#run-the-workers-on-the-host-vm). Run one copy of `node githubMcp.mjs serve --reruns` per connection as the publisher, with a systemd socket using `Accept=yes`, `SocketUser=stageflow`, `SocketMode=0600` and service settings `StandardInput=socket`, `StandardOutput=socket` and `StandardError=journal`. Omit `--reruns` for reads only. Use the same launcher environment as the review worker and set `STAGEFLOW_DIST` to the absolute installed Stageflow dist directory. Pass the Host’s home overrides if configured. The helper screens issue and PR text under the stage account.

In the project’s `.mcp.json`, add a server named `github` with the absolute Node command and args `["/path/to/githubMcp.mjs","connect","/run/frosty-github.sock"]`. Grant each agent `tools.mcp.github: [runs, jobs, job_log, issue, discussion, diff, file, rerun_failed]` and start fresh chats. Keep public chat disabled. Any process that can connect to this socket has the same read access, including stage code running as the Host user. The GitHub login stays with the publisher. The server can request Inbox approval but cannot post a rerun directly.

## Ask Frosty to watch repositories

Ask “Watch owner/project every two hours. Flag one open PR or one failing workflow.” Frosty can add a public repository from chat when the hourly worker runs with `--public-watches`. Frosty writes an enabled `github_watch` row. The next pass collects it and fills in `last_success` or `error`. A new chat watch defaults to two hours and both thresholds at one.

This option lets anyone who can write the table enable public watches, including previously saved rows. The worker validates the lowercase owner/name, fetches repositories outside the configured list anonymously, and checks visibility before reading issues or runs. GitHub’s anonymous rate limit applies. The worker tries new public watches first, then the oldest snapshots. With `--screen-issues`, Jev also screens the new repositories. Only configured targets can use the collector’s GitHub token. Watching a project creates no clone, PR review or delivery access. Pause extra watches before disabling public watches to keep dashboard coverage accurate.

1. Enable Frosty using the updated starter instructions. Existing installations can copy the watch paragraph from [the fixture](../../tests/fixtures/agents/frosty.agent.yaml). At the start of each pass the worker checks that Frosty is enabled and holds both table grants. Ask-first can remain on for either tool. The Host checks approvals when Frosty edits a watch in chat. The worker uses the operator’s Host connection for its own reads and writes.
2. Run the command below once. Listed repositories start paused if missing. With `--public-watches` you can omit the initial names, or use `--targets "$TARGETS"` in their place. Put `--screen-issues` after `--public-watches` for issue screening. Omit `--public-watches` to restrict collection to the supplied list. The worker publishes its current mode in `github_watch` on the `worker` row as `public_watches`.
3. Ask “Watch frostyard/chairlift every six hours. Flag two or more open PRs or at least one failed run.” Run the same command again, then ask “Read github_watch. What needs attention, and when did it last succeed?”
4. To automate, run that command hourly with your scheduler. Use the same checkout, Host URL and local control-token environment. Keep one worker per project. A Linux example follows.

```bash
node examples/frosty/github.mjs --due --public-watches "$SOURCE" chairlift firn snosi
```

Example systemd user units in `~/.config/systemd/user/`. Substitute absolute paths. Point the optional environment file at a private file containing your Host settings, outside the checkout.

```ini
# frosty-watch.service
[Unit]
Description=Check Frostyard watches

[Service]
Type=oneshot
WorkingDirectory=/path/to/stageflow
EnvironmentFile=-%h/.config/frosty-watch.env
ExecStart=/path/to/node examples/frosty/github.mjs --due --public-watches /path/to/project chairlift firn snosi
```

```ini
# frosty-watch.timer
[Unit]
Description=Check which Frostyard repositories are due

[Timer]
OnCalendar=hourly
Persistent=true

[Install]
WantedBy=timers.target
```

Run `systemctl --user daemon-reload` and `systemctl --user enable --now frosty-watch.timer`. Check `journalctl --user -u frosty-watch.service`. Stop future checks with `systemctl --user disable --now frosty-watch.timer`. A user timer needs the user manager running. A saved plan alone never starts a timer.

- `github_watch` uses lowercase `owner/repo` keys. Change `enabled`, `every_hours` (whole hours), `min_prs` or `min_failures` in chat. Zero disables that condition. Within the ten sampled runs, `min_failures` counts workflows whose most recent completed run by run number concluded `failure`. A newer success clears an older failure for that workflow. A different workflow going green cannot clear it.
- On each pass the worker re-evaluates thresholds against the most recent successful import. A manual import also counts. The next check is due on the UTC hour, measured from the hour of that import. A missed interval catches up once. After a crash, the saved repository row determines whether another fetch is due.
- Read `last_pass` on the `worker` row to see when the most recent pass finished, even with all watches paused or a repository error. A disabled agent skips the pass and logs why. A stale timestamp can also mean the Host was unreachable. Check the journal before assuming the timer stopped.
- Read `last_success`, `next_due`, `attention` and `error` together. On fetch failure the old snapshot remains, other repositories continue and the process exits unsuccessfully. The next tick retries. If the Host itself is unavailable, check the service log. Ask Frosty to pause a watch to stop future checks. The worker never changes `findings`.

## Review an existing PR

“Can you have someone review demo#54?” starts a private review of an open PR in the operator roster. No new implementation, approval prompt or GitHub write is involved. Ask for a focus such as “check the public wrapper and error paths.” An opinion in the report has no effect on GitHub approvals. Ask for changes separately through [delivery](#dispatch-a-batch-from-chat).

1. Configure the [operator](#configure-the-operator), install the current Frosty instructions and give Frosty `tables` and `runs.read`. Set `prReviewer` in `operator.json` to a key in the local `models` map. It defaults to `reviewer`. Optional per-request overrides accept aliases or their configured full ids.
2. Run `frosty reviews` once to initialize `pr_reviews`, then run it every 15 seconds in a separate user timer. Use the same worker account as dispatch. Allow the command to run until each review finishes. It has its own lock. When the worker is offline, requests stay queued.
3. The worker uses [frosty-pr-review.pipeline.yaml](frosty-pr-review.pipeline.yaml) with the local model filled in. To expose and customize it under **Pipelines**, save this YAML with a top-level model in the project's pipeline catalog and set `reviewPipeline` to the catalog-relative path in `operator.json`. Keep the inline `review` stage, its verdict contract and the `reviewed` commit check. The worker supplies a checkout and a task containing the PR number, repository, merge base, head and optional focus. Model overrides use an inline copy.
4. Follow the run from **Pipeline runs** or ask Frosty for its result. An open PR with the same head, branch and merge base at completion is `finished`. A changed diff, retarget or closed PR is `outdated`. If GitHub cannot confirm the current state, the result is `unconfirmed`. Check the head again before acting on an old review.

The worker fetches the PR ref (including forks) and its current target branch as the worker account. Only Git objects missing from the VM clone cross to a fresh checkout under `.frosty-review-*/`. Ignore these directories in the project’s Git configuration. Set `cleanReviewCheckouts` to true in `operator.json` to remove new temporary review checkouts after recording the verdict. The worker keeps changed checkouts, runs and receipts. This option leaves delivery checkouts alone. They contain repository data, including private code when reviewing a private repository. The selected model can see that code. Review is static by instruction. The VM account has the usual stage tools and filesystem access. The final check confirms the tracked tree and head. Keep GitHub credentials private to the worker account.

For each explicit request Frosty writes a new `pr_reviews` key with `repo`, numeric `number`, optional `focus` and `reviewer`, and `status` set to `requested`. Keep inputs stable. Use a new key for corrections. The worker records the reviewed ref, hashes, model, run id, verdict and summary. On restart it follows the saved run. If a start was interrupted before its id was saved, inspect Runs first. A pending request is no reason to submit a duplicate. Follow the original key using [wait_while](../../docs/mcp.md#table-tools), then `wait_run`.

### Delegate other assignments

#### Build and run pipelines

For a trusted private project, run `node examples/frosty/share.mjs orchestrate PROJECT [PARTNER_MODEL]` from this checkout. Supply a configured model to create and enable a missing Partner. The command adds Partner to Frosty and gives both agents catalog discovery, authoring, function editing and testing, run control and cleanup (including deletion), gate inspection, triggers, files and shell. Shell commands still ask first. Disable web chat on both agents before opting in. Review local instructions and use this only where both agents can be trusted to run code.

Existing models, grants, enablement, approvals and session limits stay local. New permissions take effect in new sessions. A persistent Frosty session that already has these grants and delegates to Partner can keep going. Each delegation picks up Partner's current revision. Select **Always on** and use **Continue session** or bookmark the session for one ongoing conversation.

Include the directories you use in the project's `stageflow.yaml`, for example `catalog: { pipelines: [pipelines], tasks: [tasks], triggers: [triggers] }`. Try “Have Partner build a two-stage briefing and fact-check pipeline. Validate it, run it on this paragraph and show me both stages. Save a weekly trigger but leave it disabled.” One-off tasks can run inline. Ask for status, evidence, fixes, retries or cancellation by run ID. Ordinary runs need no delivery request. For repository deliveries keep using the dispatch worker, exact plan approval, independent review and human merge.

#### Other delegation options

Create [Frosty Partner](frosty_partner.agent.yaml) in the same project, choose a local model, enable it and add `sub_agents: [frosty_partner]` to Frosty. Start a new chat. Try “Have your partner compare the run evidence with the milestone, read only” or “Delegate drafting those two specs and show me what was saved.” The [sub-agent](../../docs/agent-runtime.md#sub-agents) uses its own grants. It can work with tables, runs and reports. Give both agents the individual `get_artifact` tool to inspect reports. Choose relevant project tables for each question. Ask Partner for a draft when Frosty will own the final report. For cached issue evidence, copy Frosty’s `read_issue` attachment with only its cleared directory grant to Partner after installing the readers. Pass issue URLs, snapshot and slot when delegating. Both can also use the live GitHub tools above. Table access includes the request queues. Keep the separate Research agent for issues that need isolated reading.

## Dispatch a batch from chat

Ask Frosty to draft independent changes, one short space-free key per PR. Include the desired outcome, scope and acceptance evidence. Try “Submit these two tasks as a rehearsal. Use flash for the first and keep the default reviewer.” A draft alone never starts a delivery. When you're ready to publish, request a **new** batch in draft-pr mode.

1. Frosty saves the complete specs, owner/name and per-task model choices in `delivery_specs`. It places space-separated keys in one `delivery_requests` row with a new key, `mode` set to `dry-run` or `draft-pr`, and `status` set to `requested`.
2. The [operator worker](operator.mjs) refreshes each source from the configured GitHub branch. It sends a preview to the Stageflow **Inbox**. Review every spec, base commit, check, model, review model, publication target and pipeline hash. Deny a wrong plan and ask for a new request. The [external approval API](../../docs/agent-api.md#sessions-and-approvals) records the decision. Changing a table cannot approve work.
3. Approval lets the worker dispatch the exact batch. It checks each unstarted task against its exact plan as its turn arrives. A changed plan gets a separate history entry. Ask Frosty to submit only the changed task for fresh approval. One worker runs tasks serially. Each starts at the previewed base. Split dependent work into later batches. Follow Runs and answer questions in the Inbox. A failure on one task leaves the others free to proceed. Read `delivery_history` or refresh the daily view for receipts.
4. Dry runs stop after independent review. Publication uses the [trusted publisher](#hand-a-reviewed-commit-to-the-draft-pr-publisher). Check the privileges of workflows triggered by pushes, PR creation and ready-for-review. Review the current diff and CI before merging. Humans merge.

**Stopping work.** Ask Frosty to withdraw a specific request. It sets the boolean `withdraw` flag on that key. The worker closes a pending Inbox request without making an operator decision. If a task has started, it can finish through publication. The worker stops before the next task. Wait for the worker to confirm the outcome. A withdrawn key stays closed, even on retry. Use a new key to resume the remaining work.

**Recovering work.** For temporary errors, ask Frosty to retry the same request. A failed PR check leaves the PR link and a reason in the history card. After a fix or rerun, retry follows the approved handoff, even if the draft or local checkout has since changed. The publisher verifies the original approvals and Host evidence again. An updated draft requires a new request. Check Runs for implementation and review evidence.

Upgrade the Host before updating the worker and daily view. The dashboard needs ten live bindings and the worker uses the external approval withdrawal route.

### Configure the operator

Use a trusted Linux account with Node 24, Git, gh and flock. It can run on a separate workstation with Incus access to the Host VM or [on the Host VM itself](#run-the-workers-on-the-host-vm). Configure Git and gh for the publisher on that account. Use the same version of the examples and dependencies for both accounts. Install the [daily view](#set-up-a-daily-review) first. Keep the operator folder private, outside source control. Set `FROSTY_HOME` to that path (default `~/.local/share/frosty`). Put the local roster in `targets.json` and connection settings in `operator.json`. Here is a sample configuration.

```json
{
  "base": "https://host.example.org", "localUrl": "http://127.0.0.1:3847",
  "vm": "stageflow-vm", "user": "stageflow", "project": "/srv/project",
  "tokenFile": "/var/lib/stageflow/control-token", "sources": "/srv/sources",
  "node": "/usr/bin/node", "helper": "/opt/stageflow/examples/frosty/delivery.mjs",
  "models": {"standard": "provider/coder", "flash": "other/fast", "independent": "reviewer/model"},
  "coder": "standard", "reviewer": "independent"
}
```

For each target, provision a bare clone under `$FROSTY_HOME/sources/OWNER/NAME.git` as the worker and a clean working clone under `/srv/sources/NAME` on the VM on the configured branch. Use unique checkout names. Preview fetches as the worker, transfers a Git bundle and fast-forwards the stage account’s clone. The VM service account must be able to run the check in a fresh checkout, including setup. Keep check commands free of secrets. The operator's local file supplies the check. The dashboard copy is informational.

Link the [launcher](frosty) to a directory on PATH. Use it for all invocations so manual and timed starts share a lock. Run `frosty tick` once to initialize the request table. Run it every minute in a persistent user service with access to the same tools, keyring and SSH agent. Allow long runs and questions. Exit 75 means another command holds the lock. The worker needs its machine online. Disabling Frosty stops new starts. Do not run a second dispatcher.

- Use `frosty list` for drafts and history. The manual alternative is `frosty preview [--dry-run] KEY...` followed by `frosty run DIGEST` after reviewing the complete preview. Running with a digest is an explicit local approval.
- Keep `plans/` and the VM run folders. Interrupted ticks follow saved jobs. A lost approval response can be re-read under the same request ID. After inspecting a temporary failure, set that request’s status to `retry` to resume with the original decision and receipts. A mismatched plan needs a fresh request. A denial or expiration stays final. Inspect ambiguous starts in Runs before intervening. A `finished` request can have a draft PR awaiting checks. Follow the recorded URL.
- The existing correction budget covers review, test changes and alternate approaches. Ask for more scope when needed. Membership, milestones, screening and prior baseline results impose no delivery gates.

### Run the workers on the Host VM

Use a dedicated publisher account. Set `"transport": "sudo"` in its private `operator.json`, omit `vm`, and point both `base` and `localUrl` at the loopback Host URL. Keep `user` set to the account running Stageflow. The default transport still uses Incus.

- Allow the publisher to run `sudo -n -H -u stageflow -- …` without a password. This gives it full access as the stage account, including the Host control token. Keep the permission one-way. Run the workers from a directory both accounts can traverse, with private state under the publisher’s `FROSTY_HOME`.
- Keep the publisher’s home private. Configure GitHub access there. The Git remote uses `git@github.com:` by default. For HTTPS, run `gh auth setup-git` and `git config --global url.https://github.com/.insteadOf git@github.com:` as the publisher. Reset the environment on sudo and keep credentials out of the Host and stage environments.
- Run `frosty tick`, `frosty reviews` and the [hourly collector](#ask-frosty-to-watch-repositories) as system services with `User=` set to the publisher. Keep issue screening and cache writes under the stage account. A local collector can supply a `cache` callback to `collect` to pass only issue data through standard input to a helper run as that account. Keep this callback in place for every pass. When screening is disabled, clear the old cache through the helper too. The default metadata-only collector would try to clear it as the publisher.
- To migrate, stop the old timers, let running jobs finish, then copy the bare repositories, roster, plans and receipts with their permissions intact. Keep the same project path. Check `frosty list`, a due collection and both workers before enabling the new timers. Only one dispatcher should process requests at a time.

## Try a delivery without publishing

This local pilot starts a real Stageflow implementation stage. The basic command stops at a checked working tree. Add [independent review](#add-independent-review) for a verdict on an exact local commit. Neither mode publishes or merges.

Use a disposable development VM with a running Host and a trusted test repository. Run the helper on that VM as the same user as the Host. The Host and helper must see the same paths. The stage can run shell commands and the approved check runs repository code. The separate Git checkout isolates ordinary edits. The stage still has the filesystem and network access of its execution environment. Keep push credentials off the VM and restrict network access to what the trial needs.

1. Ask Frosty “Draft a delivery spec under key slug. Change only the CommonJS function in slug.cjs. Lowercase labels, collapse whitespace and hyphens to one hyphen, strip edge hyphens, and preserve other characters. Include examples.” Revise in chat as needed. The draft lives in `delivery_specs`.
2. Choose the source repository, model and a repeatable local acceptance command yourself. The check runs in the new checkout. Use a meaningful command with a nonzero exit on failure. A fresh checkout has only committed files, so include any necessary setup in the approved instructions or command. Keep secrets out of the plan.
3. Preview with the same Host settings as the other examples. `SOURCE` is the registered project containing Frosty. `REPO` is a separate local Git repository at the desired base commit. In this example it already has a Node test suite.

```bash
delivery=(node examples/frosty/delivery.mjs "$SOURCE" "$REPO" slug --model "$MODEL" --check 'node --test')
"${delivery[@]}"
```

Review the complete printed plan, including the scope, check and base. The preview starts no stage. To authorize this dry run, copy its printed `approval` value into the second command.

```bash
"${delivery[@]}" --approve REPLACE_WITH_APPROVED_SHA256
```

The helper reads the draft and source HEAD again. The approval covers the printed pipeline, including its prompt, checks and repair policy. A changed plan needs a new preview. The plan and digest travel in the run’s task input. The digest compares content and does not authenticate an approver. Do not auto-pipe it into the approval command.

The command is fixed, but the files it runs can change. Fixing broken tests, expectations or fixtures can be the whole assignment. Inspect those edits against the specification, including any loss of coverage. For an independent acceptance example you can include a literal assertion in the approved command. A green run alone cannot establish correctness.

The checkout name reserves the approval locally. Repeating the command returns the saved run while the checkout remains. Setup failures and explicit start rejections release the reservation. If a reply is lost, the helper reports the checkout and refuses a duplicate. Check Pipeline runs before removing it. Removing or moving the directory permits a deliberate fresh launch.

Open the returned run link. Stageflow records observed file changes before running the command. An unchanged checkout fails even if the command passes. A failed check sends evidence to a fresh attempt in the same working tree, up to three corrections after the first attempt. The agent can try another approach, reproduce a failure, fix a prerequisite within scope or ask for guidance in the Inbox. A scope change needs a revised draft and approval. An exhausted run stays failed. This limit applies to automatic verification repairs in one run. A separate launch starts its own budget.

Inspect the returned checkout with `git status --short` and `git diff BASE` using the preview’s base commit. Check new files too. The helper sets no remote and has no publish step. It keeps the checkout under the project for inspection. Remove it when finished.

### Add independent review

Choose two distinct `provider/model` IDs. They may share a provider. The reviewer runs in a fresh session on a separate checkout. Check aliases and proxies to ensure they identify distinct models.

```bash
reviewed=("${delivery[@]}" --review-model "$REVIEW_MODEL")
"${reviewed[@]}"
# Inspect both pipelines, then use this preview's approval.
"${reviewed[@]}" --approve REPLACE_WITH_APPROVED_SHA256
```

Keep the command running. It follows the runs on the Host and prints their IDs to stderr. Answer implementation questions in the Inbox. If the helper stops, repeat the same command with the same plan and intact directory. It reads saved run IDs and Host verification history to pick up where it left off. If a start is uncertain, inspect Pipeline runs first.

1. The Host stages the working tree with `git add -A`, creates a local commit directly on the approved base and records the changed paths. Check the repository’s ignore rules for generated files before starting. The Host fetches the candidate into an empty temporary repository and runs the approved command there. Ignored dependencies, generated files and local Git settings stay behind. Include any setup in the command, for example `npm ci && npm test`. The check may generate build output. A failure, changed commit or tracked edit in that temporary checkout triggers a normal repair. The implementation checkout remains available for diagnosis.
2. The reviewer gets a fresh checkout of that commit with no remote. The first review gets the spec and candidate without the implementer’s summary. On later rounds the reviewer also gets the implementer’s claims and is asked to verify them after inspecting the full diff, including test changes. The helper checks the review commit against the verification evidence. A tracked edit during review fails the run. The checkouts still share the VM’s user and permissions.
3. A reviewer can approve, request corrections or flag a scope decision. A correction starts from the last candidate with the reviewer’s explanation. The implementer can fix the issue, try a different approach or show evidence that the original behavior was right. A clarification without new edits is fine if the candidate still differs from the approved base. The check and review run again.

There are **four implementation attempts total** across check failures and review rounds. Each new implementation run gets only the remaining attempts. The JSON result lists the rounds and their verdicts. Only approval returns `reviewed_commit` and the corresponding review checkout. A scope decision or exhausted budget exits unsuccessfully. The review stage can finish successfully with a request for changes, so use the helper’s verdict for the delivery outcome. Keep the whole directory until you finish inspecting it.

### Hand a reviewed commit to the draft PR publisher

Use two machines or accounts. Keep the implementation and review Host without GitHub write access. On a trusted publisher, use the same version of the example from a trusted installation, a GitHub SSH identity with push access and an authenticated `gh`. Set `STAGEFLOW_URL` to an HTTPS Host URL or a loopback SSH tunnel and set `STAGEFLOW_CONTROL_TOKEN` for that Host. Keep these settings and the approved digest outside the transferred files. The publisher trusts that Host’s run history. This example assumes a trusted development VM, since stage shells can access the same user’s files. The four-attempt budget applies to the run chain the helper starts. A Host operator can start a separate chain.

On the implementation VM, add the repository and target branch **before** approval. Start from a commit on that branch. Normal merges can land while the work is underway. Reusing a dry-run approval fails.

```bash
proposal=("${reviewed[@]}" --publish-to OWNER/REPO --base-branch main
          --public-summary "Normalize labels without changing punctuation.")
"${proposal[@]}"
# Inspect the draft-pr plan and record the approved digest separately.
"${proposal[@]}" --approve "$APPROVAL"
```

By default the publisher pushes a branch directly to the target. Changes to workflows, tests and build scripts are allowed within the approved scope. A push can start CI before a PR exists. Marking it ready can trigger `ready_for_review` workflows and jobs gated on `draft == false` before anyone reads the diff. Use `--draft-only` if those jobs need a human decision. Check which [GitHub Actions events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) run your code and which credentials those workflows use.

For a separate push destination, add `--fork BOT/REPO` to the proposal before previewing. Use an existing fork in the same network. Review the fork’s own push workflows as well as the target’s [privileged workflows](https://docs.github.com/en/actions/reference/security/secure-use). The approved plan shows `target.push_to` either way. The optional `--public-summary` goes in the PR body. The private specification and model feedback stay out of it.

The helper writes a `handoff` directory only after approval by the reviewer. Transfer its two files, `delivery.json` and `candidate.bundle`, to a private directory on the publisher. The JSON includes the specification and local paths. The bundle contains the change relative to the approved base. Treat both as private. On the publisher, use the digest from the operator’s approval.

```bash
node examples/frosty/publish.mjs "$HANDOFF" --approve "$APPROVAL"
```

The publisher reads the run IDs and checks the original tasks, pipelines, attempt counts, commit evidence and verdicts with the Host. It imports the bundle into a temporary bare repository, checks the parent and current remote base, and pushes the approved commit to a new `frosty/<approval>` branch. It opens a draft PR automatically. No candidate code runs on the publisher. The title uses the spec key, so choose a public-safe key.

If interrupted, repeat the publisher command. It reuses the correct branch and open PR, and stops on a different head or a closed PR. The approved commit stays pinned to its original parent. CI and human reviewers assess compatibility with newer changes. If the target branch no longer contains the approved base, preview a new plan. The example creates unsigned commits. Check your signing and sign-off requirements before enabling publication. The publisher never merges.

### Publish screenshot evidence

When the spec asks for screenshots, the coder captures them locally. The reviewer checks the code and captures. A regression or missing capture can justify a correction. Uploading images, linking them and writing the PR description belong to the publisher. A GitHub failure leaves the reviewed commit available for retry.

The stage puts public-ready PNGs in `$STAGEFLOW_STAGE_ARTIFACTS_DIR/screenshots/`, runs `sha256sum *.png > ../pr-screenshots.sha256` from there and lists the manifest in its envelope. The reviewer can package existing captures the same way and declare a public `pr-summary.md` artifact. The publisher prefers the review manifest, reads only named PNGs from that attempt and checks their signatures and hashes. Keep the set under 100 MiB. Check the images and summary for private information before sharing.

The publisher pushes a separate, parentless `frosty-evidence/<candidate>` branch to the approved push repository. The PR shows up to four previews and a link to the full set pinned to the image commit. Keep this branch for as long as the links need to work. Its push can also trigger repository automation. A corrected replay can add new evidence to the update comment. Earlier links continue to describe the original commit.

If an earlier review spent the last correction asking for links, the operator can run `frosty retry-screenshots DIGEST` for that single approved PR delivery. This reuses the saved spec, candidate, pipeline, verified checks and attempt counts even if the draft or source has moved. It requests one fresh independent verdict on that commit with the publication responsibilities clarified. It cannot start an implementation. The reviewer must approve and identify the images. A repeat follows the same review. If an approved review omitted the manifest or packaged invalid files, inspect its artifacts, move the completed `publication-review` directory aside and repeat `frosty retry-screenshots DIGEST`. This allows a replacement evidence review for the same candidate. For an upload or CI failure, repeat the normal publisher command. Leave the handoff and checkouts in place.

### Wait for CI and request human review

New publication plans enable `target.ready_after_ci` by default. Add `--draft-only` before previewing to keep the PR in draft, for example when the repository only runs CI after a human marks it ready. Earlier approvals without this setting keep their draft-only behavior.

Leave the publisher running. It reads required check names from the base branch’s protection and rulesets, then polls GitHub every 15 seconds. Every required name must pass. With no required names it follows all reported PR checks and needs at least one pass. A matching push job never counts. External checks without an event can qualify after a minute or alongside a PR job. GitHub can still register more checks later.

The publisher checks the open PR’s branch and commit again before requesting review. Failures, cancellations, two minutes without active matching checks, or a 45-minute wait leave the draft for inspection. Each GitHub CLI call has a 30-second timeout. After a timeout or GitHub error, check the PR and repeat the same command to resume.

The result includes `draft`, the observed `base_tip` and `base_advanced`. The publisher fetches the target branch from Git before marking ready and again before reporting the result. GitHub’s PR record can still show the original base. A newer base alone leaves the reviewed commit intact.

### Preview a rebase

When branch rules require an update or you want to check for conflicts, run this on the publisher with the original handoff and approval. Use a Git version with `merge-tree --write-tree --merge-base` support. Choose a fresh output path in a private directory.

```bash
node examples/frosty/publish.mjs "$HANDOFF" --approve "$APPROVAL" \
  --preview-rebase "$PRIVATE_DIR/replay.bundle"
```

Preview requires the open PR to still point at the reviewed commit. It reads the current target branch and tries the single change on top of it in a temporary bare repository. It never pushes, changes PR status, or runs candidate code. The JSON reports the original `candidate`, the observed `base_tip` and one of four results.

| `replay` | What to do |
| --- | --- |
| `current` | The original base is still current. Leave the PR alone. |
| `already_included` | Replaying the change would leave the target tree unchanged. Check whether the PR is still needed. |
| `conflict` | Use `paths` to explain the competing edits to the implementer. |
| `needs_verification` | Inspect `replayed_commit` in the new bundle. This is the only outcome that writes a file. |

To inspect a clean replay, use a scratch clone containing `base_tip` and run `git fetch "$PRIVATE_DIR/replay.bundle" refs/heads/replay`. Run `git diff FETCH_HEAD^ FETCH_HEAD` there. Repeating the preview with the same commits, Git version and merge settings produces the same commit ID.

The original approval still covers only the original base. A [clean replay can fail acceptance](../../docs/agents/tables-pilot-results.md#replaying-one-commit-on-a-new-base). Use a fresh approval to check the replay on the implementation VM.

### Verify a replay and correct it in scope

Use the original Host, its original handoff directory and the original approval digest. On the implementation VM, point `SOURCE` at a local clone with its HEAD at the new target tip and the original base in its history. Set `STAGEFLOW_URL` and the Host control token as for delivery. This step needs no GitHub identity.

```bash
replay=(node examples/frosty/replay.mjs "$HANDOFF" "$SOURCE" --original "$APPROVAL")
"${replay[@]}"
# Inspect the new plan and save its digest as REPLAY_APPROVAL.
"${replay[@]}" --approve "$REPLAY_APPROVAL"
```

The first command verifies the original runs with the Host and reconstructs the replay from the original candidate bundle. Compare `base` and `replay_candidate` with the publisher’s `base_tip` and `replayed_commit`. The VM uses its own Git version and merge settings. A different result needs inspection. If the base is current, the change is already included or Git reports a conflict, the helper reports that outcome without starting a run.

The new approval pins the replay, the original specification, the updated base, the models, the check and the remaining corrections. On approval the independent reviewer gets the replay in a fresh checkout. The Host checks the reviewer left the commit intact and runs clean acceptance. Both must pass. A successful mechanical replay costs no implementation attempt.

If acceptance fails or the reviewer asks for a change, the implementer gets the evidence and the remaining attempts from the original delivery. It can fix the issue, rebut a finding or ask for help. Each correction repeats clean acceptance and independent review. A request for a scope decision stops the loop even if acceptance also failed. For that case the example reads the reviewer’s saved decision from the Host’s local attempt directory during verification. If it cannot recover the decision, inspect the run.

Repeat the same approved command to resume. A new base needs a new approval. The helper returns `reviewed_commit` only on success. By default it stops there.

### Update the existing PR

To authorize an update, include `--update-pr` **before previewing** on the implementation VM. The plan shows `mode: update-pr`. A verification-only approval cannot authorize a push.

```bash
update=(node examples/frosty/replay.mjs "$HANDOFF" "$SOURCE" --original "$APPROVAL" --update-pr)
"${update[@]}"
# Inspect the new base, candidate, target and remaining corrections.
"${update[@]}" --approve "$UPDATE_APPROVAL"
```

An approved review and passing acceptance produce a new private handoff. Transfer its `delivery.json` and `candidate.bundle` to the publisher. Use the new approval digest on the publisher.

```bash
node examples/frosty/publish.mjs "$UPDATE_HANDOFF" --approve "$UPDATE_APPROVAL"
```

The publisher checks the original delivery, replay and any corrections against the Host’s run history. It updates only the existing open PR’s branch, including when that branch lives on a fork. This rewrites branch history using `--force-with-lease` on the exact previous commit. If someone else has pushed, inspect their change before deciding how to proceed. Repository rules must permit this update.

An existing approval pauses the push. If you intend to replace that reviewed commit, rerun the publisher with `--allow-approved-head OLD_SHA` using the full SHA it reported. This decision applies only to that head. Frosty leaves reviews intact. An approval can arrive between the check and the push. Configure GitHub to dismiss stale approvals or require approval of the latest push when you need that guarantee at merge time.

After the push, Frosty posts a PR comment with the previous and new heads, the new base, and whether the replay required corrections. The publisher needs permission to read reviews and read and write PR comments. If interrupted, repeat the same command. It looks for the update’s comment before posting and checks the new head before following CI.

The publisher leaves the title and description alone. The description records the opening commit. Check the current head and any outstanding review requirements after an update. With automatic readiness enabled, the publisher follows CI on the updated head even on an already-ready PR. A failed check leaves that head in place and reports the failure. Repeat the publisher command to resume without pushing again. A draft-only plan keeps its manual readiness policy. Humans merge.

If the base moves again, use the latest successfully published handoff and its approval for the next preview and replay. Each update carries forward the remaining corrections and the original branch name. Keep the Host run history for the whole chain.

## Package and update Frosty

Use this path to transfer the agent, table layouts and several report routines together. The smaller `share.mjs` walkthrough below covers just findings and an optional overview.

1. Choose a new directory and the report ids to include. Omit the ids for an agent and schemas alone. Use absolute project roots on the respective Hosts. Change `STAGEFLOW_URL` and the control token when switching Hosts.
2. Inspect the folder before sharing or running anything. It contains `application.json`, the example tools and instructions in `support/`, and `SHA256SUMS`. Checksums catch accidental damage. Verify the sender separately. Text, JavaScript, static program literals and binding inputs can contain private details. Keep the folder private until you've reviewed them.
3. On the destination, preview and apply the [Host application](../../docs/agent-api.md#applications). It starts disabled with no grants, model or public chat. No formatter or schedule runs on install.

```sh
node examples/frosty/application.mjs pack ./v1 "$SOURCE" daily overview
(cd v1 && sha256sum -c SHA256SUMS)
node examples/frosty/application.mjs preview ./v1 "$TARGET"
node examples/frosty/application.mjs apply ./v1 "$TARGET"
```

Use a trusted Stageflow checkout or, after inspection, run `npm install` inside `v1/support` with Node 24 and substitute `node ./v1/support/application.mjs` in these commands. The starter generator `share.mjs sample` needs a checkout for its test fixture. Export takes existing Frosty table schemas and those used by the selected reports. Rows, cached issues, conversations, snapshots, delivery plans, credentials and repository lists stay on the original installation. Configure the local model, tools, repository sources, issue reader and optional external workers separately.

For reports, grant `read_table` without ask-first, then activate. Each report is a project live declarative view of one or more tables. Activation checks the program, attaches sandboxed formatters with no access, no chat tool and at most five seconds per call, then publishes and refreshes. Message actions open editable drafts. A local operator can enable the agent and add `artifacts.refresh` without ask-first and `artifacts.schedule` to run a chosen report on the Host timer. A single agent has one schedule. Normal retry and catch-up apply. No model runs on a refresh.

```sh
node examples/frosty/application.mjs activate ./v1 "$TARGET"
node examples/frosty/application.mjs schedule ./v1 "$TARGET" daily '0 9 * * 1' UTC
# Remove that schedule when finished.
node examples/frosty/application.mjs schedule ./v1 "$TARGET" daily off
```

Open **Agents → Frosty → Live reports**. Keep the original folder. On the next release, pass it as the last argument to all three steps.

```sh
node examples/frosty/application.mjs preview ./v2 "$TARGET" ./v1
node examples/frosty/application.mjs apply ./v2 "$TARGET" ./v1
node examples/frosty/application.mjs activate ./v2 "$TARGET" ./v1
```

Preview lists agent changes, compatible column additions and requested report ids. Resolve conflicting fields by editing locally if desired. Activation compares each installed report with the previous release, skips changed local reports and retains local tags, descriptions and summaries. An updated formatter gets a new id. Old versions and unselected reports remain. Use ordinary OpenUI assignments such as `items = Query("my_function", ...)` for portable queries. Installation and activation span several writes. Inspect errors and repeat after fixing them. There is no automated rollback.

## Export and review

```bash
bundle=$(mktemp -d)/frosty
node examples/frosty/share.mjs export "$bundle" "$SOURCE"
node examples/frosty/share.mjs inspect "$bundle"
```

The basic export contains `frosty.agent.yaml`, `findings.json` and `SHA256SUMS`. The script reads the source agent’s name and instructions and the current column definitions. A schema-only read (`limit: 0`) keeps row keys and values on the source Host. Review the instructions and column names for private content before sending the folder.

`inspect` shows what will be installed. It lists any fields the script drops or overrides in `ignoredAgentFields`, including changes inside `tools` or `web_chat`. Review the original YAML for details. The client checks `SHA256SUMS` for accidental changes. Anyone who edits the files can replace the checksums too. Verify the sender separately.

This example requests `tables`, `artifacts.write` and the individual `get_artifact` tool. It leaves behind the source model, enablement, other grants, schedules, connections, credentials, conversations, approvals and artifact history. Use it for the [Frosty fixture](../../tests/fixtures/agents/frosty.agent.yaml) and edits to its instructions and schema.

## Install and verify

Use your own copy of this script. Inspect the folder before installation. Set `MODEL` to the destination model or omit the last argument to use the project default.

```bash
node examples/frosty/share.mjs inspect "$bundle"
node examples/frosty/share.mjs install "$bundle" "$TARGET" "$MODEL"
```

Use a project with neither a Frosty agent nor a findings table. The client checks for an existing table, asks the Host to create a disabled agent, then writes the schema. Another writer can create or populate that table between calls. This example assumes exclusive use of the destination during installation. The Host handles separate API calls and never receives the package or its checksums. If table creation fails, the disabled agent remains. Inspect the error and finish creating the table with `write_table` using the columns in `findings.json`.

Review the agent in the destination project and enable it there. Ask “Publish the backlog even if it is empty.” Then ask “Track a flaky-test failure in demo/alpha (log 99) and update the report.” The new backlog should have one open finding. Check the original project still shows Alpha deferred and Beta open.

The sample instructions use `owner/repo#flaky-test` for new flaky-test findings. They tell Frosty to reuse an existing key when its spelling differs. Exports keep your current instructions. Existing projects can adopt the convention without renaming old records.

## Build a live report in chat

You can start here with just Frosty and some findings. In the project where you want the report, keep the sample grants, add `artifacts.reports` and `artifacts.refresh`, and leave `stageflow.read_table` off ask-first. To review each formatter before saving, put `stageflow.create_report_function` on ask-first. Start a new chat after saving the grants.

1. “Build a live report called triage from findings. Show the open count and a table of open findings and their evidence. Publish it and check it.”
2. “Revise triage in place. Include deferred findings alongside open ones, add a Status column and show both counts. Refresh and check it.”

Open `agent:frosty/triage`. Check the counts against the backlog and confirm that the binding lists `findings`. After a backlog change, use **Refresh now** to see the new numbers without another model turn. For a recurring report, grant [scheduling](#let-frosty-set-the-time) and ask Frosty to refresh **triage** on Sundays.

The Host saves the JavaScript formatter in the project's functions directory and attaches it only for live bindings. Each changed calculation gets a new function. Publishing a new formatter from chat clears unused earlier drafts for that report. Retained versions keep their functions. Local edits and newer drafts stay in place. Review the changes if you track this project in Git. The export example below currently carries only the named `frosty_overview` example. Chat-created reports stay local.

## Open a live overview

With Frosty and the findings table installed, run this command from the checkout against a Host with table input support.

```bash
node examples/frosty/share.mjs overview "$TARGET"
```

Open the printed link in the console. The overview shows open and deferred counts, evidence, reasons and reminders. Choose a status to filter the rows. The counts always cover the whole displayed page. The timestamp tells you when the Host read the table. The overview shows up to 200 findings. Larger records may fit fewer rows within the function input limit. The heading labels partial totals with the number of rows included. Evidence, reasons and reminders longer than 120 characters end in an ellipsis. Ask Frosty in chat for the full record.

In Details, choose a recent conversation or **New chat**. Ask Frosty to defer a finding and give a reason. Return to the overview and choose **Refresh now** in the page header. This reloads the overview and its active filter. A table write alone leaves the cached view in place. The example sets a 30-second cache lifetime. A shared overview can use a different interval. Open the dated backlog report and use **Open source conversation** to return to the conversation that published it. The Host runs the attached function without a model call. Filtering and refreshing leave the records alone. Frosty’s dated Markdown reports remain separate from the live overview.

Without a folder argument, the command uses the two files in this checkout. It creates the [read-only function](frosty_overview.function.yaml), attaches it to Frosty, publishes [the program](overview.oui) as `agent:frosty/overview` and runs the first refresh. If a function with that name already exists, the script checks its full definition before attaching it. Rerunning reuses the attached function and republishes the program at that key. Review these two files before running it. The function receives the table only during a live binding execution. If a refresh fails, the previous snapshot stays available with its original timestamp.

## Share a customized overview

Use this path when the source project already has a working live overview. To create one first, run `node examples/frosty/share.mjs overview "$SOURCE"`. Skip that step if you have edited the published program.

```bash
bundle=$(mktemp -d)/frosty
node examples/frosty/share.mjs export "$bundle" "$SOURCE" --with-overview
node examples/frosty/share.mjs inspect "$bundle"
```

In addition to the agent and table schema, the folder contains two files covered by `SHA256SUMS`.

- `overview.yaml` contains the current title, OpenUI program, library, binding with its default arguments and refresh settings.
- `frosty_overview.function.yaml` contains the project's current function definition, including the JavaScript, input schema and timeout.

The exporter reads the program at the recorded artifact version and the current function separately. Finish edits before exporting. The script reads no snapshots or table rows. Review the files for private text in prompts, labels, default arguments and code before sending them.

On the receiving Host, use the recipient's checkout and a fresh project. Set `bundle` to the folder you received. You can stop after installation and use Frosty without the dashboard.

```bash
node examples/frosty/share.mjs inspect "$bundle"
node examples/frosty/share.mjs install "$bundle" "$TARGET" "$MODEL"
```

Installation leaves the dashboard inactive. Review the program, function source, tool description and agent instructions. Once you trust the supplied code, activate it on a Host that supports artifact validation and `chat: false` attachments.

```bash
node examples/frosty/share.mjs activate "$bundle" "$TARGET"
```

Activation checks the program on the receiving Host before attaching the function. It publishes the view and runs a refresh on the destination table. The older `overview PROJECT DIR` spelling also works. The first view should be empty. Frosty can stay disabled while you check it. Enable Frosty locally to try a new finding, then choose **Refresh now**.

This example shares a single read-only binding from `findings` to `frosty_overview`. The script requests no file, environment or network grants for the function. A different function under the same ID stops activation, even if already attached. The receiving script limits the imported timeout to five seconds and shows the effective value in `inspect`.

Ordinary agent function attachments expose a description and results to the chat model. Both overview commands set `chat: false` so the formatter stays out of Frosty's chat tools and publishing guidance. Existing sessions keep their pinned settings. Start a new conversation after upgrading an older installation.

Both commands stop if the local dashboard differs. To replace it deliberately, add `--replace` to the command. This leaves a conflicting function alone. The client checks the current view and publishes in separate requests. Avoid concurrent edits during activation. If a later step fails, check the function and attachment before retrying.

## Refresh the overview on Sundays

Use an enabled Frosty with the overview active in either registered project. In **Edit agent**, grant **artifacts.refresh** and leave refresh and table reads off the ask-first list. Under **Schedule**, select **Refresh a live artifact**, enter `overview` and choose the time. For 9 am Sunday in UTC the schedule in Frosty's agent file looks like this.

```yaml
schedule:
  cron: "0 9 * * 0"
  timezone: UTC
  refresh_artifact: overview
```

Frosty gets one schedule. This replaces any scheduled chat. The timer formats the current findings even with the dashboard closed. It does not scan repositories, send a message or use the chat model. Check the last refresh time on the overview. To pause, remove the schedule or disable Frosty. Sharing the folder leaves the schedule and the extra permission behind.

### Let Frosty set the time

Once the live overview exists, grant **Schedule a report** (`artifacts.schedule`) as well as **Refresh artifacts** (`artifacts.refresh`). The package leaves both permissions local. Leave refresh and table reads off ask-first. You can keep ask-first on `stageflow.schedule_artifact` to approve the change in the Inbox.

Start a new conversation and ask “Please schedule my existing `agent:frosty/overview` to refresh every Sunday at 9 am UTC. Keep the report as it is.” Check **Edit agent → Schedule**. Ask “Move that refresh to noon UTC” or “Cancel the refresh for `agent:frosty/overview`” in the same conversation.

The scheduling tool updates the schedule in the agent's YAML file. It accepts five-field cron expressions with at least 15 minutes between scheduled times. Use the editor for faster refreshes. It leaves a chat schedule or another report's schedule alone. Frosty's separate publishing permission still lets it publish a new version of the dashboard. To review those changes before publication, put `publish_artifact` on ask-first.
