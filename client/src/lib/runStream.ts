import { createSseParser } from "@shared/sse";

export async function consumeSseStream(
  response: Response,
  onMessage: (event: string, data: string) => void,
): Promise<void> {
  if (!response.body) throw new Error("Streaming responses are not supported in this browser.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser();

  const consume = (chunk: string): void => {
    for (const message of parser.push(chunk)) onMessage(message.event, message.data);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      consume(decoder.decode(value, { stream: true }));
    }
    consume(decoder.decode());
    for (const message of parser.end()) onMessage(message.event, message.data);
  } finally {
    reader.releaseLock();
  }
}
