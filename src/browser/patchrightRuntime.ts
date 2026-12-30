import { BrowserSolverUnavailableError, WaferError } from "../errors";
import { isRecord } from "../guards";
import type {
  CookieToSet,
  PatchrightBrowserSolverOptions,
  StoredCookie,
} from "../types";

interface BrowserCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly path: string;
  readonly expires: number;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite?: string;
}

interface CookieParam extends Omit<BrowserCookie, "domain" | "path"> {
  readonly url?: string;
  readonly domain?: string;
  readonly path?: string;
}

interface Locator {
  first(): Locator;
  isVisible(): Promise<boolean>;
  click(options: { timeout: number }): Promise<void>;
}

interface Frame {
  url(): string;
  locator(selector: string): Locator;
}

interface Route {
  request(): { resourceType(): string; frame(): unknown };
  fulfill(options: {
    status: number;
    contentType: string;
    body: string;
  }): Promise<void>;
  continue(): Promise<void>;
}

interface Page {
  goto(
    url: string,
    options: { waitUntil: string; timeout: number },
  ): Promise<unknown>;
  content(): Promise<string>;
  evaluate<T>(
    pageFunction: () => T,
    arg?: undefined,
    options?: { isolatedContext: boolean },
  ): Promise<T>;
  mainFrame(): unknown;
  frames(): readonly Frame[];
  route(
    matches: (url: URL) => boolean,
    handler: (route: Route) => Promise<void>,
  ): Promise<void>;
}

interface Context {
  addCookies(cookies: readonly CookieParam[]): Promise<void>;
  cookies(url?: string): Promise<BrowserCookie[]>;
  newPage(): Promise<unknown>;
  close(): Promise<void>;
}

interface Browser {
  newContext(): Promise<unknown>;
  close(): Promise<void>;
}

interface ChromiumLauncher {
  launch(options: Record<string, unknown>): Promise<unknown>;
}

/** Browser resources owned by one solve call. */
export interface BrowserSession {
  /** Page in an isolated context. */
  readonly page: Page;
  /** Read cookies matching the target URL. */
  cookies(): Promise<readonly CookieToSet[]>;
  /** Whether a non-empty clearance cookie currently exists. */
  hasClearance(): Promise<boolean>;
  /** Return remaining milliseconds or throw the interruption error. */
  remaining(): number;
  /** Wait for the next poll while honoring interruption. */
  wait(): Promise<void>;
}

const PATCHRIGHT_UNAVAILABLE_MESSAGE =
  "patchright is not available. Run `npm install patchright` and " +
  "`npx patchright install chromium`, or provide a custom `browserSolver` " +
  "in ClientOptions.";

let chromiumPromise: Promise<ChromiumLauncher> | undefined;

function isChromiumLauncher(value: unknown): value is ChromiumLauncher {
  return isRecord(value) && typeof value["launch"] === "function";
}

async function importChromium(): Promise<ChromiumLauncher> {
  const moduleName = "patchright";
  try {
    const loaded: unknown = await import(moduleName);
    if (isRecord(loaded)) {
      if (isChromiumLauncher(loaded["chromium"])) return loaded["chromium"];
      const fallback = loaded["default"];
      if (isRecord(fallback) && isChromiumLauncher(fallback["chromium"])) {
        return fallback["chromium"];
      }
    }
  } catch (error) {
    throw new BrowserSolverUnavailableError(
      PATCHRIGHT_UNAVAILABLE_MESSAGE,
      error !== undefined ? { cause: error } : undefined,
    );
  }
  throw new BrowserSolverUnavailableError(PATCHRIGHT_UNAVAILABLE_MESSAGE);
}

function loadChromium(): Promise<ChromiumLauncher> {
  chromiumPromise ??= importChromium().catch((error: unknown) => {
    chromiumPromise = undefined;
    throw error;
  });
  return chromiumPromise;
}

