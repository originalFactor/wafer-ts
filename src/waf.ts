import { ALIYUN_WAF_MAX_CHALLENGE_BYTES } from "./aliyun-waf";
import { createPatchrightBrowserSolver } from "./browser/patchright";
import { CookieJar } from "./cookies";
import { builtinDetectors, detectChallenge } from "./detect";
import {
  buildRequestHeaders,
  getHeaderFromList,
  normalizeHeadersInit,
} from "./headers";
import { wrapResponse } from "./response";
import { createAcwSolver } from "./solvers/acw";
import { createAliyunWafSolver } from "./solvers/aliyun-waf";
import { createBaxiaWarmSolver } from "./solvers/baxia-warm";
import { createCloudflareSolver } from "./solvers/cloudflare";
import { SolverRegistry } from "./solvers/registry";
import type {
  BrowserSolver,
  ChallengeDetector,
  ChallengeType,
  DetectionInput,
  FetchResponse,
  Solver,
  WaferRequestInit,
  WaferResponse,
} from "./types";
import { createWafBrowserUserAgent } from "./waf-user-agent";
import {
  isHtmlResponse,
  normalizeWafRequest,
  raceAbort,
  readHtmlPrefix,
  storeResponseCookies,
  type WafFetchHandler,
  type WafFetchInit,
} from "./waf-utils";

const MAX_WAF_ORIGINS = 128;
const MAX_COOKIES_PER_ORIGIN = 64;
const WAF_STATE_IDLE_MS = 30 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 3;
const WAF_COOKIE_NAME =
  /^(?:acw_|ssxmod_|aliyungf_|_aliyunwaf_|cf_clearance$|__cf_bm$|__cfruid$|_cfuvid$|cf_chl_|x5sec$|x5secdata$|baxia$|tmd$|cna$)/i;

/** Cached cookies and activity timestamp for one origin. */
export interface WafOriginState {
  /** Bounded cookie jar for WAF cookies issued by the origin. */
  readonly cookies: CookieJar;
  /** Last access timestamp in milliseconds. */
  lastUsed: number;
}

/** Bounded per-origin WAF cookie state shared between requests. */
export interface WafState {
  /** Per-origin WAF state keyed by URL origin. */
  readonly origins: Map<string, WafOriginState>;
}

/** Options accepted by withWaf. */
export interface WafOptions {
  /** Fetch implementation used for requests, solver calls and replay. */
  fetchImpl?: WafFetchHandler;
  /** Shared WAF state; omitted uses the module-level state. */
  state?: WafState;
  /** Custom detectors run before the built-in detectors. */
  detectors?: readonly ChallengeDetector[];
  /** Custom solvers registered after the built-ins. */
  solvers?: readonly Solver[];
  /** Browser solver for Cloudflare challenges; false disables browser solving. */
  browserSolver?: BrowserSolver | false;
  /** Maximum challenge rounds per request, default 3. */
  maxAttempts?: number;
  /** Maximum HTML bytes read for challenge detection, default 2 MiB. */
  detectBytes?: number;
}

/** Create an empty WAF state container. */
export function createWafState(): WafState {
  return { origins: new Map() };
}

const sharedWafState = createWafState();
const inflightByState = new WeakMap<WafState, Map<string, Promise<unknown>>>();

function inflightFor(state: WafState): Map<string, Promise<unknown>> {
  let map = inflightByState.get(state);
  if (!map) {
    map = new Map();
    inflightByState.set(state, map);
  }
  return map;
}

function originState(
  state: WafState,
  origin: string,
  now = Date.now(),
): WafOriginState {
  const existing = state.origins.get(origin);
  if (existing) {
    existing.lastUsed = now;
    state.origins.delete(origin);
    state.origins.set(origin, existing);
    return existing;
  }
  const inflight = inflightFor(state);
  if (state.origins.size >= MAX_WAF_ORIGINS) {
    for (const [key, value] of state.origins) {
      if (!inflight.has(key) && now - value.lastUsed > WAF_STATE_IDLE_MS) {
        state.origins.delete(key);
      }
    }
    while (state.origins.size >= MAX_WAF_ORIGINS) {
      let victim: string | undefined;
      for (const [key] of state.origins) {
        if (!inflight.has(key)) {
          victim = key;
          break;
        }
      }
      if (victim === undefined) break;
      state.origins.delete(victim);
    }
  }
  const created: WafOriginState = {
    cookies: new CookieJar(MAX_COOKIES_PER_ORIGIN),
    lastUsed: now,
  };
  if (state.origins.size < MAX_WAF_ORIGINS) {
    state.origins.set(origin, created);
  }
  return created;
}

