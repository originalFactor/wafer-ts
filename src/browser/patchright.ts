import { hasCloudflareChallengeBody } from "../detectors/cloudflare";
import { BrowserSolverUnavailableError, WaferError } from "../errors";
import { isRecord } from "../guards";
import type {
  BrowserSolveInput,
  BrowserSolveResult,
  BrowserSolver,
  CookieToSet,
  PatchrightBrowserSolverOptions,
  StoredCookie,
} from "../types";

export type { PatchrightBrowserSolverOptions } from "../types";

interface PlaywrightProxy {
  readonly server: string;
  readonly username?: string;
  readonly password?: string;
}

interface PlaywrightCookieParam {
  readonly name: string;
  readonly value: string;
  readonly url?: string;
  readonly domain?: string;
  readonly path?: string;
  readonly expires?: number;
  readonly httpOnly?: boolean;
  readonly secure?: boolean;
}

interface PlaywrightCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly path: string;
  readonly expires: number;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite?: string;
}

interface PlaywrightPage {
  goto(
    url: string,
    options?: { waitUntil?: string; timeout?: number },
  ): Promise<unknown>;
  content(): Promise<string>;
}

interface PlaywrightContext {
  addCookies(cookies: readonly PlaywrightCookieParam[]): Promise<void>;
  cookies(url?: string): Promise<PlaywrightCookie[]>;
  newPage(): Promise<unknown>;
  close(): Promise<void>;
}

