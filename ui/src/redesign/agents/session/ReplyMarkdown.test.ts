import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReplyMarkdown } from "./ReplyMarkdown";

function render(text: string): string {
  return renderToStaticMarkup(createElement(ReplyMarkdown, { text }));
}

describe("ReplyMarkdown", () => {
  it("renders an agent reply's markdown instead of showing the syntax", () => {
    const html = render("Two **open** findings:\n\n- `flaky-tests`\n- [docs](https://example.com/docs)\n\n| key | state |\n| --- | --- |\n| a | open |");
    expect(html).toContain("<strong");
    expect(html).toContain("<li");
    expect(html).toContain("<code");
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain("<table");
    expect(html).not.toContain("**open**");
  });

  it("shows an image as a link instead of loading it", () => {
    const html = render("![status](https://tracker.example/pixel.png?d=secret)");
    expect(html).not.toContain("<img");
    expect(html).toContain('href="https://tracker.example/pixel.png?d=secret"');
    expect(html).toContain(">status</a>");
  });

  it("does not turn a javascript: link into a link", () => {
    expect(render("[click](javascript:alert(1))")).not.toContain("javascript:");
  });
});