function applyOriginCookies(
  origin: WafOriginState,
  init: WafFetchInit,
  url: string,
): WafFetchInit {
  const headers = buildRequestHeaders(
    [],
    normalizeHeadersInit(init.headers),
    origin.cookies,
    url,
  );
  return { ...init, headers: new Headers(headers) };
}

function buildSolverRegistry(options: WafOptions): SolverRegistry {
  const browserSolver =
    options.browserSolver === false
      ? null
      : (options.browserSolver ?? createPatchrightBrowserSolver());
  const registry = new SolverRegistry([
    createAcwSolver(),
    createAliyunWafSolver(),
    createBaxiaWarmSolver(),
    createCloudflareSolver(browserSolver),
  ]);
  for (const solver of options.solvers ?? []) registry.register(solver);
  return registry;
}

async function inspectForChallenge(
  response: Response,
  requestUrl: string,
  method: string,
  detectors: readonly ChallengeDetector[],
  detectBytes: number,
): Promise<{ challenge: ChallengeType; input: DetectionInput } | null> {
  const headerInput: DetectionInput = {
    url: response.url || requestUrl,
    status: response.status,
    headers: response.headers,
    body: "",
    truncated: false,
  };
  const headerChallenge = detectChallenge(headerInput, detectors);
  if (headerChallenge) return { challenge: headerChallenge, input: headerInput };
  if (method === "HEAD" || !isHtmlResponse(response)) return null;
  const html = await readHtmlPrefix(response, detectBytes);
  if (html === null) return null;
  const input: DetectionInput = {
    url: response.url || requestUrl,
    status: response.status,
    headers: response.headers,
    body: html,
    truncated: false,
  };
  const challenge = detectChallenge(input, detectors);
  return challenge ? { challenge, input } : null;
}

function userAgentFrom(headers: WafFetchInit["headers"]): string | undefined {
  const value = getHeaderFromList(normalizeHeadersInit(headers), "user-agent");
  return value ?? undefined;
}

