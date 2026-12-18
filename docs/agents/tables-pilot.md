# Tables for Frosty

**Implementation plan · Stageflow 345b9437 · 18 December 2026**

Give Frosty a backlog that survives a new conversation and a Host restart. Start with one local project agent, two tools and the existing Markdown artifact viewer.

> **The test that matters** — “I deferred that flaky test yesterday. It failed again this morning. Show me the new evidence and remind me why we’re waiting.”

### One conversation, then a fresh start

| Operator request | Observable result |
|---|---|
| “Track these two findings.” | Frosty records a flaky test in each of two synthetic repositories, Alpha and Beta. The first dated report shows two open findings. |
| “Defer Alpha until the next release. The fix depends on the new runner.” | Frosty adds a reason and a revisit field, updates Alpha and publishes a new report. Beta stays open. No schema editor or extra approval. |
| Restart the Host. In a new chat, give Frosty both findings again with fresh logs. | Two rows remain. Alpha has the new log, the reason and the release reminder. Beta has its new log. The report shows one open and one deferred. |

### How Frosty keeps that promise

Use a stable key per repository and problem, such as `demo/alpha#flaky-test`. On import, update the evidence and set the initial status only when inserting. On an operator request, change the disposition explicitly. Keep this convention in Frosty’s instructions. Other agents can choose their own fields and keys.

Grant `tables` and `artifacts.write` once in the agent definition. Use the normal approval policy with no extra `ask_first` entries. Publish a dated `static.markdown` snapshot from the rows returned by the read tool. If the report fails, fix the read or publication without reimporting the findings.

### Stop here for the pilot

The sample data comes from chat. No GitHub access, scheduler, custom dashboard, application installer or new approval flow. Start with equality filters. Revisit saved SQL when a real report needs joins or aggregation. Keep the sample disposable until archive and restore include table data.

---

## 1. Build in three small changes

### 1 · Store a keyed patch in one transaction

Add an internal `TableStore` in `src/tables/storePort.ts` with async `read(owner, root, input)` and `write(owner, root, input)`. Keep `RunStore` unchanged. Use a local SQLite adapter under `src/tables/` and the existing `better-sqlite3` dependency. Allowlist only the I/O adapter in the architecture test and document why.

Hash the owner ID and canonical project root together to name a file under `$STAGEFLOW_HOME/tables/`. Store table names and column definitions in one relation and JSON values keyed by (table, row key) in another. Bind names and values as data. Close the connection after each operation. Moving the project changes its store key.

```json
{"table":"findings","columns":{"evidence":"string","status":"string"},
 "rows":[{"key":"demo/alpha#flaky-test","set":{"evidence":"log 17"},
          "on_insert":{"status":"open"}}]}
```

```json
{"table":"findings","columns":{"reason":"string","revisit":"string"},
 "rows":[{"key":"demo/alpha#flaky-test","set":{"status":"deferred",
          "reason":"Waiting for the new runner","revisit":"next release"}}]}
```

**write_table** accepts columns, rows or both. Add optional string, number or boolean fields. Repeating a compatible declaration succeeds. Apply insert defaults first, then patch only supplied fields. Return inserted and updated counts. On a type conflict or unknown field, name the field and roll back the whole call.

**read_table** with no table lists names. With a table, return its columns and rows in key order. Support exact matches such as `where: {status: "deferred"}`, a page limit and an exclusive next-key cursor. An unknown filter field returns a correctable error.

Add the store contract tests in `src/conformance/tableStoreConformance.ts` in this change. Run them against temporary SQLite in `tests/tables.store.test.ts`, including a close and reopen.

### 2 · Register once for the Host and project agent

Wire the store from `src/server/bootstrap.ts` through MCP dependencies and the agent toolkit in `src/agents/hostContext.ts`. Register both handlers in `src/mcp/tableTools.ts` via `tools.ts` and `withToolDefaults`. Add a non-core Tables toolset, one grant group and read/write risks in `src/toolkit/meta.ts`. Update `toolRenames.ts` and the tool inventory tests. Measure the full list before adjusting its byte budget. Keep core unchanged.

