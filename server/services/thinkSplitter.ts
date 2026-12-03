import type { DeltaChannel } from "../../shared/types.js";

const OPEN_TAGS = ["<think>", "<thinking>"];
const CLOSE_TAGS = ["</think>", "</thinking>"];
const ALL_TAGS = [...OPEN_TAGS, ...CLOSE_TAGS];

export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.round(trimmed.length / 4));
}

function longestTagPrefixSuffix(text: string): number {
  let longest = 0;
  for (const tag of ALL_TAGS) {
    const max = Math.min(text.length, tag.length - 1);
    for (let length = max; length > 0; length -= 1) {
      if (text.endsWith(tag.slice(0, length))) {
        if (length > longest) longest = length;
        break;
      }
    }
  }
  return longest;
}

function findFirstTag(text: string, tags: readonly string[]): { index: number; length: number } | null {
  let best: { index: number; length: number } | null = null;
  for (const tag of tags) {
    const index = text.indexOf(tag);
    if (index === -1) continue;
    if (!best || index < best.index || (index === best.index && tag.length > best.length)) {
      best = { index, length: tag.length };
    }
  }
  return best;
}

/**
 * Streaming `<think>` / `</think>` state machine. Text before the opening tag and
 * after the closing tag is final output; everything between is reasoning. Partial
 * tags at chunk boundaries are buffered instead of being emitted as text.
 */
export class ThinkSplitter {
  private mode: DeltaChannel = "output";
  private pending = "";
  private thinkingChars = 0;
  private outputChars = 0;
  private thinkingCount = 0;
  private outputCount = 0;

  constructor(private readonly onDelta: (channel: DeltaChannel, text: string) => void) {}

  get thinkingTokens(): number {
    return this.thinkingCount;
  }

  get outputTokens(): number {
    return this.outputCount;
  }

  get activeChannel(): DeltaChannel {
    return this.mode;
  }

  pushContent(text: string): void {
    if (!text) return;
    this.pending += text;
    this.drain();
  }

  pushReasoning(text: string): void {
    if (!text) return;
    this.emit("thinking", text);
  }

  flush(): void {
    if (!this.pending) return;
    const text = this.pending;
    this.pending = "";
    this.emit(this.mode, text);
  }

  private drain(): void {
    for (;;) {
      const tags = this.mode === "output" ? OPEN_TAGS : CLOSE_TAGS;
      const found = findFirstTag(this.pending, tags);
      if (found) {
        if (found.index > 0) this.emit(this.mode, this.pending.slice(0, found.index));
        this.pending = this.pending.slice(found.index + found.length);
        this.mode = this.mode === "output" ? "thinking" : "output";
        continue;
      }
      const hold = longestTagPrefixSuffix(this.pending);
      const emitLength = this.pending.length - hold;
      if (emitLength <= 0) return;
      const text = this.pending.slice(0, emitLength);
      this.pending = this.pending.slice(emitLength);
      this.emit(this.mode, text);
    }
  }

  private emit(channel: DeltaChannel, text: string): void {
    if (!text) return;
    if (text.trim().length > 0) {
      if (channel === "thinking") {
        this.thinkingChars += text.length;
        this.thinkingCount = Math.max(1, Math.round(this.thinkingChars / 4));
      } else {
        this.outputChars += text.length;
        this.outputCount = Math.max(1, Math.round(this.outputChars / 4));
      }
    }
    this.onDelta(channel, text);
  }
}
