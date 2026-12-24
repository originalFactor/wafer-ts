import type { CookieReader, StoredCookie } from "./types";

interface CookieRecord {
  readonly cookie: StoredCookie;
  readonly created: number;
}

const DEFAULT_MAX_COOKIES = 2048;
const MAX_COOKIE_VALUE_LENGTH = 8192;

/** Whether a hostname matches a cookie domain per RFC 6265 domain-match. */
function domainMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

/** RFC 6265 default-path from a request pathname. */
function defaultPath(pathname: string): string {
  if (!pathname || !pathname.startsWith("/")) return "/";
  const last = pathname.lastIndexOf("/");
  if (last <= 0) return "/";
  return pathname.slice(0, last);
}

/** Whether a request path matches a cookie path per RFC 6265 path-match. */
function pathMatches(cookiePath: string, requestPath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  if (cookiePath.endsWith("/")) return true;
  return requestPath.charAt(cookiePath.length) === "/";
}

/** Whether a stored cookie matches a parsed URL. */
function cookieMatches(cookie: StoredCookie, url: URL): boolean {
  if (cookie.secure && url.protocol !== "https:") return false;
  const hostname = url.hostname.toLowerCase();
  if (cookie.hostOnly) {
    if (hostname !== cookie.domain) return false;
  } else if (!domainMatches(hostname, cookie.domain)) {
    return false;
  }
  return pathMatches(cookie.path, url.pathname || "/");
}

/** Parse a string or URL input, returning null when malformed. */
function parseUrl(input: string | URL): URL | null {
  try {
    return input instanceof URL ? input : new URL(input);
  } catch {
    return null;
  }
}

