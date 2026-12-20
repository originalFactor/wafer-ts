import type { CookieReader } from "./types";
import type { ResponseHeaders } from "./types";

/** A mutable ordered header list preserving caller casing. */
export type HeaderList = [string, string][];

/** Runtime guard for Headers-like iterables. */
function isHeadersLike(value: unknown): value is Headers {
  return (
    typeof value === "object" &&
    value !== null &&
    "forEach" in value &&
    typeof value.forEach === "function"
  );
}

/** Convert a HeadersInit form into an ordered tuple list. */
export function normalizeHeadersInit(init?: HeadersInit): HeaderList {
  if (!init) return [];
  if (Array.isArray(init)) {
    const out: HeaderList = [];
    for (const entry of init) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const name: unknown = entry[0];
      const value: unknown = entry[1];
      if (typeof name === "string" && typeof value === "string") {
        out.push([name, value]);
      }
    }
    return out;
  }
  if (isHeadersLike(init)) {
    const out: HeaderList = [];
    init.forEach((value, key) => {
      out.push([key, value]);
    });
    return out;
  }
  const out: HeaderList = [];
  if (typeof init === "object" && init !== null) {
    for (const [key, value] of Object.entries(init)) {
      if (typeof value === "string") out.push([key, value]);
    }
  }
  return out;
}

/** Merge request headers over defaults case-insensitively, defaults first. */
export function mergeHeaders(
  defaults: readonly [string, string][],
  overrides: readonly [string, string][],
): HeaderList {
  const out: HeaderList = defaults.map(([name, value]) => [name, value]);
  for (const [name, value] of overrides) {
    const lowered = name.toLowerCase();
    const index = out.findIndex(([existing]) => existing.toLowerCase() === lowered);
    if (index >= 0) {
      out[index] = [name, value];
    } else {
      out.push([name, value]);
    }
  }
  return out;
}

/** Read a header value case-insensitively from an ordered header list. */
export function getHeaderFromList(
  headers: readonly [string, string][],
  name: string,
): string | null {
  const lowered = name.toLowerCase();
  for (const [key, value] of headers) {
    if (key.toLowerCase() === lowered) return value;
  }
  return null;
}

/** Replace or append a header while preserving an existing key's casing. */
export function setHeaderInList(
  headers: HeaderList,
  name: string,
  value: string,
): void {
  const lowered = name.toLowerCase();
  let found = false;
  for (let i = 0; i < headers.length; i += 1) {
    const entry = headers[i];
    if (!entry) continue;
    if (entry[0].toLowerCase() === lowered) {
      if (!found) {
        entry[1] = value;
        found = true;
      } else {
        headers.splice(i, 1);
        i -= 1;
      }
    }
  }
  if (!found) headers.push([name, value]);
}

/** Parse `Cookie` header pairs into name/value entries. */
function parseCookiePairs(header: string): [string, string][] {
  const pairs: [string, string][] = [];
  for (const segment of header.split(";")) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const equals = trimmed.indexOf("=");
    if (equals <= 0) continue;
    const name = trimmed.slice(0, equals).trim();
    const value = trimmed.slice(equals + 1).trim();
    if (!name) continue;
    pairs.push([name, value]);
  }
  return pairs;
}

/** Build the effective request header list including jar cookies. */
export function buildRequestHeaders(
  defaults: readonly [string, string][],
  requestHeaders: readonly [string, string][],
  jar: CookieReader | null,
  url: string,
): HeaderList {
  const headers = mergeHeaders(defaults, requestHeaders);
  if (!jar) return headers;
  let urlObj: URL;
  try {
    urlObj = new URL(url);
  } catch {
    return headers;
  }
  const jarCookies = jar.getCookies(urlObj);
  if (jarCookies.length === 0) return headers;
  const jarNames = new Set(jarCookies.map((cookie) => cookie.name));
  const callerCookie = getHeaderFromList(headers, "cookie");
  const mergedPairs: [string, string][] = jarCookies.map((cookie) => [
    cookie.name,
    cookie.value,
  ]);
  if (callerCookie) {
    for (const pair of parseCookiePairs(callerCookie)) {
      if (!jarNames.has(pair[0])) mergedPairs.push(pair);
    }
  }
  const cookieValue = mergedPairs.map(([name, value]) => `${name}=${value}`).join("; ");
  setHeaderInList(headers, "Cookie", cookieValue);
  return headers;
}

/** Split a combined Set-Cookie header only where a new `name=` pair starts. */
export function splitCombinedSetCookie(value: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] !== ",") continue;
    const rest = value.slice(i + 1);
    if (/^\s*[^;,\s=]+\s*=/.test(rest)) {
      const piece = value.slice(start, i).trim();
      if (piece) out.push(piece);
      start = i + 1;
    }
  }
  const last = value.slice(start).trim();
  if (last) out.push(last);
  return out;
}

/** Collect individual Set-Cookie values from response headers. */
export function collectSetCookies(headers: ResponseHeaders): string[] {
  if (typeof headers.getSetCookie === "function") {
    const values = headers.getSetCookie();
    if (Array.isArray(values) && values.length > 0) {
      return values.filter((value) => typeof value === "string" && value.length > 0);
    }
    if (Array.isArray(values) && values.length === 0) {
      // Some adapters return an empty array when no Set-Cookie is present.
      return [];
    }
  }
  const combined = headers.get("set-cookie");
  if (!combined) return [];
  return splitCombinedSetCookie(combined);
}
