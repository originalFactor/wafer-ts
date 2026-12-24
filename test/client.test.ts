import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  BrowserSolverUnavailableError,
  ChallengeSolveError,
  CookieJar,
  WaferError,
  WaferTimeoutError,
  createClient,
  createFetchTransport,
  type BrowserSolveInput,
  type BrowserSolver,
  type ChallengeDetector,
  type FetchResponse,
  type Solver,
  type Transport,
} from "../src/index";
import {
  asFetchResponse,
  captureError,
  createMockFetch,
  makeResponse,
  readFixture,
} from "./helpers";

const require = createRequire(import.meta.url);
function isInstalled(name: string): boolean {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
}

const patchrightInstalled = isInstalled("patchright");

const ARG1 = "0123456789abcdef0123456789abcdef01234567";
const ACW_VALUE = "d2c7186598ab1a508a4f6064e4fa746323ab17c6";
const ACW_PAGE = `<html><script>var arg1='${ARG1}'; acw_sc__v2();</script></html>`;
const BAXIA_MARKER_BODY =
  "<html><body><script>location.href='/trade/search/_____tmd_____/punish?x5secdata=x'</script><p>_____tmd_____</p></body></html>";
const ALIYUN_CAPTCHA_PAGE = [
  "<!doctype html>",
  '<meta name="aliyun_waf_aa" content="aa">',
  '<meta name="aliyun_waf_bb" content="bb">',
  '<script src="/waf/dynamic.js"></script>',
  '<textarea id="aliyun_waf_fa9faf9f45">payload</textarea>',
  '<textarea id="renderData">var requestInfo = {"sceneId":"scene","token":"waf-token","traceid":"trace","type":"POST"};</textarea>',
].join("");

