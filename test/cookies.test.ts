import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CookieJar,
  createClient,
  createFetchTransport,
  type FetchResponse,
  type ResponseHeaders,
} from "../src/index";
import { createMockFetch, makeResponse } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
});

function plainHeaders(values: Record<string, string>): ResponseHeaders {
  const lower: Record<string, string> = {};
  const entries: [string, string][] = [];
  for (const [key, value] of Object.entries(values)) {
    const normalized = key.toLowerCase();
    lower[normalized] = value;
    entries.push([normalized, value]);
  }
  return {
    get(name) {
      return lower[name.toLowerCase()] ?? null;
    },
    has(name) {
      return name.toLowerCase() in lower;
    },
    forEach(callback) {
      for (const [key, value] of entries) callback(value, key);
    },
    entries() {
      return entries[Symbol.iterator]();
    },
  };
}

function plainResponse(
  body: string,
  headers: ResponseHeaders,
  status = 200,
  url = "",
): FetchResponse {
  const response: FetchResponse = {
    status,
    statusText: status === 200 ? "OK" : "",
    ok: status >= 200 && status < 300,
    url,
    headers,
    body: null,
    async text() {
      return body;
    },
    async json() {
      return JSON.parse(body) as unknown;
    },
    async arrayBuffer() {
      return new ArrayBuffer(0);
    },
    clone() {
      return plainResponse(body, headers, status, url);
    },
  };
  return response;
}

describe("CookieJar parsing and scoping", () => {
  it("stores host-only and domain cookies with correct scoping", () => {
    const jar = new CookieJar();
    jar.setCookie("host=1; Path=/", "https://www.example.com/");
    jar.setCookie("dom=2; Domain=.Example.COM; Path=/", "https://www.example.com/");
    jar.setCookie("rejected=3; Domain=evil.com; Path=/", "https://www.example.com/");
    jar.setCookie("partial=4; Domain=ample.com; Path=/", "https://www.example.com/");

    expect(jar.getCookieHeader("https://www.example.com/")).toBe("host=1; dom=2");
    expect(jar.getCookieHeader("https://api.example.com/")).toBe("dom=2");
    expect(jar.getCookieHeader("https://example.com/")).toBe("dom=2");
    expect(jar.getCookieHeader("https://notexample.com/")).toBe("");
    expect(jar.getCookie("rejected", "https://www.example.com/")).toBeUndefined();
    expect(jar.getCookie("partial", "https://www.example.com/")).toBeUndefined();

    const cookies = jar.getCookies("https://www.example.com/");
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toMatchObject({
      name: "host",
      domain: "www.example.com",
      path: "/",
      hostOnly: true,
      secure: false,
      httpOnly: false,
      expiresAt: null,
    });
    expect(cookies[1]).toMatchObject({
      name: "dom",
      domain: "example.com",
      hostOnly: false,
    });
  });

  it("matches paths, default paths and ordering rules", () => {
    const jar = new CookieJar();
    jar.setCookie("root=1; Path=/", "https://example.com/");
    jar.setCookie("docs=2; Path=/docs", "https://example.com/docs/page");
    jar.setCookie("sub=3; Path=/docs/", "https://example.com/docs/page");
    jar.setCookie("def=4", "https://example.com/a/b/c");

    expect(jar.getCookieHeader("https://example.com/docs/page")).toBe(
      "sub=3; docs=2; root=1",
    );
    expect(jar.getCookieHeader("https://example.com/docs")).toBe(
      "docs=2; root=1",
    );
    expect(jar.getCookieHeader("https://example.com/docs2/page")).toBe("root=1");
    expect(jar.getCookieHeader("https://example.com/a/b/x")).toBe("def=4; root=1");
    expect(jar.getCookieHeader("https://example.com/a/c")).toBe("root=1");
    expect(jar.getCookieHeader("https://example.com/")).toBe("root=1");
    expect(jar.getCookie("def", "https://example.com/a/b/x")?.path).toBe("/a/b");

    jar.setCookie("token=root; Path=/", "https://example.com/");
    jar.setCookie("token=docs; Path=/docs", "https://example.com/docs/page");
    expect(jar.getCookie("token", "https://example.com/docs/page")?.value).toBe(
      "docs",
    );
  });

  it("requires https for Secure cookies", () => {
    const jar = new CookieJar();
    jar.setCookie("secure=1; Path=/; Secure; HttpOnly", "https://example.com/");
    jar.setCookie("plain=2; Path=/", "https://example.com/");

    expect(jar.getCookieHeader("https://example.com/")).toBe("secure=1; plain=2");
    expect(jar.getCookieHeader("http://example.com/")).toBe("plain=2");
    expect(jar.getCookie("secure", "https://example.com/")).toMatchObject({
      secure: true,
      httpOnly: true,
    });
  });

  it("ignores malformed cookies and invalid URLs without throwing", () => {
    const jar = new CookieJar();
    expect(() => jar.setCookie("no-equals", "https://example.com/")).not.toThrow();
    expect(() => jar.setCookie("=nope; Path=/", "https://example.com/")).not.toThrow();
    expect(() =>
      jar.setCookie("bad\nname=1; Path=/", "https://example.com/"),
    ).not.toThrow();
    expect(() => jar.setCookie("x=1", "not a url")).not.toThrow();
    expect(() => jar.setCookie("   ", "https://example.com/")).not.toThrow();

    jar.setCookie("good=1; Path=/; Unknown=whatever", "https://example.com/");
    expect(jar.getCookieHeader("https://example.com/")).toBe("good=1");
    expect(jar.getCookies("not a url")).toEqual([]);
  });

  it("returns copies and clears all cookies", () => {
    const jar = new CookieJar();
    jar.setCookie("a=1; Path=/", "https://example.com/");
    const single = jar.getCookie("a", "https://example.com/");
    const list = jar.getCookies("https://example.com/");
    expect(single?.value).toBe("1");
    expect(list).toHaveLength(1);
    Reflect.set(list[0] as object, "value", "changed");
    if (single) Reflect.set(single as object, "value", "changed");
    expect(jar.getCookie("a", "https://example.com/")?.value).toBe("1");

    jar.clear();
    expect(jar.getCookieHeader("https://example.com/")).toBe("");
    expect(jar.getCookies("https://example.com/")).toEqual([]);
  });
});