function requireObject<T>(
  value: unknown,
  methods: readonly string[],
  label: string,
): T {
  if (!isRecord(value) ||
      methods.some((method) => typeof value[method] !== "function")) {
    throw new WaferError(`patchright returned an invalid ${label} object`, {
      code: "ERR_BROWSER_SOLVE_FAILED",
    });
  }
  return value as unknown as T;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseProxy(proxy: string): Record<string, string> {
  let parsed: URL;
  try {
    parsed = new URL(proxy);
  } catch {
    return { server: proxy };
  }
  return {
    server: `${parsed.protocol}//${parsed.host}`,
    ...(parsed.username ? { username: safeDecode(parsed.username) } : {}),
    ...(parsed.password ? { password: safeDecode(parsed.password) } : {}),
  };
}

function storedCookieToParam(
  cookie: StoredCookie,
  inputUrl: URL,
): CookieParam {
  const base = {
    name: cookie.name,
    value: cookie.value,
    expires: cookie.expiresAt !== null ? cookie.expiresAt / 1000 : -1,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
  };
  if (cookie.hostOnly) {
    const path = cookie.path.startsWith("/") ? cookie.path : `/${cookie.path}`;
    return { ...base, url: `${inputUrl.protocol}//${cookie.domain}${path}` };
  }
  return {
    ...base,
    domain: cookie.domain.startsWith(".") ? cookie.domain : `.${cookie.domain}`,
    path: cookie.path,
  };
}

function cookieToSet(cookie: BrowserCookie, url: string): CookieToSet {
  const parts = [`${cookie.name}=${cookie.value}`, `Path=${cookie.path || "/"}`];
  if (cookie.domain.startsWith(".")) parts.push(`Domain=${cookie.domain}`);
  if (cookie.expires > 0) {
    parts.push(`Expires=${new Date(cookie.expires * 1000).toUTCString()}`);
  }
  if (cookie.httpOnly) parts.push("HttpOnly");
  if (cookie.secure) parts.push("Secure");
  if (cookie.sameSite) parts.push(`SameSite=${cookie.sameSite}`);
  return { setCookie: parts.join("; "), url };
}

function abortError(signal: AbortSignal): WaferError {
  const reason: unknown = signal.reason;
  if (reason instanceof WaferError) return reason;
  return new WaferError(
    reason instanceof Error
      ? `Browser solve aborted: ${reason.message}`
      : "Browser solve aborted",
    {
      code: "ERR_BROWSER_SOLVE_ABORTED",
      ...(reason !== undefined ? { cause: reason } : {}),
    },
  );
}

/** Validate browser options when a lazy solver is constructed. */
export function validateBrowserOptions(options: PatchrightBrowserSolverOptions): void {
  const timeoutMs = options.timeoutMs ?? 60_000;
  if (!Number.isFinite(timeoutMs) ||
      timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new RangeError("timeoutMs must be a finite positive number at most 2147483647");
  }
}

/** Open isolated browser resources under a deadline that includes setup. */
export async function withBrowserSession<T>(
  options: PatchrightBrowserSolverOptions,
  input: {
    readonly url: string;
    readonly cookies?: readonly StoredCookie[];
    readonly signal?: AbortSignal;
  },
  label: string,
  pageMethods: readonly string[],
  task: (session: BrowserSession) => Promise<T>,
): Promise<T> {
  if (input.signal?.aborted) throw abortError(input.signal);
  const timeoutMs = options.timeoutMs ?? 60_000;
  const deadline = Date.now() + timeoutMs;
  let browser: Browser | undefined;
  let context: Context | undefined;
  let interruption: WaferError | undefined;
  let rejectInterruption: (error: WaferError) => void = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    rejectInterruption = reject;
  });
  const stop = (error: WaferError): void => {
    if (interruption) return;
    interruption = error;
    rejectInterruption(error);
    void browser?.close().catch(() => {});
  };
  const onAbort = (): void => {
    if (input.signal) stop(abortError(input.signal));
  };
  const onTimeout = (): void => stop(
    new WaferError(`${label} timed out after ${timeoutMs}ms`, {
      code: "ERR_BROWSER_SOLVE_TIMEOUT",
    }),
  );
  const timer = setTimeout(onTimeout, timeoutMs);
  input.signal?.addEventListener("abort", onAbort, { once: true });
  const remaining = (): number => {
    if (input.signal?.aborted) onAbort();
    if (Date.now() >= deadline) onTimeout();
    if (interruption) throw interruption;
    return Math.max(1, deadline - Date.now());
  };

  const work = (async (): Promise<T> => {
    try {
      const chromium = await loadChromium();
      remaining();
      const launched = await chromium.launch({
        headless: options.headless ?? true,
        timeout: remaining(),
        ...(options.channel !== undefined ? { channel: options.channel } : {}),
        ...(options.proxy !== undefined ? { proxy: parseProxy(options.proxy) } : {}),
      });
      browser = requireObject<Browser>(
        launched, ["newContext", "close"], "browser",
      );
      remaining();
      context = requireObject<Context>(
        await browser.newContext(),
        ["addCookies", "cookies", "newPage", "close"],
        "context",
      );
      remaining();
      if (input.cookies?.length) {
        const inputUrl = new URL(input.url);
        await context.addCookies(
          input.cookies.map((cookie) => storedCookieToParam(cookie, inputUrl)),
        );
        remaining();
      }
      const page = requireObject<Page>(
        await context.newPage(), pageMethods, "page",
      );
      remaining();
      const activeContext = context;
      return await task({
        page,
        remaining,
        async cookies() {
          remaining();
          const cookies = await activeContext.cookies(input.url);
          remaining();
          return cookies.map((cookie) => cookieToSet(cookie, input.url));
        },
        async hasClearance() {
          remaining();
          const cookies = await activeContext.cookies(input.url);
          remaining();
          return cookies.some(
            (cookie) => cookie.name === "cf_clearance" && cookie.value.length > 0,
          );
        },
        async wait() {
          const delay = Math.min(250, remaining());
          let pollTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              new Promise<void>((resolve) => {
                pollTimer = setTimeout(resolve, delay);
              }),
              interrupted,
            ]);
          } finally {
            clearTimeout(pollTimer);
          }
          remaining();
        },
      });
    } finally {
      await context?.close().catch(() => {});
      await browser?.close().catch(() => {});
    }
  })();

  try {
    return await Promise.race([work, interrupted]);
  } catch (error) {
    if (interruption) throw interruption;
    if (error instanceof WaferError) throw error;
    if (error instanceof Error && error.name === "TimeoutError") {
      onTimeout();
      throw interruption;
    }
    throw new WaferError(`${label} failed`, {
      code: "ERR_BROWSER_SOLVE_FAILED",
      ...(error !== undefined ? { cause: error } : {}),
    });
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
  }
}

/** Create a throttled attempt to click a visible checkbox in a Cloudflare frame. */
export function createTurnstileClicker(
  session: BrowserSession,
): () => Promise<void> {
  let lastAttempt = -Infinity;
  return async () => {
    session.remaining();
    if (Date.now() - lastAttempt < 1_500) return;
    lastAttempt = Date.now();
    for (const frame of session.page.frames()) {
      let url: URL;
      try {
        url = new URL(frame.url());
      } catch {
        continue;
      }
      if (url.protocol !== "https:" || url.hostname !== "challenges.cloudflare.com" ||
          !url.pathname.startsWith("/cdn-cgi/challenge-platform/")) {
        continue;
      }
      try {
        const checkbox = frame
          .locator('input[type="checkbox"], [role="checkbox"]')
          .first();
        if (await checkbox.isVisible()) {
          await checkbox.click({ timeout: Math.min(1_000, session.remaining()) });
          return;
        }
      } catch {
        // Frames may navigate or detach while a challenge is completing.
        session.remaining();
      }
    }
  };
}
