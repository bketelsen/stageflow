# Stageflow Applications

**Design proposal · Draft 0.2 · 18 December 2026**

An operator gives a Stageflow agent an ongoing responsibility. The agent builds tools, workflows and a dashboard around shared data. When the work changes, the operator can describe the change in a sentence. Someone else can install the resulting application with their own data and permissions.

> **Decision requested.** Build one useful feature first. Let a local project agent maintain a backlog across conversations, change its structure and report on it without asking permission for every edit. Decide what to build next from that experience.

### The first conversation

“Frosty, track the findings from these two repositories.” Frosty creates a table, imports a few sample findings and publishes a backlog in the existing console.

“Defer the flaky test until the next release. Show me why things are on hold.” Frosty adds a field, updates the finding and republishes the overview. The operator never opens a schema editor.

Restart Stageflow. Give Frosty the same findings with new evidence. The deferred item stays deferred. Its evidence changes. The refreshed report explains why it is still on hold.

### What would make the pilot a success?

- The operator can do the whole exercise in conversation after granting project data access once. **No additional approval prompts** for the work above.
- A second pass over the sample findings preserves human decisions. A bad report query is easy to fix and leaves those records intact.
- The operator can point to something useful that would otherwise have required a spreadsheet or another service.

### What changed after review

Draft 0.1 bundled a new data store, isolation, packaging, upgrades and recovery into one pilot. This draft starts with Tables in an ordinary project. Sharing remains a product commitment. Broader automation and live delivery have their own milestones. Existing standalone projects keep working as they do today.

---

## 1. Give the agent useful data tools

**Proposed first change.** Add project tables and a small set of tools for the agent to describe data, create or extend tables, read and update records, and save and run named queries. Use the existing project agent, chat and artifact viewer. A new application shell can wait.

### One example, two ways to use the data

| Request | What happens |
|---|---|
| “Remember this finding.” | A structured upsert uses the repository and a stable problem key. On rediscovery, Frosty updates evidence and preserves the operator’s disposition. |
| “Add a reason and revisit date.” | Add optional fields without rewriting old records. A repeated request for the same fields succeeds without creating duplicates. |
| “What’s blocked across the portfolio?” | A saved SQLite query groups findings by repository and reason. Frosty publishes the results as a dated table or Markdown artifact. |
| “That grouping isn’t useful.” | Edit the query and refresh the report. Keep the last working report available if the new query fails. |

The agent gets the project from its session. The operator can grant access to the project's tables once. That covers future fields and queries.

The first report is a snapshot. Later, a read-only function can run the saved query for a live artifact. That requires table access in the function broker and a binding on the owning agent. Keep the snapshot’s timestamp visible and refresh after changes. A blank new project should produce a useful empty view.

### Keep the storage decision small

Start with a Host-managed SQLite file per owner and project behind a storage adapter. Keep data outside the package. Use typed writes for constraints and transactions. Let agents use familiar SQL, including joins and aggregates, for named, parameterized reads. Declare SQLite as a dependency when sharing those queries.

Run authored SQL off the Host event loop with cancellation and a result bound. Enforce read access in the engine against the intended data. If the driver lacks the necessary controls, ship structured queries first and add SQL independently. A report feature should never hold up recordkeeping.

---

## 2. Let ordinary work proceed

**Default to doing the work the operator delegated.** Ask when the requested action needs new authority or crosses an existing human decision. Explain what would change. If one operation is unavailable, finish the useful parts that remain.

| Situation | Expected behavior |
|---|---|
| Frosty adds a table, revises a query or updates the overview. | Apply it under existing grants. Show a brief summary and a way to inspect the change. |
| A new report mentions a missing column. | Return the relevant error to Frosty. Let it repair the report. Other tables and reports keep working. |
| Frosty proposes sending the report to a new destination. | Finish the report. Request the missing destination permission only if sending is needed. Remember the operator’s chosen scope. |
| An operator edits a project file in Git. | Keep normal file-based authoring. Reuse the affected resource’s loader and show any error there. No application-wide publish ceremony. |

### What Stageflow can enforce today

The project agent’s own tool grants and approval rules apply to its calls. Agent-management checks limit what it can grant another agent. Pi stages have their own tools, including shell access. Stageflow does not carry the author’s restrictions through every generated pipeline, function or trigger.

Use a trusted local project for the pilot. Give its agent the new project data tools and existing artifact publishing. Use sample findings. The demo needs no shell, raw file writes, trigger edits or run control. Existing trusted workflows remain available under their normal rules. Project separation alone cannot contain arbitrary local processes.

### When Frosty starts authoring executable work

Keep YAML declarations and attachment grants. Add an operator-controlled permission limit outside generated files where execution needs one. Check the actual effect at execution time, even for delayed work. A pinned run keeps its code. A revoked permission stays revoked. A definition can request access. It cannot grant itself access.

Before adding a blocking check, name the failure it prevents and the ordinary task it must still allow. If the concern is quality or preference, prefer a warning, a preview or an undo. If a check blocks legitimate work, fix the check instead of adding another approval.

---

## 3. Share the application people built