interface PlaywrightBrowser {
  newContext(options?: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

interface ChromiumLauncher {
  launch(options?: Record<string, unknown>): Promise<unknown>;
}

const PATCHRIGHT_UNAVAILABLE_MESSAGE =
  "patchright is not available. Run `npm install patchright` and " +
  "`npx patchright install chromium`, or provide a custom `browserSolver` " +
  "in ClientOptions.";

function isChromiumLauncher(value: unknown): value is ChromiumLauncher {
  return isRecord(value) && typeof value["launch"] === "function";
}

/** Extract the chromium launcher from ESM or CJS patchright module shapes. */
function extractChromium(loaded: unknown): ChromiumLauncher | null {
  if (!isRecord(loaded)) return null;
  const direct = loaded["chromium"];
  if (isChromiumLauncher(direct)) return direct;
  const defaultExport = loaded["default"];
  if (isRecord(defaultExport)) {
    const nested = defaultExport["chromium"];
    if (isChromiumLauncher(nested)) return nested;
  }
  return null;
}

/**
 * Load patchright lazily so constructing the solver never imports it.
 * A static import cannot work because patchright is an optional peer package.
 */
async function loadChromium(): Promise<ChromiumLauncher> {
  const moduleName = "patchright";
  let loaded: unknown;
  try {
    loaded = await import(moduleName);
  } catch (error) {
    throw new BrowserSolverUnavailableError(
      PATCHRIGHT_UNAVAILABLE_MESSAGE,
      error !== undefined ? { cause: error } : undefined,
    );
  }
  const chromium = extractChromium(loaded);
  if (!chromium) {
    throw new BrowserSolverUnavailableError(PATCHRIGHT_UNAVAILABLE_MESSAGE);
  }
  return chromium;
}

/** Validate a browser/context/page object returned by patchright. */
function requireObject<T>(
  value: unknown,
  methods: readonly string[],
  label: string,
): T {
  if (!isRecord(value)) {
    throw new WaferError(`patchright returned no ${label} object`, {
      code: "ERR_BROWSER_SOLVE_FAILED",
    });
  }
  for (const method of methods) {
    if (typeof value[method] !== "function") {
      throw new WaferError(`patchright ${label} is missing ${method}()`, {
        code: "ERR_BROWSER_SOLVE_FAILED",
      });
    }
  }
  // The method names were validated above; this boundary cast supplies the
  // Playwright API shape without a type dependency on the optional package.
  const typed = value as unknown as T;
  return typed;
}

/** Safely decode a percent-encoded URL component. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Convert a proxy URL into Playwright's proxy option. */
function parseProxy(proxy: string): PlaywrightProxy {
  let parsed: URL;
  try {
    parsed = new URL(proxy);
  } catch {
    return { server: proxy };
  }
  const server = `${parsed.protocol}//${parsed.host}`;
  if (parsed.username || parsed.password) {
    return {
      server,
      ...(parsed.username ? { username: safeDecode(parsed.username) } : {}),
      ...(parsed.password ? { password: safeDecode(parsed.password) } : {}),
    };
  }
  return { server };
}

/** Convert a stored wafer cookie into a Playwright addCookies parameter. */
function storedCookieToParam(
  cookie: StoredCookie,
  inputUrl: URL,
): PlaywrightCookieParam {
  const expires = cookie.expiresAt !== null ? cookie.expiresAt / 1000 : -1;
  const base = {
    name: cookie.name,
    value: cookie.value,
    expires,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
  };
  if (cookie.hostOnly) {
    const path = cookie.path.startsWith("/") ? cookie.path : `/${cookie.path}`;
    return { ...base, url: `${inputUrl.protocol}//${cookie.domain}${path}` };
  }
  const domain = cookie.domain.startsWith(".")
    ? cookie.domain
    : `.${cookie.domain}`;
  return { ...base, domain, path: cookie.path };
}

/** Serialize a Playwright cookie into a Set-Cookie header value. */
function playwrightCookieToSetCookie(cookie: PlaywrightCookie): string {
  const parts = [`${cookie.name}=${cookie.value}`];
  const path = cookie.path || "/";
  parts.push(`Path=${path}`);
  if (cookie.domain.startsWith(".")) parts.push(`Domain=${cookie.domain}`);
  if (typeof cookie.expires === "number" && cookie.expires > 0) {
    parts.push(`Expires=${new Date(cookie.expires * 1000).toUTCString()}`);
  }
  if (cookie.httpOnly) parts.push("HttpOnly");
  if (cookie.secure) parts.push("Secure");
  if (cookie.sameSite) parts.push(`SameSite=${cookie.sameSite}`);
  return parts.join("; ");
}

/** Build the WaferError thrown when the caller aborts browser solving. */
function abortError(signal: AbortSignal): WaferError {
  const reason: unknown = signal.reason;
  if (reason instanceof WaferError) return reason;
  if (reason instanceof Error) {
    return new WaferError(`Browser solve aborted: ${reason.message}`, {
      code: "ERR_BROWSER_SOLVE_ABORTED",
      cause: reason,
    });
  }
  return new WaferError("Browser solve aborted", {
    code: "ERR_BROWSER_SOLVE_ABORTED",
    ...(reason !== undefined ? { cause: reason } : {}),
  });
}

/** Build the WaferError thrown when browser solving exceeds its deadline. */
function timeoutError(timeoutMs: number): WaferError {
  return new WaferError(
    `Cloudflare browser solve timed out after ${timeoutMs}ms`,
    { code: "ERR_BROWSER_SOLVE_TIMEOUT" },
  );
}

/** Sleep for ms while rejecting immediately when the signal aborts. */
function waitPoll(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = (): void => {
      cleanup();
      reject(signal ? abortError(signal) : new WaferError("Browser solve aborted", { code: "ERR_BROWSER_SOLVE_ABORTED" }));
    };
    function cleanup(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Create a lazy patchright-backed browser solver for Cloudflare challenges.
 * Constructing the solver performs no imports or browser launches.
 */
export function createPatchrightBrowserSolver(
  options?: PatchrightBrowserSolverOptions,
): BrowserSolver {
  return {
    async solve(input: BrowserSolveInput): Promise<BrowserSolveResult> {
      const signal = input.signal;
      if (signal?.aborted) throw abortError(signal);

      const timeoutMs = options?.timeoutMs ?? 60_000;
      const deadline = Date.now() + timeoutMs;
      const chromium = await loadChromium();
      if (signal?.aborted) throw abortError(signal);

      const launchOptions: Record<string, unknown> = {
        headless: options?.headless ?? true,
      };
      if (options?.channel !== undefined) {
        launchOptions["channel"] = options.channel;
      }
      if (options?.proxy !== undefined) {
        launchOptions["proxy"] = parseProxy(options.proxy);
      }

      const launched = await chromium.launch(launchOptions);
      const browser = requireObject<PlaywrightBrowser>(
        launched,
        ["newContext", "close"],
        "browser",
      );

      const onAbort = (): void => {
        void browser.close().catch(() => {});
      };
      let abortListenerAttached = false;
      let context: PlaywrightContext | null = null;

      if (signal) {
        if (signal.aborted) {
          await browser.close().catch(() => {});
          throw abortError(signal);
        }
        signal.addEventListener("abort", onAbort, { once: true });
        abortListenerAttached = true;
      }

      try {
        const contextValue = await browser.newContext();
        context = requireObject<PlaywrightContext>(
          contextValue,
          ["addCookies", "cookies", "newPage", "close"],
          "context",
        );

        if (input.cookies.length > 0) {
          const inputUrl = new URL(input.url);
          const params = input.cookies.map((cookie) =>
            storedCookieToParam(cookie, inputUrl),
          );
          await context.addCookies(params);
        }

        const pageValue = await context.newPage();
        const page = requireObject<PlaywrightPage>(
          pageValue,
          ["goto", "content"],
          "page",
        );

        if (signal?.aborted) throw abortError(signal);
        const remainingForGoto = deadline - Date.now();
        if (remainingForGoto <= 0) throw timeoutError(timeoutMs);
        try {
          await page.goto(input.url, {
            waitUntil: "domcontentloaded",
            timeout: remainingForGoto,
          });
        } catch (error) {
          if (signal?.aborted) throw abortError(signal);
          if (error instanceof Error && error.name === "TimeoutError") {
            throw timeoutError(timeoutMs);
          }
          throw error;
        }

        for (;;) {
          if (signal?.aborted) throw abortError(signal);
          if (Date.now() >= deadline) throw timeoutError(timeoutMs);

          let current: PlaywrightCookie[];
          try {
            current = await context.cookies(input.url);
          } catch (error) {
            if (signal?.aborted) throw abortError(signal);
            throw error;
          }

          const hasClearance = current.some(
            (cookie) =>
              cookie.name === "cf_clearance" &&
              typeof cookie.value === "string" &&
              cookie.value.length > 0,
          );
          if (hasClearance) {
            let html: string;
            try {
              html = await page.content();
            } catch (error) {
              if (signal?.aborted) throw abortError(signal);
              throw error;
            }
            if (!hasCloudflareChallengeBody(html)) {
              const finalCookies = await context.cookies(input.url);
              const cookies: CookieToSet[] = finalCookies.map((cookie) => ({
                setCookie: playwrightCookieToSetCookie(cookie),
                url: input.url,
              }));
              return { cookies };
            }
          }

          const remaining = deadline - Date.now();
          if (remaining <= 0) throw timeoutError(timeoutMs);
          await waitPoll(Math.min(250, remaining), signal);
        }
      } catch (error) {
        if (signal?.aborted) throw abortError(signal);
        throw error;
      } finally {
        if (abortListenerAttached) {
          signal?.removeEventListener("abort", onAbort);
        }
        if (context) {
          try {
            await context.close();
          } catch {
            // Browser close may already have closed the context.
          }
        }
        try {
          await browser.close();
        } catch {
          // The browser may already be closed after an abort.
        }
      }
    },
  };
}
