# Frosty roadmap

Frosty helps an operator decide what matters across repositories, understand why, and deliver changes. A successful PR can leave the underlying goal unresolved. Keep that distinction visible in planning and reports.

**Next user outcome** — Take one proposed milestone from the daily dashboard through a real delivery. Check what changed for users after the PR, record the evidence and revisit the goal. The operator decides what to adopt, defer or draft. Keep dependencies advisory and approval tied to an exact delivery plan.

| Order | Outcome | State |
| --- | --- | --- |
| 1 | Remember findings across chats, revise reports, schedule refreshes and restore data | Working |
| 2 | Observe GitHub activity and flag repositories needing attention | [Add public watches directly in chat](../../examples/frosty/README.md#ask-frosty-to-watch-repositories). Watch-only repositories stay outside the delivery roster. |
| 3 | Implement approved specs, verify, correct, independently review and publish | The operator worker follows approval through publication and CI. The [publisher attaches screenshot evidence](../../examples/frosty/README.md#publish-screenshot-evidence) without spending coding attempts. Humans merge. |
| 4 | Explain repository purpose, overlapping groups, relationships, goals and decisions | [Live and advisory](../../examples/frosty/README.md#give-frosty-portfolio-context). Tested impact analysis and product direction in fresh chats. |
| 5 | Discover and recommend work in context | [Working in chat](../../examples/frosty/README.md#ask-what-to-investigate-this-week). Uses sampled activity, deferrals, goals and [screened issue text](../../examples/frosty/README.md#read-issue-titles-and-bodies). Read-only Research covers flagged and unclassified issues. |
| 6 | Plan by initiative, milestone and outcome | [First proposal saved](../../examples/frosty/README.md#plan-by-outcome). A fresh chat distinguished missing evidence from CI and merge status. Capacity and evidence reviews are advisory. Reassess real outcomes after delivery. |
| 7 | Make the dashboard and conversation actionable | [Daily review](../../examples/frosty/README.md#set-up-a-daily-review) opens editable chat drafts for direction, evidence, alerts and delivery. [Dispatch](../../examples/frosty/README.md#dispatch-a-batch-from-chat) accepts distinct per-task models, shows exact plans in Inbox and continues unchanged tasks independently. Track batches, CI failures and PR reviews in Daily review. Withdraw pending work or stop before the next task from chat. |
| 8 | Share the application and generalize routines | [Package and update](../../examples/frosty/README.md#package-and-update-frosty) the agent, empty schemas and reusable table reports. Activate and schedule locally. GitHub collection and delivery still use operator workers. |

## Work that starts outside Frosty

[General pipeline work](../../examples/frosty/README.md#build-and-run-pipelines) can start in Frosty's ongoing conversation or be delegated to Partner. Keep delivery approval and publication in the worker.

[Review existing PRs and delegate](../../examples/frosty/README.md#review-an-existing-pr) directly. A private review needs no implementation or publication. The reviewer inspects the diff and returns a verdict with evidence. Frosty and Partner can [inspect GitHub directly](../../examples/frosty/README.md#inspect-github-from-chat), diagnose Actions failures, request failed-job reruns and inspect existing reports. Partner can draft a report from the relevant tables for Frosty to publish. Keep flagged issue text in Research. An actual change to a repository still follows the delivery path.

## Where to resume

The live portfolio keeps the original 40 repositories. Two archived operations repositories remain historical. The 38 active repositories have watches and local checks. A [dedicated worker account on the Host VM](../../examples/frosty/README.md#run-the-workers-on-the-host-vm) can collect watches, review PRs and dispatch approved tasks independently of the workstation. Start at **Agents → Frosty → Live reports → Daily review**. Check watch freshness, choose an outcome with the operator, review the exact proposal in Inbox and leave the merge to a human. A repository can matter to a decision even if the operator never intends to run a delivery there. The example installer starts empty. Local model choices, batch launcher and publisher setup belong to the installation.

The inventory and scoped notes are a historical starting point. Reconcile stale assessments in conversation. Keep evidence, aspirations, open questions and accepted decisions distinct. Explain a risk or suggest a better next step without turning context into a veto. Leave room for three in-scope corrections, alternative fixes, rebuttal and questions.

Use the [application design](stageflow-applications.md) for the longer-term direction and [pilot results](tables-pilot-results.md) for experiments. Update this page when a user outcome changes. Keep implementation detail in those notes or the relevant PR.
