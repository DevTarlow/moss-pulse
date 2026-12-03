import { memo, useDeferredValue, useMemo } from "react";

interface Block {
  type: "text" | "code";
  content: string;
  lang?: string;
}

const FENCE_PATTERN = /```([A-Za-z0-9_+-]*)[ \t]*\n?/g;

export function splitFencedBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let cursor = 0;

  for (;;) {
    FENCE_PATTERN.lastIndex = cursor;
    const match = FENCE_PATTERN.exec(text);
    if (!match || match.index === undefined) break;

    const start = match.index;
    const language = match[1] ?? "";
    const contentStart = start + match[0].length;
    const close = text.indexOf("```", contentStart);
    const end = close === -1 ? text.length : close;

    if (start > cursor) blocks.push({ type: "text", content: text.slice(cursor, start) });
    blocks.push({
      type: "code",
      content: text.slice(contentStart, end).replace(/\n$/, ""),
      ...(language ? { lang: language } : {}),
    });

    if (close === -1) {
      cursor = text.length;
      break;
    }
    cursor = close + 3;
  }

  if (cursor < text.length) blocks.push({ type: "text", content: text.slice(cursor) });
  return blocks;
}

export const RichText = memo(function RichText({ text }: { text: string }) {
  const deferredText = useDeferredValue(text);
  const blocks = useMemo(() => splitFencedBlocks(deferredText), [deferredText]);
  return (
    <div className="space-y-3">
      {blocks.map((block, index) =>
        block.type === "code" ? (
          <div key={index} className="overflow-hidden rounded-[6px] border border-line bg-surface-2">
            {block.lang ? (
              <div className="border-b border-line-soft px-2.5 py-1 font-mono text-[9px] uppercase tracking-[0.1em] text-ink-faint">
                {block.lang}
              </div>
            ) : null}
            <pre
              tabIndex={0}
              role="region"
              aria-label={block.lang ? `${block.lang} code block` : "Code block"}
              className="overflow-x-auto px-3 py-2 font-mono text-[11px] leading-[1.6] text-ink"
            >
              <code>{block.content}</code>
            </pre>
          </div>
        ) : (
          <div key={index} className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.75] text-ink">
            {block.content}
          </div>
        ),
      )}
    </div>
  );
});