describe("client pipeline", () => {
  it("detects ACW, solves, and replays once with challenge and solved cookies", async () => {
    const mock = createMockFetch((request, index) => {
      if (index === 0) {
        return makeResponse({
          status: 403,
          body: ACW_PAGE,
          setCookies: ["acw_tc=demo; Path=/"],
        });
      }
      expect(request.url).toBe("https://example.com/page");
      const cookie = request.headers.get("cookie") ?? "";
      expect(cookie).toContain("acw_tc=demo");
      expect(cookie).toContain(`acw_sc__v2=${ACW_VALUE}`);
      return makeResponse({ status: 200, body: "ok" });
    });
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    const response = await client.fetch("https://example.com/page");

    expect(mock.requests).toHaveLength(2);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(response.wafer).toEqual({
      initialChallenge: "acw",
      challenge: null,
      solver: "acw-sc-v2",
      replayed: true,
      retries: 0,
    });
    expect(client.cookies).toBeInstanceOf(CookieJar);
    const jarHeader = client.cookies?.getCookieHeader("https://example.com/page") ?? "";
    expect(jarHeader).toContain("acw_tc=demo");
    expect(jarHeader).toContain(`acw_sc__v2=${ACW_VALUE}`);
  });

  it("returns a still-challenged replay without a second solve or replay", async () => {
    const mock = createMockFetch((_request, index) => {
      if (index === 0) {
        return makeResponse({
          status: 403,
          body: ACW_PAGE,
          setCookies: ["acw_tc=demo; Path=/"],
        });
      }
      return makeResponse({ status: 403, body: ACW_PAGE });
    });
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    const response = await client.fetch("https://example.com/challenged");

    expect(mock.requests).toHaveLength(2);
    expect(response.status).toBe(403);
    expect(response.wafer).toEqual({
      initialChallenge: "acw",
      challenge: "acw",
      solver: "acw-sc-v2",
      replayed: true,
      retries: 0,
    });
    expect(await response.text()).toBe(ACW_PAGE);
  });

  it("solveChallenges:false skips body inspection, detection, solving and replay", async () => {
    let detectorCalls = 0;
    const detector: ChallengeDetector = {
      name: "spy",
      detect() {
        detectorCalls += 1;
        return null;
      },
    };
    const raw = makeResponse({ status: 403, body: ACW_PAGE });
    const responseWithoutClone: FetchResponse = {
      status: raw.status,
      statusText: raw.statusText,
      ok: raw.ok,
      url: raw.url,
      headers: raw.headers,
      body: raw.body,
      text: () => raw.text(),
      json: () => raw.json(),
      arrayBuffer: () => raw.arrayBuffer(),
      clone() {
        throw new Error("response body should not be inspected");
      },
    };
    const mock = createMockFetch(() => responseWithoutClone);
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      solveChallenges: false,
      detectors: [detector],
    });
    const response = await client.fetch("https://example.com/raw");

    expect(mock.requests).toHaveLength(1);
    expect(detectorCalls).toBe(0);
    expect(response.status).toBe(403);
    expect(response.wafer).toEqual({
      initialChallenge: null,
      challenge: null,
      solver: null,
      replayed: false,
      retries: 0,
    });
    expect(await response.text()).toBe(ACW_PAGE);
  });

  it("preserves POST method, body and headers across replay", async () => {
    const mock = createMockFetch((request, index) => {
      expect(request.method).toBe("POST");
      expect(request.body).toBe("payload=1");
      expect(request.headers.get("x-custom")).toBe("custom");
      expect(request.headers.get("x-default")).toBe("default");
      expect(request.headers.get("content-type")).toBe("text/plain");
      if (index === 0) {
        return makeResponse({
          status: 403,
          body: ACW_PAGE,
          setCookies: ["acw_tc=demo; Path=/"],
        });
      }
      const cookie = request.headers.get("cookie") ?? "";
      expect(cookie).toContain("acw_tc=demo");
      expect(cookie).toContain(`acw_sc__v2=${ACW_VALUE}`);
      return makeResponse({ status: 200, body: "posted" });
    });
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      headers: { "X-Default": "default" },
    });
    const response = await client.post(
      "https://example.com/api",
      "payload=1",
      { headers: { "X-Custom": "custom", "Content-Type": "text/plain" } },
    );

    expect(mock.requests).toHaveLength(2);
    expect(await response.text()).toBe("posted");
    expect(response.wafer.solver).toBe("acw-sc-v2");
    expect(response.wafer.replayed).toBe(true);
  });

  it("warms Baxia via one homepage request and replays with homepage cookies", async () => {
    const original = "https://www.alibaba.com/trade/search?SearchText=case";
    const homepage = "https://www.alibaba.com/";
    const mock = createMockFetch((request, index) => {
      if (index === 0) {
        expect(request.url).toBe(original);
        return makeResponse({
          status: 200,
          body: BAXIA_MARKER_BODY,
          setCookies: ["acw_tc=base; Path=/"],
        });
      }
      if (index === 1) {
        expect(request.url).toBe(homepage);
        expect(request.method).toBe("GET");
        expect(request.headers.get("cookie") ?? "").toContain("acw_tc=base");
        return makeResponse({
          status: 200,
          body: "<html>home</html>",
          setCookies: ["cna=warm; Path=/"],
        });
      }
      expect(request.url).toBe(original);
      const cookie = request.headers.get("cookie") ?? "";
      expect(cookie).toContain("acw_tc=base");
      expect(cookie).toContain("cna=warm");
      return makeResponse({ status: 200, body: "results" });
    });
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    const response = await client.fetch(original);

    expect(mock.requests).toHaveLength(3);
    expect(await response.text()).toBe("results");
    expect(response.wafer).toEqual({
      initialChallenge: "baxia",
      challenge: null,
      solver: "baxia-warm",
      replayed: true,
      retries: 0,
    });
  });

  it("fails with ERR_BROWSER_REQUIRED when the Baxia homepage is still challenged", async () => {
    const original = "https://www.alibaba.com/trade/search?SearchText=case";
    const mock = createMockFetch((_request, index) => {
      if (index === 0) {
        return makeResponse({ status: 200, body: BAXIA_MARKER_BODY });
      }
      return makeResponse({
        status: 200,
        body: `<html><p>_____tmd_____</p><script>location.href="/_____tmd_____/punish?x=1"</script></html>`,
      });
    });
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    const error = await captureError(client.fetch(original));

    expect(mock.requests).toHaveLength(2);
    expect(error).toBeInstanceOf(ChallengeSolveError);
    if (!(error instanceof ChallengeSolveError)) {
      throw new Error("expected ChallengeSolveError");
    }
    expect(error.code).toBe("ERR_BROWSER_REQUIRED");
    expect(error.challenge).toBe("baxia");
    expect(error.solverId).toBe("baxia-warm");
    expect(error.requiresBrowser).toBe(true);
    expect(error.response?.status).toBe(200);
    expect(error.message).toContain("baxia");
    expect(error.message).toContain("HTTP 200");
  });

  it("does not self-request when the Baxia challenge is already on the homepage", async () => {
    const mock = createMockFetch(() =>
      makeResponse({ status: 200, body: BAXIA_MARKER_BODY }),
    );
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    const error = await captureError(
      client.fetch("https://www.alibaba.com/"),
    );

    expect(mock.requests).toHaveLength(1);
    expect(error).toBeInstanceOf(ChallengeSolveError);
    if (error instanceof ChallengeSolveError) {
      expect(error.code).toBe("ERR_BROWSER_REQUIRED");
      expect(error.solverId).toBe("baxia-warm");
    }
  });

  it.skipIf(patchrightInstalled)(
    "propagates BrowserSolverUnavailableError for default Cloudflare solving without patchright",
    async () => {
      const mock = createMockFetch(() =>
        makeResponse({
          status: 403,
          headers: { "cf-mitigated": "challenge" },
          body: "<html>Just a moment...</html>",
        }),
      );
      const client = createClient({
        transport: createFetchTransport(mock.fetch),
      });
      const error = await captureError(
        client.fetch("https://cf.example/app"),
      );

      expect(mock.requests).toHaveLength(1);
      expect(error).toBeInstanceOf(BrowserSolverUnavailableError);
      if (error instanceof BrowserSolverUnavailableError) {
        expect(error.code).toBe("ERR_BROWSER_SOLVER_UNAVAILABLE");
        expect(error.message).toContain("patchright");
      }
    },
  );

  it("fails with ERR_BROWSER_REQUIRED for Cloudflare when browser solving is disabled", async () => {
    const mock = createMockFetch(() =>
      makeResponse({
        status: 403,
        headers: { "cf-mitigated": "challenge" },
        body: "<html>blocked</html>",
      }),
    );
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      browserSolver: false,
    });
    const error = await captureError(client.fetch("https://cf.example/"));

    expect(mock.requests).toHaveLength(1);
    expect(error).toBeInstanceOf(ChallengeSolveError);
    if (!(error instanceof ChallengeSolveError)) {
      throw new Error("expected ChallengeSolveError");
    }
    expect(error.code).toBe("ERR_BROWSER_REQUIRED");
    expect(error.challenge).toBe("cloudflare");
    expect(error.solverId).toBe("cloudflare-browser");
    expect(error.requiresBrowser).toBe(true);
    expect(error.response?.status).toBe(403);
  });

  it("uses a custom browserSolver and replays once with returned and challenge cookies", async () => {
    const inputs: BrowserSolveInput[] = [];
    const browserSolver: BrowserSolver = {
      async solve(input) {
        inputs.push(input);
        return {
          cookies: [
            { setCookie: "cf_clearance=fake; Path=/", url: input.url },
          ],
        };
      },
    };
    const mock = createMockFetch((request, index) => {
      if (index === 0) {
        return makeResponse({
          status: 403,
          headers: { "cf-mitigated": "challenge" },
          body: "<html>challenge</html>",
          setCookies: ["__cf_bm=bm1; Path=/"],
        });
      }
      const cookie = request.headers.get("cookie") ?? "";
      expect(cookie).toContain("__cf_bm=bm1");
      expect(cookie).toContain("cf_clearance=fake");
      return makeResponse({ status: 200, body: "cf-ok" });
    });
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      browserSolver,
    });
    const response = await client.fetch("https://cf.example/app");

    expect(mock.requests).toHaveLength(2);
    expect(await response.text()).toBe("cf-ok");
    expect(response.wafer).toEqual({
      initialChallenge: "cloudflare",
      challenge: null,
      solver: "cloudflare-browser",
      replayed: true,
      retries: 0,
    });
    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.url).toBe("https://cf.example/app");
    expect(inputs[0]?.challenge).toBe("cloudflare");
    expect(inputs[0]?.cookies.map((cookie) => cookie.name)).toContain("__cf_bm");
  });

  it("detects Aliyun WAF and applies solver replay URL, body, and cookie overrides", async () => {
    const solver: Solver = {
      id: "aliyun-test",
      challenges: ["aliyun-waf"],
      async solve(context) {
        return {
          status: "solved",
          cookies: [
            {
              setCookie: "ssxmod_itna=solved; Path=/",
              url: context.url,
            },
          ],
          replay: {
            url: "/api?u_atoken=waf-token&u_asig=certify-id",
            body: "decoded=1",
          },
        };
      },
    };
    const mock = createMockFetch((request, index) => {
      if (index === 0) {
        return makeResponse({
          status: 200,
          body: ALIYUN_CAPTCHA_PAGE,
          setCookies: ["acw_tc=challenge; Path=/"],
        });
      }
      expect(request.url).toBe(
        "https://example.com/api?u_atoken=waf-token&u_asig=certify-id",
      );
      expect(request.method).toBe("POST");
      expect(request.body).toBe("decoded=1");
      const cookie = request.headers.get("cookie") ?? "";
      expect(cookie).toContain("acw_tc=challenge");
      expect(cookie).toContain("ssxmod_itna=solved");
      return makeResponse({
        status: 200,
        body: "ok",
        headers: { "content-type": "application/json" },
      });
    });
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      solvers: [solver],
    });
    const response = await client.post(
      "https://example.com/api",
      "original=1",
      { headers: { "Content-Type": "text/plain" } },
    );

    expect(mock.requests).toHaveLength(2);
    expect(await response.text()).toBe("ok");
    expect(response.wafer).toEqual({
      initialChallenge: "aliyun-waf",
      challenge: null,
      solver: "aliyun-test",
      replayed: true,
      retries: 0,
    });
  });

  it("clears the replay body when a solver returns null", async () => {
    const detector: ChallengeDetector = {
      name: "custom",
      detect() {
        return "clear-body";
      },
    };
    const solver: Solver = {
      id: "clear-body-solver",
      challenges: ["clear-body"],
      async solve() {
        return { status: "solved", replay: { body: null } };
      },
    };
    const mock = createMockFetch((request, index) => {
      if (index === 0) return makeResponse({ status: 403, body: "blocked" });
      expect(request.body).toBeUndefined();
      return makeResponse({ status: 200, body: "ok" });
    });
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      detectors: [detector],
      solvers: [solver],
    });
    const response = await client.post(
      "https://example.com/api",
      "remove-me",
    );
    expect(response.status).toBe(200);
    expect(mock.requests).toHaveLength(2);
  });

  it("runs custom detectors before built-ins and custom solvers after built-ins", async () => {
    const detector: ChallengeDetector = {
      name: "custom",
      detect(input) {
        return input.body.includes("acw_sc__v2") ? "custom-gate" : null;
      },
    };
    const solver: Solver = {
      id: "custom-solver",
      challenges: ["custom-gate"],
      async solve(context) {
        return {
          status: "solved",
          cookies: [{ setCookie: "custom=1; Path=/", url: context.url }],
        };
      },
    };
    const mock = createMockFetch((request, index) => {
      if (index === 0) return makeResponse({ status: 403, body: ACW_PAGE });
      expect(request.headers.get("cookie") ?? "").toContain("custom=1");
      return makeResponse({ status: 200, body: "custom-ok" });
    });
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      detectors: [detector],
      solvers: [solver],
    });
    const response = await client.fetch("https://example.com/");

    expect(mock.requests).toHaveLength(2);
    expect(response.wafer).toEqual({
      initialChallenge: "custom-gate",
      challenge: null,
      solver: "custom-solver",
      replayed: true,
      retries: 0,
    });
  });

  it("lets options.solvers override the built-in solver for a challenge", async () => {
    const override: Solver = {
      id: "override-acw",
      challenges: ["acw"],
      async solve(context) {
        return {
          status: "solved",
          cookies: [{ setCookie: "override=1; Path=/", url: context.url }],
        };
      },
    };
    const mock = createMockFetch((request, index) => {
      if (index === 0) return makeResponse({ status: 403, body: ACW_PAGE });
      const cookie = request.headers.get("cookie") ?? "";
      expect(cookie).toContain("override=1");
      expect(cookie).not.toContain("acw_sc__v2=");
      return makeResponse({ status: 200, body: "ok" });
    });
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      solvers: [override],
    });
    const response = await client.fetch("https://example.com/");

    expect(mock.requests).toHaveLength(2);
    expect(response.wafer.solver).toBe("override-acw");
  });

  it("retries retryable status 500 then returns 200", async () => {
    const mock = createMockFetch((_request, index) =>
      index === 0
        ? makeResponse({ status: 500, body: "err" })
        : makeResponse({ status: 200, body: "ok" }),
    );
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      retries: 1,
      retryDelayMs: 0,
    });
    const response = await client.fetch("https://example.com/retry");

    expect(mock.requests).toHaveLength(2);
    expect(response.status).toBe(200);
    expect(response.wafer).toEqual({
      initialChallenge: null,
      challenge: null,
      solver: null,
      replayed: false,
      retries: 1,
    });
  });

  it("sends a retryable-status challenge to the solver instead of normal retry", async () => {
    const mock = createMockFetch((request, index) => {
      if (index === 0) {
        return makeResponse({
          status: 503,
          body: ACW_PAGE,
          setCookies: ["acw_tc=demo; Path=/"],
        });
      }
      const cookie = request.headers.get("cookie") ?? "";
      expect(cookie).toContain("acw_tc=demo");
      expect(cookie).toContain(`acw_sc__v2=${ACW_VALUE}`);
      return makeResponse({ status: 200, body: "ok" });
    });
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      retries: 2,
      retryDelayMs: 0,
    });
    const response = await client.fetch("https://example.com/retry-challenge");

    expect(mock.requests).toHaveLength(2);
    expect(response.status).toBe(200);
    expect(response.wafer).toEqual({
      initialChallenge: "acw",
      challenge: null,
      solver: "acw-sc-v2",
      replayed: true,
      retries: 0,
    });
  });

  it("retries thrown transport errors then succeeds", async () => {
    let calls = 0;
    const transport: Transport = {
      name: "flaky",
      async fetch() {
        calls += 1;
        if (calls === 1) throw new Error("boom");
        return asFetchResponse(makeResponse({ status: 200, body: "ok" }));
      },
    };
    const client = createClient({
      transport,
      retries: 1,
      retryDelayMs: 0,
    });
    const response = await client.fetch("https://example.com/");
    expect(calls).toBe(2);
    expect(await response.text()).toBe("ok");
    expect(response.wafer.retries).toBe(1);
  });

  it("throws WaferTimeoutError when a transport operation exceeds timeout", async () => {
    const transport: Transport = {
      name: "slow",
      fetch() {
        return new Promise<FetchResponse>(() => {});
      },
    };
    const client = createClient({ transport, timeout: 20 });
    const error = await captureError(client.fetch("https://example.com/slow"));
    expect(error).toBeInstanceOf(WaferTimeoutError);
    if (error instanceof WaferTimeoutError) {
      expect(error.code).toBe("ERR_TIMEOUT");
    }
  });

  it("cookieJar:false carries challenge cookies only within one call and leaves no jar", async () => {
    const mock = createMockFetch((request, index) => {
      if (index === 0) {
        return makeResponse({
          status: 403,
          body: ACW_PAGE,
          setCookies: ["acw_tc=demo; Path=/"],
        });
      }
      if (index === 1) {
        const cookie = request.headers.get("cookie") ?? "";
        expect(cookie).toContain("acw_tc=demo");
        expect(cookie).toContain(`acw_sc__v2=${ACW_VALUE}`);
        return makeResponse({ status: 200, body: "first" });
      }
      expect(request.headers.get("cookie")).toBeNull();
      return makeResponse({ status: 200, body: "second" });
    });
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      cookieJar: false,
    });
    expect(client.cookies).toBeNull();
    const first = await client.fetch("https://example.com/first");
    expect(await first.text()).toBe("first");
    const second = await client.fetch("https://example.com/second");
    expect(await second.text()).toBe("second");

    expect(mock.requests).toHaveLength(3);
    expect(client.cookies).toBeNull();
  });

  it("close() calls transport.close once and rejects later requests", async () => {
    let closeCalls = 0;
    const transport: Transport = {
      name: "closable",
      async fetch() {
        return asFetchResponse(makeResponse({ status: 200, body: "ok" }));
      },
      close() {
        closeCalls += 1;
      },
    };
    const client = createClient({ transport });
    await client.close();
    await client.close();
    expect(closeCalls).toBe(1);

    const error = await captureError(client.fetch("https://example.com/"));
    expect(error).toBeInstanceOf(WaferError);
    if (error instanceof WaferError) {
      expect(error.code).toBe("ERR_CLIENT_CLOSED");
    }
  });

  it("handles 204 and HEAD responses without crashing", async () => {
    const mock = createMockFetch((request) => {
      if (request.method === "HEAD") return new Response(null, { status: 200 });
      return new Response(null, { status: 204 });
    });
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    const empty = await client.fetch("https://example.com/empty");
    expect(empty.status).toBe(204);
    expect(await empty.text()).toBe("");
    expect(empty.wafer.challenge).toBeNull();

    const head = await client.head("https://example.com/head");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect(head.wafer.initialChallenge).toBeNull();
  });

  it("exposes json<T>(), bytes(), clone() and URL fallback on WaferResponse", async () => {
    const payload = JSON.stringify({ ok: true });
    const mock = createMockFetch(
      () =>
        new Response(payload, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    const response = await client.fetch("https://example.com/data");
    expect(response.url).toBe("https://example.com/data");

    const clone = response.clone();
    expect(clone.wafer).toEqual(response.wafer);
    const parsed = await response.json<{ ok: boolean }>();
    expect(parsed).toEqual({ ok: true });
    expect(await clone.text()).toBe(payload);

    const second = await client.fetch("https://example.com/data");
    const bytes = await second.bytes();
    expect(new TextDecoder().decode(bytes)).toBe(payload);
  });

  it("validates numeric options and transport objects", () => {
    expect(() => createClient({ timeout: 0 })).toThrow(RangeError);
    expect(() => createClient({ retries: 1.5 })).toThrow(RangeError);
    expect(() => createClient({ retryDelayMs: -1 })).toThrow(RangeError);
    expect(() => createClient({ detectBytes: 0 })).toThrow(RangeError);
    expect(() =>
      createClient({ transport: {} as Transport }),
    ).toThrow(TypeError);
  });

  it("detects ACW from the shared fixture", async () => {
    const body = readFixture("acw-challenge.html");
    const mock = createMockFetch((request, index) => {
      if (index === 0) {
        return makeResponse({
          status: 403,
          body,
          setCookies: ["acw_tc=demo; Path=/"],
        });
      }
      expect(request.headers.get("cookie") ?? "").toContain(
        `acw_sc__v2=${ACW_VALUE}`,
      );
      return makeResponse({ status: 200, body: "ok" });
    });
    const client = createClient({ transport: createFetchTransport(mock.fetch) });
    const response = await client.fetch("https://example.com/fixture");
    expect(response.status).toBe(200);
    expect(response.wafer.solver).toBe("acw-sc-v2");
  });
});
