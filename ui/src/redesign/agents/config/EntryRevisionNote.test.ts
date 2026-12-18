import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { defaultDefinition } from "../model/definition";
import { AgentDefinitionForm, EntryRevisionNote } from "./AgentDefinitionForm";

describe("EntryRevisionNote", () => {
  it("names the channel or revision an entry point pins, and renders nothing without one", () => {
    expect(renderToStaticMarkup(createElement(EntryRevisionNote, { pin: { channel: "stable" } }))).toContain("stable");
    expect(renderToStaticMarkup(createElement(EntryRevisionNote, { pin: { revision: 3 } }))).toContain("revision");
    expect(renderToStaticMarkup(createElement(EntryRevisionNote, { pin: {} }))).toBe("");
  });
});

it("shows the artifact target instead of a default check-in for scheduled refreshes", () => {
  const definition = { ...defaultDefinition(), schedule: { cron: "0 9 * * 0", refresh_artifact: "overview" } };
  const html = renderToStaticMarkup(createElement(AgentDefinitionForm, {
    mode: "edit", definition, options: {}, issues: [], warnings: [],
  }));
  expect(html).toContain("Scheduled artifact ID");
  expect(html).toContain('value="overview"');
  expect(html).not.toContain("Schedule message");
});
