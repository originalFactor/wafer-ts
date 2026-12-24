import { describe, expect, it } from "vitest";
import {
  BrowserSolverUnavailableError,
  CookieJar,
  SolverRegistry,
  createAcwSolver,
  createAliyunWafSolver,
  createBaxiaWarmSolver,
  createCloudflareSolver,
  type BrowserSolveInput,
  type BrowserSolver,
  type DetectionInput,
  type Solver,
  type SolverContext,
} from "../src/index";
import { fakeWaferResponse } from "./helpers";

const ARG1 = "0123456789abcdef0123456789abcdef01234567";
const EXPECTED = "d2c7186598ab1a508a4f6064e4fa746323ab17c6";
const ACW_BODY = `<html><script>var arg1='${ARG1}'; acw_sc__v2();</script></html>`;

function makeSolver(id: string, challenges: string[]): Solver {
  return {
    id,
    challenges,
    async solve() {
      return { status: "solved" };
    },
  };
}

function makeContext(overrides: Partial<SolverContext> = {}): SolverContext {
  const url = overrides.url ?? "https://example.com/";
  const response: DetectionInput = overrides.response ?? {
    url,
    status: 403,
    headers: new Headers(),
    body: ACW_BODY,
    truncated: false,
  };
  const baseContext: SolverContext = {
    challenge: overrides.challenge ?? "acw",
    url,
    response,
    cookies: overrides.cookies ?? new CookieJar(),
    request:
      overrides.request ??
      (async () => {
        throw new Error("unexpected raw request");
      }),
  };
  return overrides.signal !== undefined
    ? { ...baseContext, signal: overrides.signal }
    : baseContext;
}

describe("SolverRegistry", () => {
  it("maps challenges with last-registration wins and keeps unique order", () => {
    const first = makeSolver("first", ["acw"]);
    const second = makeSolver("second", ["baxia"]);
    const registry = new SolverRegistry([first, second]);
    expect(registry.get("acw")).toBe(first);
    expect(registry.get("baxia")).toBe(second);
    expect(registry.list()).toEqual([first, second]);

    const override = makeSolver("override", ["acw", "cloudflare"]);
    expect(registry.register(override)).toBe(registry);
    expect(registry.get("acw")).toBe(override);
    expect(registry.get("cloudflare")).toBe(override);
    expect(registry.get("baxia")).toBe(second);
    expect(registry.list()).toEqual([first, second, override]);

    registry.register(override);
    expect(registry.list()).toEqual([first, second, override]);
    expect(registry.get("cloudflare")).toBe(override);
  });

  it("rejects empty id and empty challenge lists", () => {
    const registry = new SolverRegistry();
    expect(() => registry.register(makeSolver("", ["acw"]))).toThrow(TypeError);
    expect(() => registry.register(makeSolver("empty", []))).toThrow(TypeError);
  });
});

