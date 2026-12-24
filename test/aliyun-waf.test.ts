import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  ACW_UNSBOX_TABLE,
  ACW_XOR_KEY,
  BackendUnavailableError,
  WAF_BROWSER_UA,
  applyAliyunWafParams,
  computeAcwCookie,
  createAliyunWafState,
  createWafBrowserUserAgent,
  detectAliyunWafChallenge,
  parseAliyunWafChallenge,
  solveAliyunWaf,
  wafBrowserChromeMajor,
  wafBrowserChromeVersion,
  withAliyunWaf,
  type AliyunWafSolver,
  type WafRequestInit,
} from "../src/index";

const require = createRequire(import.meta.url);
const happyDomInstalled = (() => {
  try {
    require.resolve("happy-dom");
    return true;
  } catch {
    return false;
  }
})();

const ACW_ARG1 = "0123456789ABCD3F0123456789abcdef01234567";
const ACW_COOKIE = "acw_sc__v2=02c7186598ab1a508a4f6064e4fa746323ab17c6";
const UA = "codex_cli_rs/0.179.0 (Windows; x86_64) WindowsTerminal";

function challengeHtml(overrides: Record<string, unknown> = {}): string {
  const info = {
    data: "",
    region: "sgp",
    sceneId: "scene-1",
    token: "waf-token",
    traceid: "trace-1",
    type: "GET",
    userId: "user-id",
    userUserId: "user-user-id",
    ...overrides,
  };
  return [
    "<!doctype html>",
    '<meta name="aliyun_waf_aa" content="meta-aa">',
    '<meta name="aliyun_waf_bb" content="meta-bb">',
    '<script src="/waf/dynamic.js"></script>',
    '<textarea id="aliyun_waf_fa9faf9f45" style="display:none">waf-textarea</textarea>',
    `<textarea id="renderData" style="display:none">var requestInfo = ${JSON.stringify(info)};</textarea>`,
  ].join("");
}

function acwHtml(): string {
  return `<html><script>var arg1 = '${ACW_ARG1}'; acw_sc__v2();</script></html>`;
}

interface Captured {
  readonly url: URL;
  readonly headers: Headers;
  readonly method: string;
  readonly body: string | undefined;
  readonly init: WafRequestInit;
}

function mockFetch(
  handler: (call: Captured) => Response | Promise<Response>,
): { impl: (input: RequestInfo | URL, init?: WafRequestInit) => Promise<Response>; calls: Captured[] } {
  const calls: Captured[] = [];
  const impl = async (
    input: RequestInfo | URL,
    init?: WafRequestInit,
  ): Promise<Response> => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
    );
    const headers = new Headers(
      init?.headers ??
        (input instanceof Request ? input.headers : undefined),
    );
    const body =
      init?.body == null
        ? undefined
        : typeof init.body === "string"
          ? init.body
          : init.body instanceof ArrayBuffer
            ? Buffer.from(init.body).toString("utf8")
            : init.body instanceof Uint8Array
              ? Buffer.from(init.body).toString("utf8")
              : String(init.body);
    const call: Captured = {
      url,
      headers,
      method: init?.method ?? "GET",
      body,
      init: init ?? {},
    };
    calls.push(call);
    return handler(call);
  };
  return { impl, calls };
}

