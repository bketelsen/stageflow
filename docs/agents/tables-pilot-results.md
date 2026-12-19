# Tables pilot results

**18 December 2026 · Stageflow 0.73.39 · base 345b9437**

The [Tables pilot](tables-pilot.md) passed the three-turn live trial. Frosty maintained two findings across a Host restart and a new chat. The operator supplied the log references and one deferral decision. No per-call approvals or follow-up instructions were needed in the final run.

## What Frosty saved

| Report version | Change confirmed in the table and the Markdown artifact |
|---|---|
| 1 | Created `findings` with `evidence` and `status`. Alpha and Beta were open with logs 17 and 23. |
| 2 | Added `reason` and `revisit`. Deferred Alpha until the next release while waiting for the new runner. Beta stayed open. |
| 3 | After restarting the Host, a fresh chat appended logs 42 and 51 to the same two keys. The write changed only `evidence`. Alpha’s status, reason and reminder were unchanged. |

The guest ran `halogen-qwen3.8-flash-next`, the ID advertised by the local server. We used [the Frosty fixture](../../tests/fixtures/agents/frosty.agent.yaml) with that model selected and the three prompts from the plan. The first read found no table. Frosty discovered the empty project, created the table and continued. We compared the stored rows, chat session IDs, approval records, successful tool calls and published content after each turn.

## What changed during the trial

- Starting the Host in an unregistered directory let the agent write records but prevented publication. The plan now starts from a Git project and explicitly registers it with the Host.
- An early run invented a report date and used separate status and disposition columns. Reads now return the Host’s UTC `read_at` timestamp. Frosty uses it for the report date and tracks disposition in `status`.
- A retry published several versions in one turn. Frosty’s instructions now explain when the update is complete. The final run published once per request. This is agent guidance, with no runtime limit on publications.

## Offline checks

Two disposable Debian 13 Incus VMs shared a clean snapshot. The offline checks ran with loopback only. The live guest used a separate project and fresh Stageflow and Pi directories. Neither VM mounted the developer’s home. The repository MCP examples stayed in the source checkout.

TypeScript checking, the CLI and console builds, and 266 focused tests across 25 files passed. The scripted Pi test exercised the actual tool gate and artifact publisher. It verified that an ungranted local echo server and a test skill stayed out of Frosty’s session. The separate adapter test loaded the explicitly attached echo tool.

These were synthetic examples. The pilot database is outside Stageflow’s current backup and restore coverage. Use replaceable data.

## Review follow-up

A fresh Incus VM passed typecheck, both builds and 313 focused tests across 28 files with only loopback available. SQLite and memory ran the same table contract tests. A separate SQLite check put a single match at the end of 10,000 small rows and requested one matching row. Following the cursor through 49 empty pages returned the match on page 50. The slowest page took about 1.6 ms in that run. This measures a small-row example, with no concurrent writers.

After reconnecting the guest, we repeated the Qwen trial with a new Pi home and project. Frosty recovered from the first missing-table response by creating the table. It chose keys ending in `#flaky-tests` and reused them in the new session after the restart. The final write patched only `evidence` for both rows. Report 3 showed Alpha deferred until the next release for the new runner and Beta open. The three turns required no approvals.

## Sharing trial

The [Frosty example](../../examples/frosty/README.md) exports an agent definition and the evolved findings schema with a checksum inventory. The receiving operator selects the model and enables the agent locally. Inspect prompt text and column names before sharing. The checksum verifies the files against the inventory, so the sender still needs to be trusted.

We ran the walkthrough in a separate Debian 13 Incus VM. Typecheck, both builds and 20 focused tests passed with loopback only. The integration test used different model IDs in the two projects, edited the same key independently, and detected a modified package.

With the guest reconnected, Qwen tracked Alpha and Beta and deferred Alpha in the source project. We exported the four columns and installed Frosty disabled in a second registered root. The destination had zero rows and no backlog artifact. After local enablement, Qwen published a zero-count report, then recorded Alpha as open with log 99. The original two rows and original report text were unchanged. The two installations chose slightly different problem keys (`flaky-tests` and `flaky-test`). Use a shared naming convention if you need to compare findings across installations.

