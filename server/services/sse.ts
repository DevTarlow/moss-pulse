import type { FastifyReply } from "fastify";
import { serializeSseEvent } from "../../shared/sse.js";

export interface SseClient {
  readonly closed: boolean;
  send(event: string, data: unknown): void;
  close(): void;
  onClose(callback: () => void): void;
}

const HEARTBEAT_MS = 15_000;

/** Take over a Fastify reply and speak Server-Sent Events on the raw socket. */
export function attachSse(reply: FastifyReply): SseClient {
  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  raw.flushHeaders?.();

  let closed = false;
  const closeCallbacks = new Set<() => void>();

  const finish = (): void => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    for (const callback of closeCallbacks) {
      try {
        callback();
      } catch {
        // ignore
      }
    }
    closeCallbacks.clear();
    try {
      raw.end();
    } catch {
      // socket already gone
    }
  };

  const heartbeat = setInterval(() => {
    if (closed || raw.writableEnded) return;
    try {
      raw.write(": ping\n\n");
    } catch {
      finish();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  raw.on("close", finish);
  raw.on("error", finish);

  return {
    get closed() {
      return closed;
    },
    send(event: string, data: unknown): void {
      if (closed || raw.writableEnded) return;
      try {
        raw.write(serializeSseEvent(event, data));
      } catch {
        finish();
      }
    },
    close: finish,
    onClose(callback: () => void): void {
      if (closed) callback();
      else closeCallbacks.add(callback);
    },
  };
}