### 3 · Bind the project and prove the conversation

In `src/agents/runtime/piRuntime.ts`, follow the `bindAgentArtifactRead` pattern to pin the session root. Pi sees `stageflow_read_table` and `stageflow_write_table`. Use the Host’s agent owner or the direct MCP request owner and existing project resolution. Keep both tools out of anonymous chat via `publicIdentityOnly.ts`. Add Frosty’s fixture, tests and a short usage example with the two calls above.

---

## 2. Use one disposable Incus VM

Run the Host, Pi and tests inside the VM. Leave host mounts, credentials and global Pi out. Run the planned Bash commands from the local checkout after committing the work to test.

### Provision once

Use the cached Debian 13 VM image on this machine. If it expires, use `images:debian/13` and record the new fingerprint. Start with no inherited profiles and one temporary NIC.

```bash
set -euo pipefail
vm="sf-tables-$(date +%s)-$$"
rev=$(git rev-parse HEAD)
echo "Testing $rev on $vm"
incus init local:f7ac8187f8c7 "$vm" --vm --no-profiles <<'VM'
config: {limits.cpu: "4", limits.memory: 7GiB}
devices:
  root: {type: disk, pool: default, path: /, size: 20GiB}
  eth0: {type: nic, network: incusbr0}
VM
start_guest() {
  incus start "$vm"
  for attempt in {1..60}; do
    if incus exec "$vm" -- true 2>/dev/null; then return 0; fi
    sleep 2
  done
  return 1
}
start_guest
incus exec "$vm" -- bash -ec '
  apt-get update
  apt-get install -y --no-install-recommends nodejs npm build-essential python3 ca-certificates git
  npm install -g node@22
  useradd -m -s /bin/bash pilot
  runuser -u pilot -- mkdir /home/pilot/src'
pilot() {
  incus exec "$vm" -T --cwd /home/pilot/src -- runuser -u pilot -- \
    env -i HOME=/home/pilot USER=pilot PATH=/usr/local/bin:/usr/bin:/bin "$@"
}
git archive "$rev" | pilot tar -xf -
pilot node --version
pilot npm ci --legacy-peer-deps --no-audit --no-fund
incus stop "$vm"
incus config device remove "$vm" eth0
incus snapshot create "$vm" ready
start_guest
incus config show "$vm" --expanded
```

### Keep the repository fixtures intact

The tracked `.mcp.json` supports manual MCP examples. The adapter test invokes `examples/stage-mcp/echo-mcp.mjs` directly. Keep both at their original paths under `/home/pilot/src`. Use `mkdtemp` under the guest’s `/tmp` for Frosty’s project, outside the source tree. The offline VM should have just its root disk configured and no external network interface.

---

## 3. Prove it works offline

### Exercise a real session

In `tests/tables.frosty.test.ts`, inject a scripted `ModelAccess` using the `createFauxCore` pattern in `tests/agents.toolExecutor.test.ts`. Drive the Host through the normal agent chat controller, approval gate, Pi session and artifact store. Script the model’s tool choices. Build the report from the actual read result so canned text cannot hide a lost row.

Use the guest project and the temporary homes from `tests/setup/credentialHomePin.ts`. Plant a test skill in the guest Pi agent directory’s `skills/` and declare local echo in the temporary project’s `.mcp.json` by absolute path. Attach neither to Frosty. Close and recreate the Host with the same project and Stageflow home, then open a **new session**. No replay of the first chat or VM restore during this test.

