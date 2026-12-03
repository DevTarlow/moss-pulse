/**
 * Minimal, spec-faithful Server-Sent Events parser shared by the llama.cpp
 * client (server side) and the run/telemetry client hooks (browser side).
 */

export interface SseMessage {
  event: string;
  data: string;
  id: string | null;
}

export interface SseParser {
  push(chunk: string): SseMessage[];
  end(): SseMessage[];
}

const DEFAULT_EVENT = "message";

export function createSseParser(): SseParser {
  let buffer = "";
  let eventName = "";
  let dataLines: string[] = [];
  let id: string | null = null;
  let sawFirstChunk = false;

  function dispatch(out: SseMessage[]): void {
    if (dataLines.length > 0) {
      out.push({
        event: eventName || DEFAULT_EVENT,
        data: dataLines.join("\n"),
        id,
      });
    }
    eventName = "";
    dataLines = [];
    id = null;
  }

  function processLine(line: string, out: SseMessage[]): void {
    if (line === "") {
      dispatch(out);
      return;
    }
    if (line.startsWith(":")) return;

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "event") eventName = value;
    else if (field === "data") dataLines.push(value);
    else if (field === "id") id = value;
    // "retry" and any unknown field are intentionally ignored.
  }

  function drain(final: boolean): SseMessage[] {
    const out: SseMessage[] = [];
    for (;;) {
      let breakIndex = -1;
      let breakLength = 1;
      for (let i = 0; i < buffer.length; i += 1) {
        const char = buffer[i];
        if (char === "\n") {
          breakIndex = i;
          breakLength = 1;
          break;
        }
        if (char === "\r") {
          // A trailing \r may be the first half of a \r\n split across chunks.
          if (i === buffer.length - 1 && !final) return out;
          breakIndex = i;
          breakLength = buffer[i + 1] === "\n" ? 2 : 1;
          break;
        }
      }
      if (breakIndex === -1) {
        if (final && buffer.length > 0) {
          const line = buffer;
          buffer = "";
          processLine(line, out);
          dispatch(out);
        }
        return out;
      }
      const line = buffer.slice(0, breakIndex);
      buffer = buffer.slice(breakIndex + breakLength);
      processLine(line, out);
    }
  }

  return {
    push(chunk: string): SseMessage[] {
      if (!sawFirstChunk) {
        sawFirstChunk = true;
        if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
      }
      if (chunk.length === 0) return [];
      buffer += chunk;
      return drain(false);
    },
    end(): SseMessage[] {
      return drain(true);
    },
  };
}

/** Serialize one SSE event, used by the server for run/telemetry/log streams. */
export function serializeSseEvent(event: string, data: unknown): string {
  const payload = JSON.stringify(data);
  const safeEvent = event.replace(/[^\w.-]/g, "");
  return `event: ${safeEvent}\ndata: ${payload}\n\n`;
}