describe("built-in solvers", () => {
  it("ACW solver returns the acw_sc__v2 cookie or an unsolved reason", async () => {
    const solver = createAcwSolver();
    expect(solver.id).toBe("acw-sc-v2");
    expect(solver.challenges).toEqual(["acw"]);

    const solved = await solver.solve(makeContext({ challenge: "acw" }));
    expect(solved).toEqual({
      status: "solved",
      cookies: [
        {
          setCookie: `acw_sc__v2=${EXPECTED}; Path=/`,
          url: "https://example.com/",
        },
      ],
    });

    const unsolved = await solver.solve(
      makeContext({
        challenge: "acw",
        response: {
          url: "https://example.com/",
          status: 403,
          headers: new Headers(),
          body: "<html>no challenge</html>",
          truncated: false,
        },
      }),
    );
    expect(unsolved).toEqual({
      status: "unsolved",
      reason: "Could not extract arg1 from the ACW challenge",
    });
  });

  it("Aliyun WAF solver handles legacy ACW challenges without a DOM", async () => {
    const solver = createAliyunWafSolver();
    expect(solver.id).toBe("aliyun-waf");
    expect(solver.challenges).toEqual(["aliyun-waf"]);

    const solved = await solver.solve(
      makeContext({ challenge: "aliyun-waf" }),
    );
    expect(solved).toEqual({
      status: "solved",
      cookies: [
        {
          setCookie: `acw_sc__v2=${EXPECTED}; Path=/`,
          url: "https://example.com/",
        },
      ],
    });
  });

  it("Baxia warm solver requests the homepage once and succeeds on healthy HTML", async () => {
    const requested: { url: string; method: string | undefined }[] = [];
    const solver = createBaxiaWarmSolver();
    expect(solver.id).toBe("baxia-warm");
    expect(solver.challenges).toEqual(["baxia"]);

    const result = await solver.solve(
      makeContext({
        challenge: "baxia",
        url: "https://www.example.com/products/1",
        request: async (url, init) => {
          requested.push({
            url: url instanceof URL ? url.toString() : url,
            method: init?.method,
          });
          return fakeWaferResponse("<html><body>home</body></html>", {
            status: 200,
            url: "https://www.example.com/",
          });
        },
      }),
    );

    expect(result).toEqual({ status: "solved" });
    expect(requested).toHaveLength(1);
    expect(requested[0]).toEqual({
      url: "https://www.example.com/",
      method: "GET",
    });
  });

  it("Baxia warm solver refuses to self-request from the homepage", async () => {
    let called = false;
    const solver = createBaxiaWarmSolver();
    const result = await solver.solve(
      makeContext({
        challenge: "baxia",
        url: "https://www.example.com/",
        request: async () => {
          called = true;
          return fakeWaferResponse("<html>home</html>");
        },
      }),
    );
    expect(called).toBe(false);
    expect(result).toMatchObject({ status: "unsolved", requiresBrowser: true });
  });

  it("Baxia warm solver reports a still-challenged or failing homepage", async () => {
    const solver = createBaxiaWarmSolver();
    const challenged = await solver.solve(
      makeContext({
        challenge: "baxia",
        url: "https://www.example.com/products/1",
        request: async () =>
          fakeWaferResponse(
            `<html><script>location.href="/_____tmd_____/punish?x=1"</script><p>_____tmd_____</p></html>`,
            { status: 200, url: "https://www.example.com/" },
          ),
      }),
    );
    expect(challenged).toMatchObject({ status: "unsolved", requiresBrowser: true });
    if (challenged.status === "unsolved") {
      expect(challenged.reason).toContain("HTTP 200");
      expect(challenged.reason).toContain("baxia");
    }

    const failed = await solver.solve(
      makeContext({
        challenge: "baxia",
        url: "https://www.example.com/products/1",
        request: async () =>
          fakeWaferResponse("<html>forbidden</html>", {
            status: 403,
            url: "https://www.example.com/",
          }),
      }),
    );
    expect(failed).toMatchObject({ status: "unsolved", requiresBrowser: true });
    if (failed.status === "unsolved") {
      expect(failed.reason).toContain("HTTP 403");
    }
  });

  it("Cloudflare solver delegates to a browser solver and returns its cookies", async () => {
    const inputs: BrowserSolveInput[] = [];
    const browserSolver: BrowserSolver = {
      async solve(input) {
        inputs.push(input);
        return {
          cookies: [
            { setCookie: "cf_clearance=ok; Path=/", url: input.url },
          ],
        };
      },
    };
    const solver = createCloudflareSolver(browserSolver);
    expect(solver.id).toBe("cloudflare-browser");
    expect(solver.challenges).toEqual(["cloudflare"]);

    const jar = new CookieJar();
    jar.setCookie("__cf_bm=1; Path=/", "https://example.com/");
    const controller = new AbortController();
    const result = await solver.solve(
      makeContext({
        challenge: "cloudflare",
        url: "https://example.com/app",
        cookies: jar,
        signal: controller.signal,
      }),
    );

    expect(result).toEqual({
      status: "solved",
      cookies: [{ setCookie: "cf_clearance=ok; Path=/", url: "https://example.com/app" }],
    });
    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.url).toBe("https://example.com/app");
    expect(inputs[0]?.challenge).toBe("cloudflare");
    expect(inputs[0]?.cookies.map((cookie) => cookie.name)).toEqual(["__cf_bm"]);
    expect(inputs[0]?.signal).toBe(controller.signal);
  });

  it("Cloudflare solver reports disabled browser solving and empty cookie results", async () => {
    const disabled = createCloudflareSolver(null);
    const result = await disabled.solve(
      makeContext({ challenge: "cloudflare", url: "https://example.com/" }),
    );
    expect(result).toEqual({
      status: "unsolved",
      requiresBrowser: true,
      reason: "Cloudflare requires a browser solver but browser solving is disabled",
    });

    const empty = createCloudflareSolver({
      async solve() {
        return { cookies: [] };
      },
    });
    const emptyResult = await empty.solve(
      makeContext({ challenge: "cloudflare" }),
    );
    expect(emptyResult).toMatchObject({
      status: "unsolved",
      requiresBrowser: true,
    });
  });

  it("Cloudflare solver propagates browser errors unchanged", async () => {
    const failure = new BrowserSolverUnavailableError("patchright missing");
    const solver = createCloudflareSolver({
      async solve() {
        throw failure;
      },
    });
    await expect(solver.solve(makeContext({ challenge: "cloudflare" }))).rejects.toBe(
      failure,
    );
  });
});
