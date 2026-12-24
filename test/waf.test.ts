import { describe, expect, it } from "vitest";
import {
  CookieJar,
  createWafState,
  parseAliyunWafChallenge,
  wafCookieHeader,
  withWaf,
  type Solver,
  type WafFetchInit,
} from "../src/index";

const ARG1 = "0123456789abcdef0123456789abcdef01234567";
const ACW_VALUE = "d2c7186598ab1a508a4f6064e4fa746323ab17c6";
const ACW_PAGE = `<html><script>var arg1='${ARG1}'; acw_sc__v2();</script></html>`;
const BAXIA_PAGE =
  "<html><body><script>location.href='/trade/_____tmd_____/punish?x5secdata=x'</script><p>_____tmd_____</p></body></html>";
const CAPTCHA_PAGE = [
  "<!doctype html>",
  '<meta name="aliyun_waf_aa" content="aa">',
  '<meta name="aliyun_waf_bb" content="bb">',
  '<script src="https://cdn.example.com/waf/dynamic.js"></script>',
  '<textarea id="aliyun_waf_fa9faf9f45">payload</textarea>',
  '<textarea id="renderData">var requestInfo = {"sceneId":"scene","token":"waf-token","traceid":"trace","type":"POST"};</textarea>',
].join("");

interface Captured {
  readonly url: string;
  readonly init: WafFetchInit | undefined;
  readonly headers: Headers;
  readonly method: string;
  readonly body: string | undefined;
}