/** Wrap fetch with generic detection, challenge solving and replay. */
export async function withWaf(
  input: RequestInfo | URL,
  init?: WafFetchInit,
  options: WafOptions = {},
): Promise<Response> {
  const fetchImpl = (options.fetchImpl ?? globalThis.fetch) as WafFetchHandler;
  const state = options.state ?? sharedWafState;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const detectBytes = options.detectBytes ?? ALIYUN_WAF_MAX_CHALLENGE_BYTES;
  const detectors = [...(options.detectors ?? []), ...builtinDetectors];
  const registry = buildSolverRegistry(options);
  const normalized = await normalizeWafRequest(input, init);
  if (!normalized) return fetchImpl(input, init);

  const { url, init: baseInit, snapshot } = normalized;
  const method = (baseInit.method ?? "GET").toUpperCase();
  const signal = baseInit.signal ?? undefined;
  const origin = originState(state, url.origin);
  const inflight = inflightFor(state);
  const solverUserAgent =
    userAgentFrom(baseInit.headers) ?? createWafBrowserUserAgent();
  let currentUrl = url;
  let currentInit = applyOriginCookies(origin, baseInit, url.href);
  let lastResponse: Response | undefined;

  const rawSolverRequest = async (
    target: string | URL,
    rawInit: WaferRequestInit = {},
  ): Promise<WaferResponse> => {
    const targetUrl = new URL(String(target), currentUrl);
    const headers = new Headers(
      applyOriginCookies(origin, rawInit as WafFetchInit, targetUrl.href).headers,
    );
    if (!headers.has("user-agent")) headers.set("user-agent", solverUserAgent);
    const response = await fetchImpl(targetUrl, {
      ...rawInit,
      method: (rawInit.method ?? "GET").toUpperCase(),
      headers,
      ...(rawInit.signal === undefined && signal !== undefined
        ? { signal }
        : {}),
    } as WafFetchInit);
    const effectiveUrl = response.url || targetUrl.href;
    storeResponseCookies(
      origin.cookies,
      response,
      effectiveUrl,
      WAF_COOKIE_NAME,
    );
    return wrapResponse(
      response as unknown as FetchResponse,
      {
        initialChallenge: null,
        challenge: null,
        solver: null,
        replayed: false,
        retries: 0,
      },
      effectiveUrl,
    );
  };

  for (let round = 0; round < maxAttempts; round += 1) {
    const response =
      round === 0 && normalized.passthrough !== undefined
        ? await fetchImpl(normalized.passthrough, currentInit)
        : await fetchImpl(currentUrl, currentInit);
    const requestUrl = currentUrl.href;
    const effectiveUrl = response.url || requestUrl;
    const hit = await inspectForChallenge(
      response,
      requestUrl,
      method,
      detectors,
      detectBytes,
    );
    storeResponseCookies(origin.cookies, response, effectiveUrl, WAF_COOKIE_NAME);
    if (!hit) return response;
    lastResponse = response;
    if (!snapshot.replayable) return response;
    const solver = registry.get(hit.challenge);
    if (!solver) return response;

    const running = inflight.get(url.origin);
    if (running) {
      try {
        await raceAbort(running, signal);
      } catch {
        if (signal?.aborted) {
          throw signal.reason instanceof Error
            ? signal.reason
            : new Error("Request aborted");
        }
      }
      currentUrl = url;
      currentInit = applyOriginCookies(origin, baseInit, url.href);
      continue;
    }

    const task = (async () => {
      const result = await solver.solve({
        challenge: hit.challenge,
        url: effectiveUrl,
        response: hit.input,
        cookies: origin.cookies,
        ...(signal ? { signal } : {}),
        request: rawSolverRequest,
      });
      if (result.status !== "solved") return null;
      for (const cookie of result.cookies ?? []) {
        origin.cookies.setCookie(cookie.setCookie, cookie.url || effectiveUrl);
      }
      let replayUrl = url;
      if (result.replay?.url !== undefined) {
        replayUrl = new URL(result.replay.url, effectiveUrl);
      }
      const replayBody =
        result.replay && "body" in result.replay
          ? result.replay.body ?? undefined
          : snapshot.value;
      const withCookies = applyOriginCookies(origin, baseInit, replayUrl.href);
      const { body: _originalBody, ...withoutBody } = withCookies;
      const replayInit: WafFetchInit =
        replayBody === undefined
          ? { ...withoutBody, method }
          : { ...withoutBody, method, body: replayBody as BodyInit };
      const replayResponse = await fetchImpl(replayUrl, replayInit);
      return { response: replayResponse, replayUrl };
    })();
    inflight.set(url.origin, task);
    let solved: { response: Response; replayUrl: URL } | null;
    try {
      solved = await task;
    } catch (error) {
      if (signal?.aborted) {
        throw error instanceof Error
          ? error
          : signal.reason instanceof Error
            ? signal.reason
            : new Error("Request aborted");
      }
      solved = null;
    } finally {
      if (inflight.get(url.origin) === task) inflight.delete(url.origin);
    }
    if (!solved) break;

    const replayEffectiveUrl = solved.response.url || solved.replayUrl.href;
    const replayHit = await inspectForChallenge(
      solved.response,
      solved.replayUrl.href,
      method,
      detectors,
      detectBytes,
    );
    storeResponseCookies(
      origin.cookies,
      solved.response,
      replayEffectiveUrl,
      WAF_COOKIE_NAME,
    );
    if (!replayHit) return solved.response;
    lastResponse = solved.response;
    currentUrl = url;
    currentInit = applyOriginCookies(origin, baseInit, url.href);
  }
  return lastResponse ?? fetchImpl(currentUrl, currentInit);
}

/** Read the cached WAF cookie header for a URL from shared or provided state. */
export function wafCookieHeader(
  url: string | URL,
  state: WafState = sharedWafState,
): string {
  let parsed: URL;
  try {
    parsed = url instanceof URL ? url : new URL(url);
  } catch {
    return "";
  }
  return state.origins.get(parsed.origin)?.cookies.getCookieHeader(parsed) ?? "";
}
