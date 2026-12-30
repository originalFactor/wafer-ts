import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureError, createMockFetch, makeResponse } from "./helpers";

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("patchright", () => ({ chromium: { launch } }));

function createBrowser() {
  const fields: { value: string }[] = [];
  const getResponse = vi.fn<() => unknown>(() => "turnstile-token");
  const mainFrame = {};
  const environment = {
    window: { turnstile: { getResponse } },
    document: { querySelectorAll: vi.fn(() => fields) },
    navigator: { userAgent: "wafer-test-browser" },
  };
  const page = {
    goto: vi.fn(async (_url: string, _options: { timeout: number }) => {}),
    content: vi.fn(async () => "<html>Welcome</html>"),
    evaluate: vi.fn(async (
      fn: () => unknown,
      _arg?: undefined,
      options?: { isolatedContext: boolean },
    ): Promise<unknown> => runInNewContext(`(${fn.toString()})()`, {
      ...environment,
      window: options?.isolatedContext === false ? environment.window : {},
    })),
    mainFrame: vi.fn(() => mainFrame),
    frames: vi.fn<() => unknown[]>(() => []),
    route: vi.fn(async (
      _matches: (url: URL) => boolean,
      _handler: (route: {
        request(): { resourceType(): string; frame(): unknown };
        fulfill(options: { status: number; contentType: string; body: string }): Promise<void>;
        continue(): Promise<void>;
      }) => Promise<void>,
    ) => {}),
  };
  const context = {
    addCookies: vi.fn(async (_cookies: unknown) => {}),
    cookies: vi.fn<(_url?: string) => Promise<unknown[]>>(async () => []),
    newPage: vi.fn(async () => page),
    close: vi.fn(async () => {}),
  };
  const browser = {
    newContext: vi.fn(async () => context),
    close: vi.fn(async () => {}),
  };
  launch.mockResolvedValue(browser);
  return { page, context, browser, fields, getResponse, environment, mainFrame };
}

let api: typeof import("../src/index");
let mock: ReturnType<typeof createBrowser>;