describe("CookieJar expiration", () => {
  it("honors Max-Age and Expires with lazy deletion", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-01-01T00:00:00.000Z"));
    const jar = new CookieJar();
    jar.setCookie("short=1; Max-Age=10; Path=/", "https://example.com/");
    jar.setCookie(
      "future=2; Expires=Thu, 02 Jan 2025 00:00:00 GMT; Path=/",
      "https://example.com/",
    );
    jar.setCookie("session=3; Expires=not-a-date; Path=/", "https://example.com/");
    expect(jar.getCookieHeader("https://example.com/")).toBe(
      "short=1; future=2; session=3",
    );

    vi.advanceTimersByTime(9_000);
    expect(jar.getCookieHeader("https://example.com/")).toContain("short=1");

    vi.advanceTimersByTime(2_000);
    expect(jar.getCookie("short", "https://example.com/")).toBeUndefined();
    expect(jar.getCookieHeader("https://example.com/")).toBe(
      "future=2; session=3",
    );

    vi.setSystemTime(new Date("2025-01-03T00:00:00.000Z"));
    expect(jar.getCookieHeader("https://example.com/")).toBe("session=3");
    const remaining = jar.getCookies("https://example.com/");
    expect(remaining.map((cookie) => cookie.name)).toEqual(["session"]);
    expect(remaining[0]?.expiresAt).toBeNull();
  });

  it("gives Max-Age precedence and deletes on non-positive Max-Age or past Expires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-01-01T00:00:00.000Z"));
    const jar = new CookieJar();

    jar.setCookie("a=old; Path=/; Max-Age=60", "https://example.com/");
    jar.setCookie("keep=1; Path=/other", "https://example.com/");
    jar.setCookie(
      "a=new; Path=/; Max-Age=10; Expires=Wed, 21 Oct 2015 07:28:00 GMT",
      "https://example.com/",
    );
    expect(jar.getCookie("a", "https://example.com/")?.value).toBe("new");

    jar.setCookie("a=gone; Path=/; Max-Age=0", "https://example.com/");
    expect(jar.getCookie("a", "https://example.com/")).toBeUndefined();
    expect(jar.getCookie("keep", "https://example.com/other")?.value).toBe("1");

    jar.setCookie("c=1; Path=/; Max-Age=10", "https://example.com/");
    jar.setCookie(
      "c=; Path=/; Max-Age=-1; Expires=Thu, 02 Jan 2025 00:00:00 GMT",
      "https://example.com/",
    );
    expect(jar.getCookie("c", "https://example.com/")).toBeUndefined();

    jar.setCookie("d=1; Path=/", "https://example.com/");
    expect(jar.getCookie("d", "https://example.com/")?.value).toBe("1");
    jar.setCookie(
      "d=2; Path=/; Expires=Wed, 21 Oct 2015 07:28:00 GMT",
      "https://example.com/",
    );
    expect(jar.getCookie("d", "https://example.com/")).toBeUndefined();

    jar.setCookie(
      "e=1; Path=/; Max-Age=not-an-int; Expires=Wed, 21 Oct 2015 07:28:00 GMT",
      "https://example.com/",
    );
    expect(jar.getCookie("e", "https://example.com/")).toBeUndefined();
  });
});

describe("Set-Cookie capture through the client", () => {
  it("captures multiple Set-Cookie headers on one response", async () => {
    const mock = createMockFetch(() => {
      const headers = new Headers({ "content-type": "text/html" });
      headers.append("set-cookie", "a=1; Path=/");
      headers.append("set-cookie", "b=2; Path=/");
      return new Response("<html>ok</html>", { status: 200, headers });
    });
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    await client.fetch("https://example.com/");
    expect(client.cookies).toBeInstanceOf(CookieJar);
    expect(client.cookies?.getCookieHeader("https://example.com/")).toBe("a=1; b=2");
  });

  it("splits a combined Set-Cookie fallback without breaking Expires commas", async () => {
    const headers = plainHeaders({
      "content-type": "text/html",
      "set-cookie":
        "a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT; Path=/, b=2; Path=/",
    });
    const mock = createMockFetch(() =>
      plainResponse("<html>ok</html>", headers, 200, "https://example.com/"),
    );
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    await client.fetch("https://example.com/");
    expect(client.cookies?.getCookieHeader("https://example.com/")).toBe("a=1; b=2");
  });

  it("retains acw_tc alongside acw_sc__v2 in the jar", async () => {
    const arg1 = "0123456789abcdef0123456789abcdef01234567";
    const page = `<html><script>var arg1='${arg1}'; acw_sc__v2();</script></html>`;
    const mock = createMockFetch((_request, index) => {
      if (index === 0) {
        return makeResponse({
          status: 403,
          body: page,
          setCookies: ["acw_tc=demo; Path=/"],
        });
      }
      return makeResponse({ status: 200, body: "ok" });
    });
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    await client.fetch("https://example.com/");
    const header = client.cookies?.getCookieHeader("https://example.com/") ?? "";
    expect(header).toContain("acw_tc=demo");
    expect(header).toContain(
      "acw_sc__v2=d2c7186598ab1a508a4f6064e4fa746323ab17c6",
    );
  });
});