function mockFetch(
  handler: (call: Captured, index: number) => Response | Promise<Response>,
) {
  const calls: Captured[] = [];
  const fetchImpl = async (
    input: RequestInfo | URL,
    init?: WafFetchInit,
  ): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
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
              : undefined;
    const call: Captured = {
      url,
      init,
      headers,
      method: init?.method ?? (input instanceof Request ? input.method : "GET"),
      body,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { fetchImpl, calls };
}

describe("withWaf", () => {
  it("solves ACW challenges and reuses cached WAF cookies across calls", async () => {
    const state = createWafState();
    const { fetchImpl, calls } = mockFetch(({ url, headers }) => {
      if (url === "https://example.com/api" && headers.get("cookie")?.includes(`acw_sc__v2=${ACW_VALUE}`)) {
        return Response.json({ ok: true });
      }
      return new Response(ACW_PAGE, {
        status: 403,
        headers: {
          "content-type": "text/html",
          "set-cookie": "acw_tc=demo; Path=/",
        },
      });
    });
    const first = await withWaf(
      "https://example.com/api",
      { headers: { authorization: "Bearer secret" } },
      { fetchImpl, state },
    );
    expect(first.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.headers.get("authorization")).toBe("Bearer secret");
    expect(calls[1]?.headers.get("cookie")).toContain("acw_tc=demo");
    expect(calls[1]?.headers.get("cookie")).toContain(`acw_sc__v2=${ACW_VALUE}`);
    expect(wafCookieHeader("https://example.com/api", state)).toContain(`acw_sc__v2=${ACW_VALUE}`);

    const second = await withWaf(
      "https://example.com/api",
      { headers: { authorization: "Bearer secret" } },
      { fetchImpl, state },
    );
    expect(second.status).toBe(200);
    expect(calls).toHaveLength(3);
    expect(calls[2]?.headers.get("cookie")).toContain(`acw_sc__v2=${ACW_VALUE}`);
  });

  it("solves Aliyun captcha challenges via registered solvers and applies replay overrides", async () => {
    const solver: Solver = {
      id: "test-aliyun",
      challenges: ["aliyun-waf"],
      async solve(context) {
        expect(context.challenge).toBe("aliyun-waf");
        expect(context.response.body).toContain("aliyun_waf_");
        return {
          status: "solved",
          cookies: [{ setCookie: "ssxmod_itna=itna; Path=/", url: context.url }],
          replay: { url: "/api?u_asig=certify", body: "replayed-body" },
        };
      },
    };
    const { fetchImpl, calls } = mockFetch(({ url, method, headers, body }) => {
      if (url.includes("u_asig=certify")) {
        expect(method).toBe("POST");
        expect(headers.get("cookie")).toContain("ssxmod_itna=itna");
        expect(body).toBe("replayed-body");
        return Response.json({ ok: true });
      }
      return new Response(CAPTCHA_PAGE, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });
    const response = await withWaf(
      "https://example.com/api",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{\"x\":1}" },
      { fetchImpl, state: createWafState(), solvers: [solver] },
    );
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toBe("https://example.com/api?u_asig=certify");
  });

  it("warms Baxia via the homepage and replays with warm-up cookies", async () => {
    const { fetchImpl, calls } = mockFetch(({ url, headers }) => {
      if (url === "https://example.com/") {
        return new Response("<html>home</html>", {
          status: 200,
          headers: {
            "content-type": "text/html",
            "set-cookie": "cna=warm; Path=/",
          },
        });
      }
      if (headers.get("cookie")?.includes("cna=warm")) {
        return new Response("ok", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      return new Response(BAXIA_PAGE, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });
    const response = await withWaf(
      "https://example.com/products/1",
      {},
      { fetchImpl, state: createWafState() },
    );
    expect(await response.text()).toBe("ok");
    expect(calls.map((call) => call.url)).toEqual([
      "https://example.com/products/1",
      "https://example.com/",
      "https://example.com/products/1",
    ]);
    expect(calls[2]?.headers.get("cookie")).toContain("cna=warm");
  });

  it("handles Cloudflare header challenges on non-HTML responses", async () => {
    const { fetchImpl, calls } = mockFetch(({ headers }) => {
      if (headers.get("cookie")?.includes("cf_clearance=ok")) {
        return Response.json({ ok: true });
      }
      return new Response('{"error":"challenge"}', {
        status: 403,
        headers: {
          "content-type": "application/json",
          "cf-mitigated": "challenge",
        },
      });
    });
    let browserCalls = 0;
    const response = await withWaf(
      "https://example.com/v1/models",
      {},
      {
        fetchImpl,
        state: createWafState(),
        browserSolver: {
          async solve(input) {
            browserCalls += 1;
            return {
              cookies: [{ setCookie: "cf_clearance=ok; Path=/", url: input.url }],
            };
          },
        },
      },
    );
    expect(response.status).toBe(200);
    expect(browserCalls).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.headers.get("cookie")).toContain("cf_clearance=ok");
  });

  it("leaves streaming responses untouched without cloning or buffering", async () => {
    let cloned = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: hello\n\n"));
      },
    });
    const original = new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    Object.defineProperty(original, "clone", {
      value() {
        cloned = true;
        throw new Error("streaming responses must not be cloned");
      },
    });
    const response = await withWaf(
      "https://example.com/v1/responses",
      { method: "POST", body: "{}" },
      { fetchImpl: async () => original, state: createWafState() },
    );
    expect(response).toBe(original);
    expect(cloned).toBe(false);
    const reader = response.body!.getReader();
    const part = await reader.read();
    expect(new TextDecoder().decode(part.value)).toBe("data: hello\n\n");
    await reader.cancel();
  });

  it("keeps business cookies out of the shared WAF cookie state", async () => {
    const state = createWafState();
    const { fetchImpl, calls } = mockFetch(({ headers }) => {
      if (headers.get("cookie")?.includes("acw_sc__v2=waf-cookie")) {
        return Response.json({ ok: true });
      }
      return new Response(ACW_PAGE, {
        status: 403,
        headers: (() => {
          const headers = new Headers({ "content-type": "text/html" });
          headers.append("set-cookie", "session=business-secret; Path=/");
          headers.append("set-cookie", "acw_sc__v2=waf-cookie; Path=/");
          return headers;
        })(),
      });
    });
    const first = await withWaf("https://example.com/api", {}, { fetchImpl, state });
    expect(first.status).toBe(200);
    const cached = wafCookieHeader("https://example.com/api", state);
    expect(cached).toContain("acw_sc__v2=waf-cookie");
    expect(cached).not.toContain("business-secret");

    await withWaf("https://example.com/api", {}, { fetchImpl, state });
    expect(calls[2]?.headers.get("cookie")).toContain("acw_sc__v2=waf-cookie");
    expect(calls[2]?.headers.get("cookie")).not.toContain("business-secret");
  });

  it("caps cached origins and per-origin cookies", async () => {
    const state = createWafState();
    const { fetchImpl } = mockFetch(() => Response.json({ ok: true }));
    for (let index = 0; index < 140; index += 1) {
      await withWaf(
        `https://origin-${index}.example.com/`,
        {},
        { fetchImpl, state },
      );
    }
    expect(state.origins.size).toBeLessThanOrEqual(128);
    expect(state.origins.has("https://origin-0.example.com")).toBe(false);

    const jar = state.origins.get("https://origin-139.example.com")?.cookies;
    expect(jar).toBeInstanceOf(CookieJar);
    const small = new CookieJar(2);
    small.setCookie(`a=1; Path=/`, "https://example.com/");
    small.setCookie(`b=2; Path=/`, "https://example.com/");
    small.setCookie(`c=3; Path=/`, "https://example.com/");
    expect(small.getCookies("https://example.com/").map((cookie) => cookie.name)).toEqual(["b", "c"]);
  });
});

describe("challenge parsing", () => {
  it("parses legacy ACW only from executable inline scripts", () => {
    expect(parseAliyunWafChallenge(ACW_PAGE)).toEqual({ kind: "acw", arg1: ARG1 });
    expect(
      parseAliyunWafChallenge(
        `<html><pre>var arg1='${ARG1}'; acw_sc__v2();</pre></html>`,
      ),
    ).toBeNull();
  });

  it("accepts absolute, protocol-relative and relative dynamic script URLs", () => {
    const script = (src: string) =>
      CAPTCHA_PAGE.replace(
        '<script src="https://cdn.example.com/waf/dynamic.js"></script>',
        `<script src="${src}"></script>`,
      );
    for (const src of [
      "https://cdn.example.com/waf/dynamic.js",
      "//cdn.example.com/waf/dynamic.js",
      "waf/dynamic.js",
    ]) {
      const challenge = parseAliyunWafChallenge(script(src));
      expect(challenge?.kind).toBe("captcha");
      if (challenge?.kind === "captcha") expect(challenge.scriptSrc).toBe(src);
    }
    const sdkOnly = parseAliyunWafChallenge(
      script("https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js"),
    );
    expect(sdkOnly?.kind).toBe("captcha");
    if (sdkOnly?.kind === "captcha") expect(sdkOnly.scriptSrc).toBe("");
  });
});