/** Parse an integer Max-Age value, returning null when not an integer. */
function parseMaxAge(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** Dependency-free RFC 6265 cookie jar for wafer-ts. */
export class CookieJar implements CookieReader {
  private readonly store = new Map<string, CookieRecord>();
  private readonly maxCookies: number;
  private nextCreated = 0;

  constructor(maxCookies = DEFAULT_MAX_COOKIES) {
    if (!Number.isInteger(maxCookies) || maxCookies <= 0) {
      throw new RangeError("maxCookies must be a positive integer");
    }
    this.maxCookies = maxCookies;
  }

  /** Store a Set-Cookie header scoped to the given request URL. */
  setCookie(setCookieHeader: string, url: string | URL): void {
    const parsedUrl = parseUrl(url);
    if (!parsedUrl) return;
    const header = setCookieHeader.trim();
    if (!header) return;

    const semicolon = header.indexOf(";");
    const pairPart = semicolon >= 0 ? header.slice(0, semicolon) : header;
    const attrsPart = semicolon >= 0 ? header.slice(semicolon + 1) : "";
    const equals = pairPart.indexOf("=");
    if (equals <= 0) return;
    const name = pairPart.slice(0, equals).trim();
    const value = pairPart.slice(equals + 1).trim();
    if (!name || /[\x00-\x20\x7f]/.test(name)) return;
    if (value.length > MAX_COOKIE_VALUE_LENGTH) return;

    let domainAttr: string | null = null;
    let pathAttr: string | null = null;
    let maxAgeRaw: string | null = null;
    let expiresRaw: string | null = null;
    let secure = false;
    let httpOnly = false;

    for (const rawAttr of attrsPart.split(";")) {
      const attr = rawAttr.trim();
      if (!attr) continue;
      const eq = attr.indexOf("=");
      const key = (eq >= 0 ? attr.slice(0, eq) : attr).trim().toLowerCase();
      const attrValue = eq >= 0 ? attr.slice(eq + 1).trim() : "";
      switch (key) {
        case "domain":
          if (attrValue) domainAttr = attrValue;
          break;
        case "path":
          if (attrValue) pathAttr = attrValue;
          break;
        case "max-age":
          maxAgeRaw = attrValue;
          break;
        case "expires":
          expiresRaw = attrValue;
          break;
        case "secure":
          secure = true;
          break;
        case "httponly":
          httpOnly = true;
          break;
        default:
          break;
      }
    }

    const hostname = parsedUrl.hostname.toLowerCase();
    let hostOnly = true;
    let domain = hostname;
    if (domainAttr !== null) {
      const candidate = domainAttr.replace(/^\.+/, "").toLowerCase();
      if (!candidate || !domainMatches(hostname, candidate)) return;
      hostOnly = false;
      domain = candidate;
    }

    let path = defaultPath(parsedUrl.pathname);
    if (pathAttr !== null && pathAttr.startsWith("/")) path = pathAttr;

    const now = Date.now();
    let expiresAt: number | null = null;
    let remove = false;
    let hasMaxAge = false;
    if (maxAgeRaw !== null) {
      const seconds = parseMaxAge(maxAgeRaw);
      if (seconds !== null) {
        hasMaxAge = true;
        if (seconds <= 0) {
          remove = true;
        } else {
          expiresAt = now + seconds * 1000;
        }
      }
    }
    if (!remove && !hasMaxAge && expiresRaw !== null) {
      const parsedExpiry = Date.parse(expiresRaw);
      if (!Number.isNaN(parsedExpiry)) {
        if (parsedExpiry <= now) {
          remove = true;
        } else {
          expiresAt = parsedExpiry;
        }
      }
    }

    const key = `${name}\0${domain}\0${path}`;
    if (remove) {
      this.store.delete(key);
      return;
    }

    const existing = this.store.get(key);
    if (!existing && this.store.size >= this.maxCookies) {
      this.evict();
    }
    const created = existing ? existing.created : this.nextCreated++;
    const cookie: StoredCookie = {
      name,
      value,
      domain,
      path,
      expiresAt,
      secure,
      httpOnly,
      hostOnly,
    };
    this.store.set(key, { cookie, created });
  }

  private evict(): void {
    const now = Date.now();
    for (const [key, record] of this.store) {
      if (record.cookie.expiresAt !== null && record.cookie.expiresAt <= now) {
        this.store.delete(key);
      }
    }
    while (this.store.size >= this.maxCookies) {
      let oldestKey: string | undefined;
      let oldestCreated = Number.POSITIVE_INFINITY;
      for (const [key, record] of this.store) {
        if (record.created < oldestCreated) {
          oldestCreated = record.created;
          oldestKey = key;
        }
      }
      if (oldestKey === undefined) return;
      this.store.delete(oldestKey);
    }
  }

  /** Build a Cookie header value for matching non-expired cookies. */
  getCookieHeader(url: string | URL): string {
    return this.matching(url)
      .map((record) => `${record.cookie.name}=${record.cookie.value}`)
      .join("; ");
  }

  /** Find the longest-path matching cookie with the given name. */
  getCookie(name: string, url: string | URL): StoredCookie | undefined {
    const found = this.matching(url).find((record) => record.cookie.name === name);
    return found ? { ...found.cookie } : undefined;
  }

  /** Return copies of all matching cookies, longest path first. */
  getCookies(url: string | URL): readonly StoredCookie[] {
    return this.matching(url).map((record) => ({ ...record.cookie }));
  }

  /** Remove every cookie from the jar. */
  clear(): void {
    this.store.clear();
  }

  private matching(url: string | URL): CookieRecord[] {
    const parsedUrl = parseUrl(url);
    if (!parsedUrl) return [];
    const now = Date.now();
    const matches: CookieRecord[] = [];
    for (const [key, record] of this.store) {
      const cookie = record.cookie;
      if (cookie.expiresAt !== null && cookie.expiresAt <= now) {
        this.store.delete(key);
        continue;
      }
      if (!cookieMatches(cookie, parsedUrl)) continue;
      matches.push(record);
    }
    matches.sort(
      (a, b) =>
        b.cookie.path.length - a.cookie.path.length || a.created - b.created,
    );
    return matches;
  }
}