describe("Aliyun WAF helpers", () => {
  it("computes the legacy acw_sc__v2 cookie", () => {
    expect(computeAcwCookie(ACW_ARG1)).toBe(ACW_COOKIE);
    expect(ACW_XOR_KEY).toHaveLength(40);
    expect(ACW_UNSBOX_TABLE).toHaveLength(40);
  });

  it("creates realistic Windows Chrome user agents with matching versions", () => {
    const pattern =
      /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.\d+\.\d+\.\d+ Safari\/537\.36$/;
    for (const userAgent of [
      WAF_BROWSER_UA,
      createWafBrowserUserAgent(),
      createWafBrowserUserAgent(),
    ]) {
      expect(userAgent).toMatch(pattern);
    }
    expect(
      wafBrowserChromeMajor("Mozilla/5.0 Chrome/142.0.0.0 Safari/537.36"),
    ).toBe("142");
    expect(
      wafBrowserChromeVersion(
        "Mozilla/5.0 Chrome/133.0.6943.141 Safari/537.36",
      ),
    ).toBe("133.0.6943.141");
  });

  it("parses captcha and legacy challenges without matching ordinary HTML", () => {
    const captcha = parseAliyunWafChallenge(challengeHtml());
    expect(captcha?.kind).toBe("captcha");
    if (captcha?.kind === "captcha") {
      expect(captcha.requestInfo.sceneId).toBe("scene-1");
      expect(captcha.requestInfo.token).toBe("waf-token");
      expect(captcha.requestInfo.traceid).toBe("trace-1");
      expect(captcha.metaAa).toBe("meta-aa");
      expect(captcha.metaBb).toBe("meta-bb");
      expect(captcha.textarea).toBe("waf-textarea");
      expect(captcha.scriptSrc).toBe("/waf/dynamic.js");
    }
    expect(parseAliyunWafChallenge(acwHtml())).toEqual({
      kind: "acw",
      arg1: ACW_ARG1,
    });
    expect(detectAliyunWafChallenge("<html><body>hello</body></html>")).toBe(
      false,
    );
    expect(detectAliyunWafChallenge('{"success":true}')).toBe(false);
    expect(
      detectAliyunWafChallenge(
        '<html>var requestInfo = {"sceneId":"x"};</html>',
      ),
    ).toBe(false);
  });

  it("builds replay URLs with solved captcha parameters", () => {
    const replay = applyAliyunWafParams(
      "https://example.com/api?keep=yes&u_atoken=old&u_asig=old",
      {
        kind: "captcha",
        cookies: {},
        params: { u_atoken: "new", u_asig: "sig", u_aref: "ref" },
      },
    );
    expect(replay.searchParams.get("keep")).toBe("yes");
    expect(replay.searchParams.get("u_atoken")).toBe("new");
    expect(replay.searchParams.get("u_asig")).toBe("sig");
    expect(replay.searchParams.get("u_aref")).toBe("ref");
  });

  it.skipIf(happyDomInstalled)(
    "reports a missing optional happy-dom peer with an actionable error",
    async () => {
      const challenge = parseAliyunWafChallenge(challengeHtml());
      if (challenge?.kind !== "captcha") {
        throw new Error("expected captcha challenge");
      }
      const error = await solveAliyunWaf({
        url: "https://example.com/api",
        challenge,
        responseCookies: {},
      }).then(
        () => {
          throw new Error("expected solveAliyunWaf to reject");
        },
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(BackendUnavailableError);
      if (error instanceof BackendUnavailableError) {
        expect(error.code).toBe("ERR_BACKEND_UNAVAILABLE");
        expect(error.message).toContain("happy-dom");
      }
    },
  );
});

describe("withAliyunWaf", () => {
  it("solves a captcha challenge, replays the original request, and caches WAF cookies", async () => {
    const state = createAliyunWafState();
    let solverCalls = 0;
    const solver: AliyunWafSolver = async () => {
      solverCalls += 1;
      return {
        kind: "captcha",
        cookies: { ssxmod_itna: "itna", ssxmod_itna2: "itna2" },
        params: { u_atoken: "waf-token", u_asig: "certify-id" },
      };
    };
    const { impl, calls } = mockFetch(({ url, headers }) => {
      if (url.searchParams.get("u_asig") === "certify-id") {
        expect(headers.get("authorization")).toBe("Bearer business-secret");
        expect(headers.get("user-agent")).toBe(UA);
        const cookie = headers.get("cookie") ?? "";
        expect(cookie).toMatch(/business=1/);
        expect(cookie).toMatch(/acw_tc=challenge-tc/);
        expect(cookie).toMatch(/ssxmod_itna=itna/);
        expect(cookie).toMatch(/ssxmod_itna2=itna2/);
        expect(url.searchParams.get("u_atoken")).toBe("waf-token");
        expect(url.searchParams.get("u_asig")).toBe("certify-id");
        expect(url.searchParams.get("keep")).toBe("yes");
        const responseHeaders = new Headers({
          "content-type": "application/json",
        });
        responseHeaders.append(
          "set-cookie",
          "acw_sc__v3=verified; Path=/; HttpOnly",
        );
        responseHeaders.append(
          "set-cookie",
          "ssxmod_itna2=replayed; Path=/",
        );
        return new Response(JSON.stringify({ success: false }), {
          status: 401,
          headers: responseHeaders,
        });
      }
      return new Response(challengeHtml(), {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "set-cookie": "acw_tc=challenge-tc; Path=/; HttpOnly",
        },
      });
    });
    const url =
      "https://agentrouter.org/api/user/self?keep=yes&u_atoken=old&u_asig=old";
    const response = await withAliyunWaf(
      url,
      {
        method: "GET",
        headers: {
          Authorization: "Bearer business-secret",
          "User-Agent": UA,
          Cookie: "business=1",
        },
      },
      { fetchImpl: impl, solver, state },
    );
    expect(response.status).toBe(401);
    expect(solverCalls).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url.searchParams.get("u_atoken")).toBe("old");
    expect(calls[1]?.url.searchParams.get("u_atoken")).toBe("waf-token");

    const second = mockFetch(() => Response.json({ ok: true }));
    const response2 = await withAliyunWaf(
      "https://agentrouter.org/api/user/self",
      {
        headers: {
          Authorization: "Bearer business-secret",
          Cookie: "business=1",
        },
      },
      { fetchImpl: second.impl, solver, state },
    );
    expect(response2.status).toBe(200);
    expect(solverCalls).toBe(1);
    const cookie = second.calls[0]?.headers.get("cookie") ?? "";
    expect(cookie).toMatch(/business=1/);
    expect(cookie).toMatch(/acw_tc=challenge-tc/);
    expect(cookie).toMatch(/ssxmod_itna=itna/);
    expect(cookie).toMatch(/ssxmod_itna2=replayed/);
    expect(cookie).toMatch(/acw_sc__v3=verified/);
  });

  it("shares one verification between concurrent requests", async () => {
    const state = createAliyunWafState();
    let solverCalls = 0;
    const solver: AliyunWafSolver = async () => {
      solverCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return {
        kind: "captcha",
        cookies: { ssxmod_itna: "itna" },
        params: { u_atoken: "waf-token", u_asig: "certify-id" },
      };
    };
    let replays = 0;
    const { impl } = mockFetch(({ url, headers }) => {
      if (url.searchParams.has("u_asig")) {
        replays += 1;
        return new Response("{}", {
          status: 401,
          headers: {
            "content-type": "application/json",
            "set-cookie": "acw_sc__v3=verified; Path=/",
          },
        });
      }
      if (
        (headers.get("cookie") ?? "").includes("acw_sc__v3=verified")
      ) {
        return Response.json({ ok: true });
      }
      return new Response(challengeHtml(), {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });
    const [first, second] = await Promise.all([
      withAliyunWaf(
        "https://agentrouter.org/api/user/self",
        { headers: { "User-Agent": UA } },
        { fetchImpl: impl, solver, state },
      ),
      withAliyunWaf(
        "https://agentrouter.org/api/user/self",
        { headers: { "User-Agent": UA } },
        { fetchImpl: impl, solver, state },
      ),
    ]);
    expect(first.status).toBe(401);
    expect(second.status).toBe(200);
    expect(solverCalls).toBe(1);
    expect(replays).toBe(1);
  });

  it("preserves POST JSON bodies and original content headers on replay", async () => {
    const body = JSON.stringify({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "probe" }],
    });
    const challenge = challengeHtml({
      type: "POST",
      data: Buffer.from(body, "utf8").toString("base64"),
    });
    const { impl, calls } = mockFetch(
      ({ url, method, body: replayBody, headers }) => {
        if (url.searchParams.has("u_asig")) {
          expect(method).toBe("POST");
          expect(replayBody).toBe(body);
          expect(headers.get("content-type")).toBe("application/json");
          expect(headers.get("authorization")).toBe("Bearer inference-key");
          expect(url.searchParams.get("u_asig")).toBe("certify-id");
          return Response.json({ ok: true });
        }
        return new Response(challenge, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
    );
    const solver: AliyunWafSolver = async () => ({
      kind: "captcha",
      cookies: { ssxmod_itna: "itna" },
      params: { u_atoken: "waf-token", u_asig: "certify-id" },
    });
    const response = await withAliyunWaf(
      "https://agentrouter.org/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer inference-key",
        },
        body,
      },
      { fetchImpl: impl, solver, state: createAliyunWafState() },
    );
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it("keeps original credentials away from the solver context", async () => {
    let captured: unknown;
    const solver: AliyunWafSolver = async (context) => {
      captured = context;
      return {
        kind: "captcha",
        cookies: { ssxmod_itna: "itna" },
        params: { u_atoken: "waf-token", u_asig: "certify-id" },
      };
    };
    const { impl } = mockFetch(({ url }) =>
      url.searchParams.has("u_asig")
        ? Response.json({ ok: true })
        : new Response(challengeHtml(), {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
    );
    await withAliyunWaf(
      "https://agentrouter.org/api/user/self",
      {
        headers: {
          Authorization: "Bearer solver-must-not-see",
          "X-API-Key": "solver-key",
        },
      },
      { fetchImpl: impl, solver, state: createAliyunWafState() },
    );
    expect(captured && typeof captured === "object").toBe(true);
    expect(Object.hasOwn(captured as object, "headers")).toBe(false);
    const text = JSON.stringify(captured);
    expect(text).not.toMatch(/solver-must-not-see|solver-key/);
  });

  it("returns the challenge response when solving fails", async () => {
    const html = challengeHtml();
    const { impl } = mockFetch(
      () =>
        new Response(html, {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );
    const solver: AliyunWafSolver = async () => {
      throw new Error("boom");
    };
    const response = await withAliyunWaf(
      "https://agentrouter.org/api/user/self",
      {},
      {
        fetchImpl: impl,
        solver,
        state: createAliyunWafState(),
        maxAttempts: 1,
      },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(html);
  });

  it("handles legacy ACW challenges without loading a DOM", async () => {
    const { impl, calls } = mockFetch(({ headers }) => {
      if ((headers.get("cookie") ?? "").includes(ACW_COOKIE)) {
        return Response.json({ ok: true });
      }
      return new Response(acwHtml(), {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });
    const response = await withAliyunWaf(
      "https://agentrouter.org/api/user/self",
      { headers: { Cookie: "business=1" } },
      { fetchImpl: impl, state: createAliyunWafState() },
    );
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
    const cookie = calls[1]?.headers.get("cookie") ?? "";
    expect(cookie).toMatch(/business=1/);
    expect(cookie).toMatch(
      /acw_sc__v2=02c7186598ab1a508a4f6064e4fa746323ab17c6/,
    );
  });

  it("leaves non-HTML responses untouched", async () => {
    const original = Response.json({ ok: true });
    const { impl, calls } = mockFetch(() => original);
    let solverCalls = 0;
    const response = await withAliyunWaf(
      "https://agentrouter.org/api/user/self",
      {},
      {
        fetchImpl: impl,
        solver: async () => {
          solverCalls += 1;
          throw new Error("must not solve");
        },
        state: createAliyunWafState(),
      },
    );
    expect(response).toBe(original);
    expect(calls).toHaveLength(1);
    expect(solverCalls).toBe(0);
  });

  it("caps cached origins and WAF cookies", async () => {
    const state = createAliyunWafState();
    for (let index = 0; index < 140; index += 1) {
      const { impl } = mockFetch(() => Response.json({ ok: true }));
      await withAliyunWaf(
        `https://origin-${index}.example.com/api`,
        {},
        { fetchImpl: impl, state },
      );
    }
    expect(state.origins.size).toBeLessThanOrEqual(128);
    expect(state.origins.has("https://origin-0.example.com")).toBe(false);

    const cookies: Record<string, string> = {};
    for (let index = 0; index < 100; index += 1) {
      cookies[`ssxmod_cookie_${index}`] =
        index === 0 ? "x".repeat(5000) : `value-${index}`;
    }
    const solver: AliyunWafSolver = async () => ({
      kind: "captcha",
      cookies,
      params: { u_atoken: "waf-token", u_asig: "certify-id" },
    });
    let challenged = false;
    const { impl } = mockFetch(() => {
      if (!challenged) {
        challenged = true;
        return new Response(challengeHtml(), {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return Response.json({ ok: true });
    });
    await withAliyunWaf(
      "https://bounded.example.com/api",
      {},
      { fetchImpl: impl, solver, state },
    );
    const cached = state.origins.get("https://bounded.example.com")?.cookies;
    expect(cached?.size).toBeLessThanOrEqual(64);
    if (cached) {
      for (const value of cached.values()) {
        expect(value.length).toBeLessThanOrEqual(4096);
      }
    }
  });

  it("does not inspect HTML challenge bodies above the size limit", async () => {
    const oversized =
      `<html><body>${"x".repeat(2 * 1024 * 1024)}</body></html>` +
      challengeHtml();
    const { impl } = mockFetch(
      () =>
        new Response(oversized, {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );
    let solverCalls = 0;
    const response = await withAliyunWaf(
      "https://agentrouter.org/api/user/self",
      {},
      {
        fetchImpl: impl,
        solver: async () => {
          solverCalls += 1;
          throw new Error("must not solve");
        },
        state: createAliyunWafState(),
      },
    );
    expect(solverCalls).toBe(0);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(oversized);
  });
});
