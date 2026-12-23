const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * Cloud instance-metadata services and other link-local targets. Remote mode is
 * meant for a llama-server on the LAN, never for pointing the probe at IMDS.
 */
const BLOCKED_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "instance-data.ec2.internal",
  "instance-data",
  "100.100.100.200",
]);

function ipv4Parts(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  if (nums.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return null;
  return nums as [number, number, number, number];
}

function isBlockedIpv4(host: string): boolean {
  const parts = ipv4Parts(host);
  if (!parts) return false;
  // 169.254.0.0/16 is IPv4 link-local, which includes every major IMDS address.
  return parts[0] === 169 && parts[1] === 254;
}

/** True for metadata, link-local, and unspecified targets (credentials are already stripped). */
export function isBlockedTarget(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (isBlockedIpv4(host)) return true;
  if (host === "0.0.0.0" || host === "::") return true;
  if (!host.includes(":")) return false;

  // WHATWG URLs canonicalise IPv4-mapped addresses to hex, e.g. ::ffff:a9fe:a9fe.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapped?.[1] && mapped[2]) {
    const high = Number.parseInt(mapped[1], 16);
    const low = Number.parseInt(mapped[2], 16);
    const ipv4 = `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
    if (isBlockedIpv4(ipv4) || ipv4 === "0.0.0.0") return true;
  }

  // fe80::/10 is IPv6 link-local; fd00:ec2::254 is the AWS IPv6 metadata address.
  const firstHextet = Number.parseInt(host.split(":")[0] ?? "", 16);
  if (Number.isFinite(firstHextet) && (firstHextet & 0xffc0) === 0xfe80) return true;
  return host === "fd00:ec2::254";
}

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
  if (isBlockedTarget(new URL(normalized).hostname)) {
    throw new Error(
      "Link-local, unspecified, and cloud metadata endpoints are not allowed as llama-server URLs.",
    );
  }
  if (!allowRemote && !isLoopbackUrl(normalized)) {
    throw new Error(
      "Only loopback llama-server URLs are allowed. Set MOSS_PULSE_ALLOW_REMOTE=1 to reach a server on the network.",
    );
  }
  return normalized;
}

/** Validate a user-supplied OpenAI-compatible Remote API base URL (blocks IMDS/link-local targets). */
export function assertAllowedRemoteApiUrl(value: string): string {
  const normalized = normalizeBaseUrl(value);
  if (isBlockedTarget(new URL(normalized).hostname)) {
    throw new Error(
      "Link-local, unspecified, and cloud metadata endpoints are not allowed as Remote API URLs.",
    );
  }
  return normalized;
}
