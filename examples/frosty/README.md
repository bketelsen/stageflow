# Share Frosty between projects

This walkthrough moves a working agent and the current shape of its findings table into another project. The new project starts with zero rows. Its operator chooses the model and decides when to enable Frosty.

Run the commands from a Stageflow checkout with dependencies installed. Point `STAGEFLOW_URL` at a running Tables-capable Host (default `http://127.0.0.1:3847`). If the Host requires a control token, supply it through `STAGEFLOW_CONTROL_TOKEN`. Use two distinct writable project roots registered on that Host. The paths must make sense on the Host.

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

## Export and review

```bash
bundle=$(mktemp -d)/frosty
node examples/frosty/share.mjs export "$bundle" "$SOURCE"
node examples/frosty/share.mjs inspect "$bundle"
```

The new folder contains `frosty.agent.yaml`, `findings.json` and `SHA256SUMS`. The script reads the source agent’s name and instructions and the current column definitions. The table read may return one source row to the local script. Only column names and types go into the folder. Review the instructions and column names for private content before sending the folder. The checksums detect changes since export. Verify the sender separately.

This example always requests the pilot’s two tool groups, `tables` and `artifacts.write`. It leaves behind the source model, enablement, other grants, schedules, connections, credentials, conversations, approvals and artifact history. Use it for the [Frosty fixture](../../tests/fixtures/agents/frosty.agent.yaml) and edits to its instructions and schema.

## Install and verify

Use your own copy of this script. Inspect the folder before installation. Set `MODEL` to the destination model or omit the last argument to use the project default.

```bash
node examples/frosty/share.mjs inspect "$bundle"
node examples/frosty/share.mjs install "$bundle" "$TARGET" "$MODEL"
```

The Host creates Frosty disabled and then creates the empty table. Use a project with neither a Frosty agent nor a findings table. Each operation is separate. If table creation fails, the disabled agent remains. Inspect the error and finish creating the table with `write_table` using the columns in `findings.json`.

Review the agent in the destination project and enable it there. Ask “Publish the backlog even if it is empty.” Then ask “Track a flaky-test failure in demo/alpha (log 99) and update the report.” The new backlog should have one open finding. Check the original project still shows Alpha deferred and Beta open.
