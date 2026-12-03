const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Normalize a user-supplied llama-server URL, rejecting anything but absolute http(s) URLs. */
export function normalizeBaseUrl(value: string): string {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) throw new Error("A llama-server URL is required.");

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("The llama-server URL must be an absolute http(s) URL, for example http://127.0.0.1:8080.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The llama-server URL must use http or https.");
  }
  if (!url.hostname) throw new Error("The llama-server URL is missing a hostname.");

  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${pathname}`;
}

export function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return LOOPBACK_HOSTS.has(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function assertAllowedBaseUrl(value: string, allowRemote: boolean): string {
  const normalized = normalizeBaseUrl(value);
  if (!allowRemote && !isLoopbackUrl(normalized)) {
    throw new Error(
      "Only loopback llama-server URLs are allowed. Set MOSS_PULSE_ALLOW_REMOTE=1 to reach a server on the network.",
    );
  }
  return normalized;
}