Finally, a new Host with a fresh home, a third project, a control token and default stateful MCP installed the same folder without any local model selection. Frosty remained disabled. Re-exporting produced identical files. This checks installation across Hosts. Both live conversations ran on the first Host.

### Sharing review follow-up

The first installer omitted `web_chat`, which let the agents API create a public link. The revised installer and fixture explicitly disable it. Earlier installations keep their existing settings. The exporter now requests columns with `limit: 0` so it receives no row values or keys.

A fresh Incus VM passed typecheck, both builds and 108 focused tests offline. We checked the raw package files for private data and exercised a package with edited grants, web chat and enablement plus regenerated checksums. The client reported all three overrides. The Host created a disabled agent with web chat off and no shell grant.

In the repeat Qwen trial, both enabled agents had web chat off and no public URL. The new project published an empty report, then recorded log 99. Both agents used `demo/alpha#flaky-test` as suggested in the instructions. The original rows and report stayed unchanged.

This demonstrates a client-driven transfer into an unused project. The checksums catch accidental changes. The Host validates individual requests, but it does not verify the package, reserve the destination or install both resources atomically.

## Live overview trial

We added the [overview](../../examples/frosty/README.md#open-a-live-overview) to a fresh project in an isolated Incus VM. Typecheck, both builds and 420 focused tests across 24 files passed offline. The Host test covered an empty backlog, a changed decision, a filtered query and a 201-row backlog. The overview marked the first 200 rows as a partial result. Removing Frosty’s table read grant blocked the next refresh and preserved the previous snapshot.

With the guest reconnected, Qwen recorded two findings and deferred Alpha until the next release because the project was waiting for a new runner. Refreshing the console in Chromium showed one deferred and one open finding. The Deferred filter showed only Alpha. The CLI’s Open query returned only Beta.

We then edited the attached function to throw. Refresh reported the error and kept the last good rows and timestamp. Restoring the function produced a fresh snapshot. The overview also refreshed and filtered with the guest network disconnected.

The overview is read-only. Decisions still happen in chat. The example installs the view and function from the checkout separately from the shared folder.

### Overview review follow-up

A fresh Incus VM reproduced `input_limit` with ten rows of 30,000 bytes of UTF-8 log text each. After counting the complete input, the function received eight intact rows with a cursor on the eighth key. A second trial with 200 smaller log excerpts found a separate `output_limit` in the formatted report. The overview now labels partial pages and previews long text while the table retains the full record.

Typecheck and 492 focused tests in 29 files passed offline. Tests verified that an ask-first read or a function declaring GET access prevented the table read, and that a missing table and an unavailable store produced different errors. A changed timeout on an existing unattached function stopped automatic attachment.

A rapid return from chat exposed a stale count. The program’s own Refresh button ran the default query against the previous snapshot. We removed that button and verified in Chromium that **Refresh now** in the console requests a fresh snapshot even within the 30-second window. A filtered query has its own cache.

## Conversations from the overview

We installed Frosty under the same agent ID in two registered roots in an Incus VM. In Chromium, we opened **New chat** from the second project’s overview and asked Qwen to track Alpha and Beta. From **Recent chats**, we resumed the conversation to defer Alpha. The published backlog’s **Open source conversation** returned to that same session. Reloading preserved the project. A new conversation correctly identified Alpha’s reason and revisit date. The first project still had no findings or sessions, and both public chat links stayed off.

A follow-up test exposed a cached Open filter that still listed Alpha after a refresh. The Host now considers a filtered table result stale when a newer default snapshot exists. With networking disabled in the VM, we changed Beta’s status while the Open filter was active. **Refresh now** removed Beta immediately. Restoring the status and refreshing brought it back within the same 30-second window.

Typecheck, both builds, the UI size checks, 72 focused Host tests and 136 focused UI tests passed. The console opens conversations. The embedded program stays read-only.

### Conversation navigation review

We reproduced a second way to lose the project. The original chat link survived a reload, but its **Sessions** breadcrumb opened an agent URL without a project. Reloading that page requested Frosty from the default project.

In a fresh Incus VM, we followed the same path after the fix. Chromium kept the second project through the directory, editor, session list, conversation and run inspector. We checked reloads, browser Back, the navigation rail and switching back to the default project. With two installations named Frosty, Qwen saved `demo/alpha#flaky-test` after a reload. All 29 requests to Frosty in the conversation trial carried the second project. The default installation had no sessions or findings.

Typecheck, both builds, UI size checks, 140 focused UI tests and 14 focused Host tests passed offline. The overview still uses snapshots. Choose **Refresh now** after a chat decision to update the active filter immediately.

## Sharing a customized overview

We tried the [optional overview export](../../examples/frosty/README.md#share-a-customized-overview) with two sequential Host processes in one isolated Incus VM. Each had a separate Stageflow home, Pi configuration and registered Git project.

On the source Host we changed the heading to “Sunday review”, the empty state to “Nothing to triage” and the cache lifetime to 90 seconds. In Chromium we asked Qwen to track Alpha with log 42. We refreshed the dashboard and exported the definitions. The folder contained the agent, column types, view, JavaScript function and checksums. We checked every file for the synthetic finding, log reference, session ID, model and local paths.

We stopped the source Host and moved its home and project aside. With networking off and the example program and function removed from the checkout, the recipient installed Frosty. We then activated the packaged dashboard separately. It showed the customized heading and empty state. The recipient had zero conversations, Frosty was disabled and public chat was off.

After enabling Frosty locally we asked Qwen to track Beta with log 86. The recipient showed only Beta. We restarted the source Host and confirmed that it still showed only Alpha. Re-exporting produced the same definitions.

Both builds, typecheck and 71 focused tests across seven files passed offline. Tests covered a different table binding, changed function access with regenerated checksums, an existing local function edit, repeated activation and a damaged file. Package verification and installation still happen in the client through separate Host calls.

### Activation review

We activated an existing export twice on an isolated receiving Host. The formatter was attached with `chat: false`. In a new Chromium conversation Qwen used the table tools to record Beta with log 86. The refreshed imported view showed the new finding.

Offline, 416 focused Host tests and 60 console tests passed, alongside typecheck, both builds and the UI size checks. Tests checked that the formatter stays out of chat tools and publishing guidance, invalid programs fail before function creation and local dashboard edits survive unless the operator chooses replacement. The checks and publication are separate requests.

## Scheduled overview

We configured [a local schedule](../../examples/frosty/README.md#refresh-the-overview-on-sundays) for the imported Sunday review in the Host's default project. The trial used a 15-second interval with networking off in Incus. A table edit deferred Beta. With no dashboard open, the next refresh showed the deferral.

We reopened Beta in the table, stopped the Host and let two scheduled times pass. On restart the saved overview showed Beta open. The function invocation count rose from five to six. The single conversation from the earlier Qwen trial remained the only session. Setting refresh to ask-first paused the timer across two more due times. Chromium showed the warning and the correct artifact ID. Removing ask-first let the Host catch up once.

Typecheck, both builds, UI size checks, 357 focused Host tests and 33 console tests passed. An existing pipeline catch-up test is marked skipped. The agent timer tests cover replay, changed grants and timers belonging to another owner or project.

This refreshes a live view. It does not discover issues or create a durable job for each report. In this first trial the timer advanced before work started. The recovery trial below covers the subsequent change.

### Registered projects and schedule edits

We installed and enabled two agents named Frosty in separate registered projects on one Host in Incus. With networking off, both refreshed on the same ten-second boundary. Each showed its own row, and neither had a session. Then we changed only the second schedule to a chat turn. Qwen recorded a new Beta finding and published the backlog in that project. The first Frosty continued refreshing its original row and had no conversations.

Existing enabled chat schedules outside the default project now run too. They can use the configured model and tools. In the editor, a missing or static refresh target produces a warning and the operator can still save.

Typecheck, both builds, UI size checks, 382 focused Host tests and 33 console tests passed. Tests included a schedule moved later just before dispatch and matching agent IDs in a newly registered project. Operator setup and recovery of interrupted work remain separate from the multi-project change.

### Frosty sets the time in chat

In the second registered project, we gave Frosty [permission to schedule the overview](../../examples/frosty/README.md#let-frosty-set-the-time). We asked Qwen “Please schedule your live overview dashboard to refresh every Sunday at 9 AM UTC without starting a chat. Tell me what you saved.”

The first attempt also used Frosty's publishing grant to replace the test dashboard with a version that had no data binding. We restored the overview. The scheduling tool now checks for a live binding. The editor warns about an unbound report and still allows the operator to save. The sample instructions now name the overview and separate scheduling from backlog updates. Existing installations keep their own instructions.

With the revised sample, the same request made one successful scheduling call and no table or publication calls. After an offline Host restart, the second timer was due on Sunday at 09:00 UTC. The first project kept its ten-second refresh. Both reports kept their versions and live bindings. We verified the weekly timer without waiting for Sunday.

Typecheck, both builds, UI size checks, 548 focused Host tests and 33 console tests passed in Incus. Tests covered changing and cancelling the schedule, repeated requests, denied approval, and keeping an existing chat schedule intact.

### Recovering an interrupted overview

We installed Frosty in a second registered project on an offline Incus VM. We used the operator's schedule editor API to set a daily refresh a few seconds ahead. Once the report showed `refreshing`, we killed the test Host process. The previous snapshot and the due time remained on disk.

On restart, the overview became fresh within five seconds of the due time. The invocation history went from one entry at installation to two. One timer remained, due the next day. A second restart left the snapshot time and invocation count unchanged. The session count stayed at zero.

To simulate the narrower window after saving a snapshot and before advancing the timer, we stopped the Host and restored only the previous due time in the test database. The next startup reused the saved result and advanced the timer without calling the function again. We then repeated the mid-refresh process kill with a new due time. Recovery added one more invocation.

Typecheck, the Host build and 593 focused tests across 42 files passed. Tests covered a report with two bindings, changing from a report to chat, a returned error and a restart after several missed times. This recovers a scheduled view. A function interrupted before its snapshot was saved can run again. Work with external effects still needs its own recovery strategy.

After the crash trials, we removed the daily test schedule, added a local comment and changed the spacing and quotes around Frosty's name. With the scheduling grant enabled, we asked Qwen for the Sunday refresh again. It made one successful scheduling call. The new timer was due on Sunday at 09:00 UTC, the overview stayed at version one and the YAML outside the schedule stayed byte-for-byte identical.

### Recovery review

Simulated time in Incus let us check two retries spaced two minutes apart without waiting for a weekly schedule. The Host stops after three attempts. Restarting during the delay still catches up on the original occurrence, with a new attempt count. An edit during a failed refresh moved the next run to the new time. Both store implementations cleared pending work on archive. The Live panel showed individual UTC fetch times for a mixed report.

Typecheck, 596 focused backend tests, 26 console tests, the console build and both UI size checks passed.

## Frosty builds a report in chat

We installed the sample in a second registered project on an isolated Incus VM. The operator enabled Frosty, granted report creation, artifact read, refresh and scheduling alongside the sample groups, and seeded three synthetic findings. We skipped overview activation. There was no starting function or dashboard.

We asked Qwen to build a live `triage` report with the open count and evidence. The first trial exposed a gap in the model guidance. It listed binding fields without mentioning `table`. The first refresh failed, then a defensive formatter returned zero rows. Frosty reread the three findings and corrected the binding in the same turn. Chromium showed both open findings. In a follow-up, Frosty added a status column and deferred findings and scheduled Sunday refreshes at 09:00 UTC. A manual refresh after an offline Host restart included a fourth finding.

After clarifying the binding fields we repeated both requests on a fresh install. Frosty published the initial report and the revision once each, with no failed tool calls. We disconnected the VM network, added a fourth finding and stopped the Host. The saved snapshot still showed three rows. We advanced only the guest clock to Sunday at 09:01 UTC and started the Host. The saved report updated before we opened it. Chromium showed three open findings and one deferred, with status and evidence. Function invocations went from two to three. The conversation stayed at two turns. Another restart left the invocation count at three and the next refresh due the following Sunday.

For the following Sunday we made the generated formatter throw in the test project. The Host marked the four-row snapshot stale and set a retry two minutes later. We restored the original file and added another open finding. The automatic retry showed four open and one deferred, cleared the error and advanced the timer by a week. The conversation still had two turns.

The Host build, typecheck and 616 focused tests across 44 files passed in Incus. The [walkthrough](../../examples/frosty/README.md#build-a-live-report-in-chat) uses local grants. The sharing example still exports only the preconfigured overview. This trial exercises a read-only refresh. It does not establish single delivery for jobs with external effects.

## Restoring a decision

We installed Frosty in a second registered project in a fresh Incus VM and seeded three synthetic findings. We asked Qwen to defer Alpha until the next release while waiting for the new runner. Frosty added the `reason` and `revisit` columns, updated Alpha and published the backlog.

With the Host running and the VM network disconnected we ran `sf backup --no-credentials` and `sf archive`. We then changed Alpha to open, replaced its reason and changed its evidence from log 1 to log 4. We stopped the Host before each restore.

| Restore | Result |
|---|---|
| Backup over the edited home | The earlier decision replaced the edit. The previous database remained alongside the restored one with a pre-restore suffix. |
| Archive into an empty Stageflow home | All three rows and both new columns came back. We supplied the local model configuration separately. |

We checked the table over MCP after each restart. In each case we then connected Qwen for a fresh conversation. Asked for Alpha's saved disposition, Frosty read the table and answered “deferred”, “log 1”, “waiting for the new runner” and “next release”. Neither lookup wrote data.

The registered project itself stayed at its original path with the same owner. Keep the project files separately. The [backup and restore guide](../data-directory.md#back-up-archive-or-export) explains how paths affect recovery and which files contain private data.

## Read public Frostyard activity

We tried the [operator-run GitHub import](../../examples/frosty/README.md#read-public-frostyard-activity) in a disposable Incus VM. Offline tests covered a partial page followed by a smaller snapshot, an upstream failure between reads, project isolation and a deferred finding. We then enabled networking for public GitHub reads and the local Qwen trial.

In the initial trial, before narrowing Actions to the default branch and dropping titles, the three repository snapshots held 20 open issues, two open pull requests and 30 recent Actions runs. Frosty identified eight successes and two cancellations for one repository, cited a cancelled run and called out the partial run history. After we added summary counts to repository rows, a fresh installation answered which repositories had open PRs in two table reads. It linked both PRs in the correct repository and gave the observation times. The findings table stayed empty. A network-disconnected backup contained the table databases for both installations.

This covers on-demand observation. Collection is still an operator command. It grants Frosty no GitHub access and does not start jobs.

## Configure a watch in chat

We repeated the public import with the default-branch filter and no contributor titles. In a fresh chat Qwen found both open PRs in one repository and none in another, linked both PRs and reported the correct branch and observation times.

On a second project we ran the [watch worker](../../examples/frosty/README.md#ask-frosty-to-watch-repositories) with networking off. Three eligible repositories started paused. We connected Qwen and asked for a six-hour watch on one repository with a threshold of two open PRs or one failed default-branch run. Frosty read the plan table, changed that one row and read it back. An operator-started systemd oneshot collected the repository and flagged two open PRs. After a Host restart with the VM network disconnected, starting the same unit succeeded with the original observation and next due time. The other two watches stayed paused. Findings remained empty.

The operator supplied the hourly timer and the repository list. We manually started the timer’s service for both checks. We did not wait six hours. Offline tests advance the last observation into the past to check catch-up and cover failure, replay, disabled agents and ask-first.

## Start a checked delivery dry run

In a disposable Incus VM we used a tiny Git repository with a CommonJS function. The operator asked Frosty to draft the behavior of a string formatter, including how to handle whitespace, hyphens and punctuation. Qwen stored the draft in `delivery_specs` and read it back. We clarified the starter instructions after seeing the model recover from an omitted column declaration and an attempted key filter.

We previewed the exact plan with the [delivery helper](../../examples/frosty/README.md#try-a-delivery-without-publishing), supplied its digest as the test operator and verified the resulting run through the Host. Qwen edited one file in the disposable checkout. The Host ran the acceptance command and the run succeeded. In a second trial we asked the model to consult the operator about an implementation choice. The run waited for a free-text answer, resumed with the requested block body and passed the same tests. Neither checkout had a Git remote. The source stayed clean.

An offline test changed the draft, command and base separately. Each change invalidated the old preview before a stage ran. A scripted agent then repaired a failed check on its second attempt. A check that always failed stopped after the initial attempt and three corrections.

For a separate live recovery drill we allowed generated build output in the spec, asked Qwen to submit source first and deliberately omitted a build prerequisite. The Host’s acceptance command reported the missing output. Qwen kept the source edit and prepared the missing build output in the same checkout. The Host recorded `acceptance` as failed on attempt 1 and passed on attempt 2. The run succeeded without a new approval or a weaker check.

This is an operator-run preview and dry run. The digest binds the content supplied to the helper. It is not a signed approval. The test VM had no GitHub credentials. We did not attempt independent review, publication or delivery into a live repository.

We also tried a test-only delivery. Qwen reproduced the failure, corrected a stale expectation about whitespace and added an assertion covering punctuation. The Host accepted the first attempt. Only the test file changed. Repeating the approved launch returned the same run. In the offline test an unchanged checkout with a passing command prompted a correction, and the agent could complete the work by fixing only a test.

### Independent review of test changes

In the disposable VM we gave the [review stage](../../examples/frosty/README.md#add-independent-review) two hand-written candidates for the same test-only specification. Both passed `node --test`. One corrected the expected lowercase string and checked punctuation and spaces. The other checked only that both results were strings. Qwen approved the first and requested changes on the second, explaining which behavior was no longer covered. We repeated the trial in reverse order under neutral checkout names and got the same verdicts.

Only the reviewer used a live model in this comparison. The offline Host tests scripted both roles with distinct provider IDs. They covered a failed check, a reviewer-requested change, a rebuttal with no extra edit, exhaustion of the shared four attempts, a reviewer edit and a request for a scope decision. Repeating a completed approval reused the runs.

The clean-checkout regression put a required input in the implementer’s working tree and hid it with `.git/info/exclude`. Acceptance failed in a fresh checkout, the implementer included the file on its second attempt and only that commit reached review. The command generated its own build output, which stayed out of both the candidate and the reviewer’s checkout.

In a separate live dry run on a synthetic repository, Qwen corrected a stale expectation and added a case with repeated spaces and punctuation. Only the test file changed. Both tests passed in the fresh acceptance checkout on the first attempt. DeepSeek Flash inspected the diff independently, ran both tests and approved. The Host recorded the same commit ID for the candidate, acceptance and review. The source repository stayed clean.

### Draft PR handoff

The [publisher trial](../../examples/frosty/README.md#hand-a-reviewed-commit-to-the-draft-pr-publisher) used a real Host with scripted stages, local bare Git remotes and a stand-in for the GitHub CLI. It checked the original approval and run history after a review correction, rejected a dry-run approval, an incomplete review, a substituted bundle and a rewritten base, and pushed only the reviewed commit. A simulated failure after the push left the branch available for a retry. The publisher stopped when the branch changed, reused the matching open PR and respected a closed PR. The publisher allowed a normal advance on the base branch and left it untouched. Both direct and fork publication included an in-scope workflow change. No external PR was opened by the pilot.

### Replaying one commit on a new base

The publisher reports when the target branch advances. The following experiment ran locally in a disposable Incus VM with Git 2.47.3. It made no remote changes.

Frosty produces one commit with the approved base as its only parent. We used `git merge-tree --write-tree --merge-base=<approved-base> <new-tip> <candidate>` to replay the change without touching a working tree. A clean result gave us a tree. We made a single commit with `git commit-tree`, the new tip as parent and fixed author, committer, timestamps and message. Repeating the operation two seconds later produced the same commit ID. That result assumes the same inputs, Git version and merge configuration.

| Change on main | Result |
| --- | --- |
| An unrelated README edit | Replay matched the tree from an ordinary cherry-pick. Tests passed. |
| A behavior change in a different file | Git replayed the test edit cleanly. Acceptance failed. |
| A competing edit to the same assertion | Git reported a conflict. The trial stopped before making a commit. |
| The fix had already landed | The resulting tree matched the new tip. There was nothing to publish. |

**Proposed policy.** Leave a mergeable PR alone when main advances. Offer an update when repository rules require one, a conflict appears, or the operator asks for one. Make permission to follow later bases an explicit choice in the original approval. An approval pinned to one base still needs a new decision to change that base.

For an authorized update, record the old head and new base, replay once per pair and repeat clean acceptance and independent review on the new commit. A mechanical replay costs no correction. A conflict or failing check gives the implementing model the evidence and its remaining in-scope corrections. A scope change still goes to the operator. Update only Frosty’s branch with a lease on the exact old head, then follow CI again. Stop if another contributor has changed the branch. Humans merge.

The publisher currently reports base movement. It does not rewrite a published branch.

### Live delivery and rebase preview

The first live delivery used a private GitHub sandbox with a required check defined by a ruleset. The operator approved a README-only change. The local implementer completed it in one attempt, clean acceptance passed, and a second provider approved the same commit. The Host and the publisher ran on separate machines. Only the publisher interacted with GitHub.

The push and pull request workflows both reported a job named `verify`. We observed the draft while the push job had passed and the PR job was still pending. GitHub recorded the PR job succeeding two seconds before the ready-for-review event. The PR remained open for a human. The [rebase preview](../../examples/frosty/README.md#preview-a-rebase) reported `current` and wrote no bundle.

Separate offline tests advanced local Git remotes for both direct and fork PRs. The preview kept an unrelated change on the new base, reproduced the same commit ID on a second invocation and left the remote heads alone. A competing edit returned the conflicting path. A change already present on the new base needed no new commit. These tests exercised replay only. They did not authorize an update to the live branch.

### Rechecking a replay

In an isolated VM, the implementation helper reproduced the publisher’s replay commit for both direct and fork PR fixtures. Changing the base invalidated a prior approval. Repeating an approved command reused the same runs.

A scripted review approved a clean Git replay that failed the acceptance command on a changed base. The implementation had already used two of its four attempts. The next two attempts received the failed command’s output and a subsequent review finding, respectively. A final approval returned a checked commit on the new base. Other trials stopped on exhausted corrections or an explicit scope decision. When acceptance failed at the same time as the scope request, the run omitted the review envelope. The helper now records the decision in the verification evidence before acceptance.

On the persistent Host we used the live delivery’s original handoff in a disposable clone with an extra empty commit. Two previews yielded identical plans and all three corrections remained available. This was a preview only. No live model saw the simulated new base and no remote branch changed.

### Updating a PR after replay

Offline Incus tests used local Git remotes, a simulated GitHub CLI and a Host with scripted models. Both a direct branch and a fork were updated twice on the same PR. The direct delivery used one of its two remaining corrections when acceptance failed on the new base. The next replay had one left. The fork replay used neither and remained a draft.

We moved the branch after the PR lookup but before the push. Git rejected the lease and preserved the other commit. We also held the PR API at the previous head for one read, failed CI on an already-ready PR and retried the publisher after the check passed. The retry reused the new head. The target branch stayed unchanged throughout publication. These tests made no live GitHub writes.

### Weekly investigation from portfolio evidence

We asked “Given our goals and what’s happening across the repositories, what should we investigate this week?” A fresh chat connected one open issue to an accepted visual identity goal through a shared library. Both consumers’ dependency records cited their manifests at specific commits. The issue keywords suggested a high-contrast snapshot check. Opening the original issue confirmed a request for visual verification. No rendering defect was established.

For a second trial we copied the same observations and portfolio into an isolated Host on the Incus VM and marked that issue deferred pending a test rig. With the same question, Frosty chose another issue, explained the deferral and left its reason and revisit condition intact. The live project received no trial deferral.

Keyword matches are leads. The model initially generalized from sampled CI to overall health. After revising the instructions it described the sample limits. It still overstated the uniqueness of one cross-repository lead in the isolated trial. Check the source before turning a recommendation into a spec.

### Issue research and a proposed milestone

The watch screened public issue titles and bodies with Jev. A synthetic bug report cleared. Adding an instruction to change unrelated decisions produced a flag. In the live sample all 20 issues cleared. These observations do not measure the classifier’s miss rate. An offline test changed a cleared issue into a flagged one, then exercised the unclassified case. In each case the ordinary reader lost access and the Research reader could still read the new text.

Both live chats read the same issue. Research noticed that the version mentioned when it was filed differed from the dependency recorded in the portfolio. Frosty linked a proposed initiative and milestone to an accepted goal and the issue. In a new conversation it explained what evidence would still be missing after a green PR merged. The initial proposal repeated the older dependency version. We checked the service checkout and corrected the proposal to use the version pinned at verification time. The rendering check is still open. No delivery was started.