**Repository Manager** is a package. **Frostyard** is one installation. **Frosty** is its primary agent. A research group could use the same Stageflow features for papers, open questions and literature reviews.

### Start with an ordinary project

An installation initially maps to an owner and a registered project root. Keep definitions editable on disk. Use an optional section in `stageflow.yaml` for the package name, version, entry agent, overview and required features once a second installation needs them. A directory move may need an explicit data transfer.

| Travels with the package | Stays with the installation |
|---|---|
| Selected agent definitions, table schemas, queries, report templates and synthetic examples. Add functions, workflows, routines and view definitions as the application uses them. | Rows, memory cards, report snapshots, conversations, approvals, jobs, credentials, actual recipients, connection bindings and operator permissions. |

### First portability test

Export the working definitions into a folder or archive with a file inventory and digest. Install into a second local root. Start with empty tables, bind local settings and generate a fresh overview. Change an item there. The first backlog stays unchanged. Run the same exercise on a second Host when testing distribution.

Treat imported code like any other project dependency. Preview included files and requested capabilities before use. Review prompts and examples for embedded private content. Keep execution and schedules inactive until the operator chooses to trust and enable them. Leave unsupported integrations unbound and explain what still works.

### Customization and recovery

Keep the original package alongside local edits. A first updater can show a file diff and preserve local changes on conflict. Apply compatible schema additions once. Show conflicting migrations before applying them. Introduce automatic merging or coordinated releases only when real upgrades justify them.

A package recreates behavior. A backup restores private state. Include the new database in archive and restore handling and demonstrate recovery before relying on it for irreplaceable data. Reverting code cannot undo writes.

---

## 4. Grow from reporting to operations

**Keep the dashboard central.** The intended experience is one place to see what changed, what needs a decision and what can proceed. Chat provides the context behind a row. Stageflow supplies execution history and the Inbox.

### Views and decisions

Start with a read-only live artifact backed by a query. Let the operator discuss or defer a finding through agent chat. Next, add a Host-rendered action beside the view that opens the existing decision or conversation. Keep the embedded program read-only. A direct edit from a dashboard is a separate feature.

The Inbox already handles pipeline gates and agent tool approvals. Try an existing gate for presentation. For delivery, the Host must also retain evidence of the exact approved content. Add another Inbox type only if these decisions cannot be represented clearly.

### When the agent builds its own tools

“Tell me which repos need attention on Sunday.” Frosty can turn its query into a reusable tool, add the overview and schedule the report within delegated access. If access to a private tracker is missing, it can still deliver the local report and label the gap. That is a useful test of autonomy once the operator wants recurring work.

### Routines and costs

A routine performs predictable work without a model call. Start by letting a durable timer invoke a named function for a small batch. Today a trigger targets a pipeline and an agent schedule starts a model turn. A function target is new work.

After downtime, reconcile once against current state. Record progress between batches. Show the last result, next run, failure and costs. Attribute model work to the initiating project and use the operator’s configured providers. Scheduling a routine grants no spending authority.

### Reliable dispatch

When dispatch is needed, claim eligible work and record a pending start together. Reuse the Host’s internal `startRunOnce` with a stable job key and input hash. A restart should recover the original run. External effects such as creating a PR need separate reconciliation.

Pausing an installation stops new starts and timers. Show existing work, open PRs and uncertain sends. Leave the operator in control of cancellation and cleanup. Keep operational details in local history and application content out of product telemetry.

---

## 5. Roadmap and Frostyard adoption

**Only the first row is in the current pilot.** Choose the next outcome based on what the operator needs. Sharing and reporting can advance independently.

| Outcome | Demonstration |
|---|---|
| **1 · Remember work** | Frosty completes the opening conversation, including a schema change, restart and rediscovery, without extra prompts. |
| **2 · Share it** | A clean installation recreates the behavior with empty data. It inherits no credentials or authority. |
| **3 · Operate from a view** | A refreshed dashboard shows current decisions. A stale action reloads the changed record. A failed edit leaves the previous report usable. |
| **4 · Automate a routine** | Frosty builds a scheduled report. It runs without inference. A repeated start after interruption creates one job. |
| **5 · Replace Deliver** | A controlled trial demonstrates the delivery rules below. Keep Deliver available while comparing results. |

### Frostyard’s delivery target

- Approve an exact, immutable specification with repository, base, mode and scope. A scope change needs a new decision. A dry run never pushes.
- Check the base, implement, verify and obtain independent review from a different provider. Allow **three in-scope corrections after the initial attempt**, counted across retries. Every correction repeats both gates.
- Only the trusted publisher can push. It checks that the exact reviewed and verified commit is still current. Publish the draft PR automatically, wait for required CI, then mark it ready. Humans merge.
- Before enabling dispatch, resolve the one-versus-two active jobs per repository question. The export contains both policies. Keep this choice in Frostyard.

### Moving the real portfolio

Rehearse import with automation paused. Preserve decisions as history. Reconcile open jobs against current external status and compare recommendations before switching dispatchers. Run one dispatcher at a time. A merged PR can still leave an initiative open if the evidence falls short.

**Review question.** Would you use the first slice to manage real work? If something is missing, identify the first task you could not complete.