beforeEach(async () => {
  vi.resetModules();
  launch.mockReset();
  vi.useFakeTimers();
  mock = createBrowser();
  api = await import("../src/index");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("patchright Turnstile token solver", () => {
  it("constructs lazily and validates options without launching", () => {
    expect(typeof api.createPatchrightTurnstileSolver().solve).toBe("function");
    for (const timeoutMs of [0, -1, NaN, Infinity, 2_147_483_648]) {
      expect(() => api.createPatchrightTurnstileSolver({ timeoutMs })).toThrow(RangeError);
    }
    expect(launch).not.toHaveBeenCalled();
  });

  it("reads the API in the main world without response fields or clearance cookies and closes resources", async () => {
    const result = await api.createPatchrightTurnstileSolver().solve({ url: "https://example.com/form" });
    expect(result).toEqual({ token: "turnstile-token", cookies: [], userAgent: "wafer-test-browser" });
    expect(mock.page.goto).toHaveBeenCalledWith("https://example.com/form", {
      waitUntil: "domcontentloaded", timeout: expect.any(Number),
    });
    expect(mock.page.route).not.toHaveBeenCalled();
    expect(mock.page.evaluate).toHaveBeenCalledWith(
      expect.any(Function), undefined, { isolatedContext: false },
    );
    expect(mock.context.close).toHaveBeenCalledOnce();
    expect(mock.browser.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["", "   ", undefined])("falls back to the first non-empty response field when the API returns %s", async (value) => {
    mock.getResponse.mockReturnValue(value);
    mock.fields.push({ value: "" }, { value: "field-token" });
    const result = await api.createPatchrightTurnstileSolver().solve({ url: "https://example.com/" });
    expect(result.token).toBe("field-token");
    expect(mock.environment.document.querySelectorAll).toHaveBeenCalledWith(
      expect.stringContaining('textarea[name="cf-turnstile-response"]'),
    );
    expect(mock.environment.document.querySelectorAll).toHaveBeenCalledWith(
      expect.stringContaining('input[name="cf-response"]'),
    );
  });

  it("reads response fields when getResponse throws before widget initialization", async () => {
    mock.getResponse.mockImplementation(() => { throw new Error("Widget not ready"); });
    mock.fields.push({ value: "field-token" });
    const result = await api.createPatchrightTurnstileSolver().solve({ url: "https://example.com/" });
    expect(result.token).toBe("field-token");
  });

  it("renders a minimal widget only for the target main document and preserves widget parameters", async () => {
    const field = { value: "" };
    mock.getResponse.mockReturnValue("");
    mock.fields.push(field);
    const render = vi.fn((_selector: string, parameters: { callback(token: string): void }) => {
      parameters.callback("minimal-token");
    });
    const attack = '</script><script>throw new Error("injected")</script>';
    const fulfill = vi.fn(async (options: { body: string }) => {
      expect(options.body).not.toContain(attack);
      expect(options.body).toContain("\\u003c");
      expect(options.body).toContain("https://challenges.cloudflare.com/turnstile/v0/api.js");
      const script = /<script>([\s\S]*?)<\/script>/.exec(options.body)?.[1];
      expect(script).toBeDefined();
      const window: { turnstile: { render: typeof render }; __waferTurnstileOnload?: () => void } = {
        turnstile: { render },
      };
      runInNewContext(script ?? "", { window, document: { getElementById: () => field } });
      window.__waferTurnstileOnload?.();
    });
    const next = vi.fn(async () => {});
    mock.page.goto.mockImplementation(async () => {
      const [matches, handler] = mock.page.route.mock.calls[0]!;
      expect(matches(new URL("https://example.com/form?x=1"))).toBe(true);
      expect(matches(new URL("https://example.com/form?x=2"))).toBe(false);
      expect(matches(new URL("https://challenges.cloudflare.com/turnstile/v0/api.js"))).toBe(false);
      await handler({
        request: () => ({ resourceType: () => "document", frame: () => mock.mainFrame }),
        fulfill, continue: next,
      });
      await handler({
        request: () => ({ resourceType: () => "document", frame: () => ({}) }),
        fulfill, continue: next,
      });
      await handler({
        request: () => ({ resourceType: () => "script", frame: () => mock.mainFrame }),
        fulfill, continue: next,
      });
    });
    const result = await api.createPatchrightTurnstileSolver().solve({
      url: "https://example.com/form?x=1#widget", siteKey: attack,
      action: "login", cData: "custom", chlPageData: "page-data",
    });
    expect(result.token).toBe("minimal-token");
    expect(render).toHaveBeenCalledWith("#wafer-turnstile", expect.objectContaining({
      sitekey: attack, action: "login", cData: "custom", chlPageData: "page-data",
    }));
    expect(fulfill).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledTimes(2);
  });

  it("forwards launch settings, seeds host and domain cookies, and serializes resulting cookies", async () => {
    const jar = new api.CookieJar();
    jar.setCookie("host=one; Path=/app; Secure; HttpOnly", "https://example.com/app");
    jar.setCookie("domain=two; Domain=example.com; Path=/; Max-Age=60", "https://example.com/app");
    mock.context.cookies.mockResolvedValue([{
      name: "session", value: "ok", domain: ".example.com", path: "/",
      expires: 2_000_000_000, httpOnly: true, secure: true, sameSite: "Lax",
    }]);
    const result = await api.createPatchrightTurnstileSolver({
      headless: false, channel: "chrome", proxy: "http://user%40name:p%3Ass@localhost:8080",
    }).solve({ url: "https://example.com/app", cookies: jar.getCookies("https://example.com/app") });
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({
      headless: false, channel: "chrome",
      proxy: { server: "http://localhost:8080", username: "user@name", password: "p:ss" },
    }));
    expect(mock.context.addCookies).toHaveBeenCalledWith([
      expect.objectContaining({ name: "host", url: "https://example.com/app", expires: -1, httpOnly: true }),
      expect.objectContaining({ name: "domain", domain: ".example.com", path: "/", expires: expect.any(Number) }),
    ]);
    expect(result.cookies).toEqual([{
      setCookie: "session=ok; Path=/; Domain=.example.com; Expires=Wed, 18 May 2033 03:33:20 GMT; HttpOnly; Secure; SameSite=Lax",
      url: "https://example.com/app",
    }]);
  });

  it("automatically clicks a visible checkbox only in a Cloudflare challenge frame", async () => {
    mock.getResponse.mockReturnValue("");
    const click = vi.fn(async () => { mock.getResponse.mockReturnValue("clicked-token"); });
    const checkbox = { first() { return this; }, isVisible: async () => true, click };
    const unrelated = vi.fn();
    mock.page.frames.mockReturnValue([
      { url: () => "https://example.com/", locator: unrelated },
      { url: () => "https://challenges.cloudflare.com.attacker.test/cdn-cgi/challenge-platform/", locator: unrelated },
      { url: () => "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile/", locator: () => checkbox },
    ]);
    const pending = api.createPatchrightTurnstileSolver().solve({ url: "https://example.com/" });
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(250);
    expect((await pending).token).toBe("clicked-token");
    expect(click).toHaveBeenCalledOnce();
    expect(unrelated).not.toHaveBeenCalled();
  });

  it("waits for passive completion when autoSolve is disabled", async () => {
    mock.getResponse.mockReturnValueOnce("").mockReturnValue("passive-token");
    const pending = api.createPatchrightTurnstileSolver({ autoSolve: false }).solve({ url: "https://example.com/" });
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(250);
    expect((await pending).token).toBe("passive-token");
    expect(mock.page.frames).not.toHaveBeenCalled();
  });

  it("retries page evaluation after a navigation destroys its execution context", async () => {
    mock.page.evaluate.mockRejectedValueOnce(new Error("Execution context was destroyed, most likely because of a navigation"));
    const pending = api.createPatchrightTurnstileSolver().solve({ url: "https://example.com/" });
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(250);
    expect((await pending).token).toBe("turnstile-token");
  });

  it.each([
    { url: "file:///tmp/widget" }, { url: "relative/path" },
    { url: "https://example.com/", siteKey: " " },
    { url: "https://example.com/", action: "login" },
  ])("rejects invalid input before launching: %j", async (input) => {
    await expect(api.createPatchrightTurnstileSolver().solve(input)).rejects.toBeInstanceOf(TypeError);
    expect(launch).not.toHaveBeenCalled();
  });

  it("rejects an already aborted call before launching", async () => {
    const controller = new AbortController();
    const reason = new Error("cancelled");
    controller.abort(reason);
    await expect(api.createPatchrightTurnstileSolver().solve({
      url: "https://example.com/", signal: controller.signal,
    })).rejects.toMatchObject({ code: "ERR_BROWSER_SOLVE_ABORTED", cause: reason });
    expect(launch).not.toHaveBeenCalled();
  });

  it("times out on an empty token and closes the browser", async () => {
    mock.getResponse.mockReturnValue("");
    const pending = captureError(api.createPatchrightTurnstileSolver({ timeoutMs: 500 }).solve({ url: "https://example.com/" }));
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(500);
    expect(await pending).toMatchObject({ code: "ERR_BROWSER_SOLVE_TIMEOUT" });
    expect(mock.browser.close).toHaveBeenCalled();
    expect(mock.context.close).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("honors cancellation while navigation is pending", async () => {
    mock.page.goto.mockImplementation(() => new Promise(() => {}));
    const controller = new AbortController();
    const pending = captureError(api.createPatchrightTurnstileSolver().solve({
      url: "https://example.com/", signal: controller.signal,
    }));
    await vi.dynamicImportSettled();
    const reason = new api.WaferError("caller cancelled", { code: "ERR_CALLER" });
    controller.abort(reason);
    expect(await pending).toBe(reason);
    expect(mock.browser.close).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds browser startup and closes a browser returned after timeout", async () => {
    let completeLaunch: (browser: unknown) => void = () => {};
    launch.mockImplementation(() => new Promise((resolve) => { completeLaunch = resolve; }));
    const pending = captureError(api.createPatchrightTurnstileSolver({ timeoutMs: 100 }).solve({ url: "https://example.com/" }));
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toMatchObject({ code: "ERR_BROWSER_SOLVE_TIMEOUT" });
    completeLaunch(mock.browser);
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.browser.close).toHaveBeenCalled();
    expect(mock.browser.newContext).not.toHaveBeenCalled();
  });

  it("wraps browser errors with their cause and permits a later launch retry", async () => {
    const cause = new Error("launch failed");
    launch.mockRejectedValueOnce(cause);
    const solver = api.createPatchrightTurnstileSolver();
    await expect(solver.solve({ url: "https://example.com/" })).rejects.toMatchObject({
      code: "ERR_BROWSER_SOLVE_FAILED", cause,
    });
    expect((await solver.solve({ url: "https://example.com/" })).token).toBe("turnstile-token");
  });

  it("retries loading after rejecting an invalid optional module shape", async () => {
    vi.doMock("patchright", () => ({}));
    const solver = api.createPatchrightTurnstileSolver();
    try {
      await expect(solver.solve({ url: "https://example.com/" })).rejects.toMatchObject({
        code: "ERR_BROWSER_SOLVER_UNAVAILABLE",
      });
    } finally {
      vi.doMock("patchright", () => ({ chromium: { launch } }));
    }
    expect((await solver.solve({ url: "https://example.com/" })).token).toBe("turnstile-token");
  });
});

describe("Cloudflare clearance with the shared browser session", () => {
  it("installs cookies and replays the HTTP request after automatic checkbox completion", async () => {
    const click = vi.fn(async () => {
      mock.context.cookies.mockResolvedValue([{
        name: "cf_clearance", value: "clear", domain: "example.com", path: "/",
        expires: -1, httpOnly: true, secure: true,
      }]);
    });
    const checkbox = { first() { return this; }, isVisible: async () => true, click };
    mock.page.frames.mockReturnValue([{
      url: () => "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile/",
      locator: () => checkbox,
    }]);
    const transport = createMockFetch((_request, index) => index === 0
      ? makeResponse({ status: 403, body: "<h1>Just a moment...</h1>" })
      : makeResponse({ body: "Welcome" }));
    const client = api.createClient({
      transport: transport.fetch,
      browserSolver: api.createPatchrightBrowserSolver({ autoSolve: true }),
    });
    const pending = client.fetch("https://example.com/");
    await vi.waitFor(() => expect(click).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(250);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.wafer).toMatchObject({
      initialChallenge: "cloudflare", challenge: null, solver: "cloudflare-browser",
      replayed: true, retries: 0,
    });
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.headers.get("cookie")).toBe("cf_clearance=clear");
    await client.close();
  });

  it("keeps requiring clearance cookies and challenge-free HTML", async () => {
    const clearance = {
      name: "cf_clearance", value: "clear", domain: "example.com", path: "/",
      expires: -1, httpOnly: true, secure: true,
    };
    mock.context.cookies.mockResolvedValue([clearance]);
    mock.page.content.mockResolvedValueOnce("<html>Just a moment...</html>");
    const pending = api.createPatchrightBrowserSolver().solve({
      url: "https://example.com/", challenge: "cloudflare", cookies: [],
    });
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(250);
    expect((await pending).cookies).toEqual([{
      setCookie: "cf_clearance=clear; Path=/; HttpOnly; Secure", url: "https://example.com/",
    }]);
    expect(mock.page.content).toHaveBeenCalledTimes(2);
    expect(mock.page.frames).not.toHaveBeenCalled();
    expect(mock.context.close).toHaveBeenCalledOnce();
  });
});
