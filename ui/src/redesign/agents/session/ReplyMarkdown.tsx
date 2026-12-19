import { Markdown, type MarkdownComponents } from "@astryxdesign/core/Markdown";

const REPLY_CLASS = [
  "min-w-0 break-words text-[13px] leading-[1.7] text-[var(--sf-text-1)]",
  "[&_p]:text-[13px] [&_p]:leading-[1.7] [&_p]:text-[var(--sf-text-1)]",
  "[&_li]:text-[13px] [&_li]:leading-[1.7] [&_li]:text-[var(--sf-text-1)]",
  "[&_code]:font-['Geist_Mono',monospace] [&_code]:text-[12px]",
  "[&_a]:text-[var(--sf-running)] [&_a]:underline",
].join(" ");

/**
 * Agent replies can repeat text the agent read from tables, tools or the web, so an image in a
 * reply is shown as a link: loading it automatically would send a request the operator never chose.
 */
const ImageAsLink: NonNullable<MarkdownComponents["image"]> = ({ src, alt }) => (
  <a href={src} target="_blank" rel="noreferrer noopener">
    {alt || src}
  </a>
);

const COMPONENTS: Partial<MarkdownComponents> = { image: ImageAsLink };

/** An agent's reply, rendered as markdown. */
export function ReplyMarkdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <Markdown isStreaming={streaming} density="compact" contentWidth="100%" components={COMPONENTS} className={REPLY_CLASS}>
      {text}
    </Markdown>
  );
}