| Check | Evidence to capture |
|---|---|
| Isolation | In the adapter test, the explicitly attached local fixture exposes `echo_echo`. Inspect Frosty’s Pi tool list and loader output. Expect both Tables tools, `publish_artifact`, zero external MCP tools and no discovered skills. Allow internal `working_state`. |
| Conversation | Read back the dated artifact and rows after restart. Verify both new log IDs, Alpha’s reason and reminder, Beta’s open status and zero approval requests across all turns. |
| Error recovery | Request an unknown filter field, then correct it. The last published snapshot remains readable and the corrected filter returns only Alpha. |
| Store and grants | Test replay, rollback, paging and isolation across owners and projects. A different project argument cannot redirect the agent. Without the grant, neither tool is offered. |

### Run focused checks in the same shell

```bash
pilot npm run typecheck
pilot ./node_modules/.bin/vitest run --maxWorkers=2 \
  tests/tables.{store,frosty}.test.ts tests/architecture.boundaries.test.ts \
  tests/agent.piAdapter.mcp.realAdapter.test.ts tests/agent.piSessionAssembly.test.ts \
  tests/agents.{piRuntime,artifacts,evalGate,publicTools}.test.ts \
  tests/toolkit{,.renames}.test.ts tests/mcp.{toolsets,toolsets.parse,toolsList}.test.ts
```

Save the tested revision, tool and skill inventory, test output and final report. The scripted run proves the wiring. Use the optional Qwen trial to see how Frosty handles the same task in ordinary conversation.

For an independent rerun, stop the VM, run `incus snapshot restore "$vm" ready` and call `start_guest`. If skipping the live trial, remove this run’s VM after collecting results with `incus delete --force "$vm"`.

---

## 4. Try the same conversation with Qwen

**Optional manual trial.** Can Frosty choose a stable key, update only the evidence and publish an accurate report without being told which tools to call? Automated checks stay offline and independent of model availability.

### Reuse the clean guest

Save the offline results. Restore the snapshot and reconnect the VM. Replace `qwen.example:8731` in both examples with your local server’s address.

```bash
incus stop "$vm"
incus snapshot restore "$vm" ready
incus config device add "$vm" eth0 nic network=incusbr0
start_guest
pilot node -e 'fetch("http://qwen.example:8731/v1/models")
  .then(async r => console.log(r.status, await r.text()))'
```

Use the ID advertised by the server. The local endpoint reports `halogen-qwen3.8-flash-next`.

### Point only the guest at the local model

Set `STAGEFLOW_HOME` and `STAGEFLOW_CREDENTIAL_HOME` to one fresh guest directory. Put this in `agent/models.json`. For this local server, the guest’s `agent/auth.json` can use a placeholder such as `{"localqwen":{"type":"api_key","key":"local"}}`. An empty object won’t activate the provider.

```json
{"providers":{"localqwen":{
  "baseUrl":"http://qwen.example:8731/v1","api":"openai-completions",
  "models":[{"id":"halogen-qwen3.8-flash-next"}]
}}}
```

Build with `pilot npm run build` and `pilot npm run ui:build`. In a fresh guest Git project outside the checkout, use `node /home/pilot/src/dist/cli.js` as `sf`. Run `STAGEFLOW_ENSURE_PROJECT_ROOTS="$PWD" sf ui --no-open` to register the project for publishing. Create and enable Frosty from `tests/fixtures/agents/frosty.agent.yaml` with model `localqwen/halogen-qwen3.8-flash-next`. Use `sf agents chat frosty --message …` and pass `--session` for turn two.

### Give Frosty only the facts

1. “Track flaky-test failures in demo/alpha (log 17) and demo/beta (log 23). Publish the backlog.”
2. “Defer Alpha until the next release because we’re waiting for the new runner. Update the report.”
3. Restart the guest Host and start a new chat. “Flaky-test failed again in demo/alpha (log 42) and demo/beta (log 51). Update the backlog and show me what’s on hold and why.”

Compare the stored rows, tool calls and report with page one. Record any coaching needed. If the result is wrong, use the first incorrect call to decide whether the fix belongs in Frosty’s instructions, tool descriptions or storage. Save the results and remove the guest with `incus delete --force "$vm"`.
