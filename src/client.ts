import { DEFAULT_DETECT_BYTES, builtinDetectors, inspectResponse } from "./detect";
import {
  ChallengeSolveError,
  WaferError,
  WaferTimeoutError,
} from "./errors";
import { isRecord } from "./guards";
import {
  buildRequestHeaders,
  collectSetCookies,
  mergeHeaders,
  normalizeHeadersInit,
  type HeaderList,
} from "./headers";
import { CookieJar } from "./cookies";
import { wrapResponse } from "./response";
import { createAcwSolver } from "./solvers/acw";
import { createAliyunWafSolver } from "./solvers/aliyun-waf";
import { createBaxiaWarmSolver } from "./solvers/baxia-warm";
import { createCloudflareSolver } from "./solvers/cloudflare";
import { SolverRegistry } from "./solvers/registry";
import { createFetchTransport } from "./transport/fetch";
import {
  createImpitTransport,
  type ImpitTransportOptions,
} from "./transport/impit";
import type {
  ChallengeDetector,
  ChallengeType,
  ClientOptions,
  DetectionInput,
  FetchResponse,
  ReplayableBody,
  SolverContext,
  SolverResult,
  Transport,
  TransportRequest,
  WaferClient,
  WaferRequestInit,
  WaferResponse,
  WaferResponseMeta,
} from "./types";
import { createPatchrightBrowserSolver } from "./browser/patchright";

const RETRYABLE_STATUSES: Record<number, true> = {
  408: true,
  429: true,
  500: true,
  502: true,
  503: true,
  504: true,
};

const MAX_RETRY_DELAY_MS = 2000;

interface ChallengeHit {
  readonly challenge: ChallengeType;
  readonly input: DetectionInput;
  readonly response: FetchResponse;
  readonly effectiveUrl: string;
}

/** Convert an abort signal reason into an Error instance. */
function abortErrorFromSignal(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return new WaferError(
    "Request aborted",
    {
      code: "ERR_ABORTED",
      ...(reason !== undefined ? { cause: reason } : {}),
    },
  );
}

/** Run one transport operation under a per-operation timeout and caller signal. */
function runWithTimeout<T>(
  timeoutMs: number,
  callerSignal: AbortSignal | undefined,
  task: (operationSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerFired = false;
  let settled = false;
  let onCallerAbort = (): void => {};
  let onOperationAbort = (): void => {};

  const cleanup = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    callerSignal?.removeEventListener("abort", onCallerAbort);
    controller.signal.removeEventListener("abort", onOperationAbort);
  };

  return new Promise<T>((resolve, reject) => {
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };

    onOperationAbort = (): void => {
      if (timerFired && !callerSignal?.aborted) {
        const reason: unknown = controller.signal.reason;
        finish(() => {
          reject(
            reason instanceof WaferTimeoutError
              ? reason
              : new WaferTimeoutError("Transport request timed out"),
          );
        });
      } else {
        finish(() => reject(abortErrorFromSignal(callerSignal ?? controller.signal)));
      }
    };

    controller.signal.addEventListener("abort", onOperationAbort, { once: true });
    if (callerSignal) {
      if (callerSignal.aborted) {
        controller.abort(callerSignal.reason);
      } else {
        onCallerAbort = (): void => {
          controller.abort(callerSignal.reason);
        };
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }
    if (controller.signal.aborted) return;

    timer = setTimeout(() => {
      timerFired = true;
      controller.abort(new WaferTimeoutError("Transport request timed out"));
    }, timeoutMs);

    Promise.resolve()
      .then(() => task(controller.signal))
      .then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => {
          if (timerFired && !callerSignal?.aborted) {
            finish(() =>
              reject(
                new WaferTimeoutError(
                  "Transport request timed out",
                  error !== undefined ? { cause: error } : undefined,
                ),
              ),
            );
          } else {
            finish(() => reject(error));
          }
        },
      );
  });
}

/** Wait for a retry delay while rejecting promptly when the caller aborts. */
function waitForRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    if (delayMs <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      setTimeout(resolve, delayMs);
    });
  }
  if (signal.aborted) return Promise.reject(abortErrorFromSignal(signal));
  if (delayMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      cleanup();
      reject(abortErrorFromSignal(signal));
    };
    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Exponential retry backoff capped at 2000ms. */
function backoffDelay(baseMs: number, retryIndex: number): number {
  return Math.min(baseMs * 2 ** retryIndex, MAX_RETRY_DELAY_MS);
}

/** Cancel a discarded response body when it exposes a stream. */
async function discardResponseBody(response: FetchResponse): Promise<void> {
  const body = response.body;
  if (!body || typeof body.cancel !== "function") return;
  try {
    await body.cancel();
  } catch {
    // The stream may already be disturbed or closed.
  }
}

/** Build a TransportRequest omitting optional fields that are absent. */
function createTransportRequest(params: {
  url: string;
  method: string;
  headers: readonly [string, string][];
  signal: AbortSignal;
  body?: ReplayableBody;
  redirect?: RequestRedirect;
}): TransportRequest {
  return {
    url: params.url,
    method: params.method,
    headers: params.headers,
    signal: params.signal,
    ...(params.body !== undefined ? { body: params.body } : {}),
    ...(params.redirect !== undefined ? { redirect: params.redirect } : {}),
  };
}

/** Store every Set-Cookie header from a response in the active jar. */
function recordResponseCookies(
  response: FetchResponse,
  fallbackUrl: string,
  jar: CookieJar,
): void {
  const cookieUrl = response.url || fallbackUrl;
  for (const setCookie of collectSetCookies(response.headers)) {
    jar.setCookie(setCookie, cookieUrl);
  }
}

/** Wrap a challenged response for attachment to ChallengeSolveError. */
function wrapChallengedResponse(
  response: FetchResponse,
  effectiveUrl: string,
  challenge: ChallengeType,
  solverId: string | null,
  retries: number,
): WaferResponse {
  return wrapResponse(
    response,
    {
      initialChallenge: challenge,
      challenge,
      solver: solverId,
      replayed: false,
      retries,
    },
    effectiveUrl,
  );
}

/** Resolve the client transport from options, defaulting to lazy impit. */
function resolveTransport(options: ClientOptions): Transport {
  const provided = options.transport;
  if (provided === undefined) {
    const impitOptions: ImpitTransportOptions = {
      browser: options.browser ?? "chrome",
    };
    if (options.proxy !== undefined) impitOptions.proxy = options.proxy;
    return createImpitTransport(impitOptions);
  }
  if (typeof provided === "function") {
    return createFetchTransport(provided);
  }
  if (isRecord(provided) && typeof provided["fetch"] === "function") {
    const transport = provided as unknown as Transport;
    return transport;
  }
  throw new TypeError("transport must be a Transport object or fetch function");
}

/** Create an anti-detection HTTP client with detection, solving and retry. */
export function createClient(options: ClientOptions = {}): WaferClient {
  const timeout = options.timeout ?? 30_000;
  if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0) {
    throw new RangeError("timeout must be a positive finite number");
  }
  const retries = options.retries ?? 0;
  if (typeof retries !== "number" || !Number.isInteger(retries) || retries < 0) {
    throw new RangeError("retries must be an integer >= 0");
  }
  const retryDelayMs = options.retryDelayMs ?? 200;
  if (
    typeof retryDelayMs !== "number" ||
    !Number.isFinite(retryDelayMs) ||
    retryDelayMs < 0
  ) {
    throw new RangeError("retryDelayMs must be a finite number >= 0");
  }
  const detectBytes = options.detectBytes ?? DEFAULT_DETECT_BYTES;
  if (
    typeof detectBytes !== "number" ||
    !Number.isInteger(detectBytes) ||
    detectBytes <= 0
  ) {
    throw new RangeError("detectBytes must be a positive integer");
  }

  const solveChallenges = options.solveChallenges ?? true;
  const defaultHeaders: HeaderList = normalizeHeadersInit(options.headers);
  const transport = resolveTransport(options);
  const detectors: readonly ChallengeDetector[] = [
    ...(options.detectors ?? []),
    ...builtinDetectors,
  ];

  let persistentJar: CookieJar | null;
  if (options.cookieJar === false) {
    persistentJar = null;
  } else if (options.cookieJar instanceof CookieJar) {
    persistentJar = options.cookieJar;
  } else {
    persistentJar = new CookieJar();
  }

  const registry = new SolverRegistry();
  registry.register(createAcwSolver());
  registry.register(createAliyunWafSolver());
  registry.register(createBaxiaWarmSolver());
  const browserSolver =
    options.browserSolver === false
      ? null
      : (options.browserSolver ?? createPatchrightBrowserSolver());
  registry.register(createCloudflareSolver(browserSolver));
  if (options.solvers) {
    for (const solver of options.solvers) {
      registry.register(solver);
    }
  }

  let closed = false;
  let closing: Promise<void> | null = null;

  async function performFetch(
    input: string | URL,
    init: WaferRequestInit = {},
  ): Promise<WaferResponse> {
    if (closed) {
      throw new WaferError("Client is closed", { code: "ERR_CLIENT_CLOSED" });
    }

    let normalized: URL;
    try {
      normalized = input instanceof URL ? new URL(input.href) : new URL(input);
    } catch {
      throw new TypeError(`Invalid URL: ${String(input)}`);
    }
    const requestUrl = normalized.toString();
    const method = (init.method ?? "GET").toUpperCase();
    const requestHeaders = normalizeHeadersInit(init.headers);
    const callerSignal = init.signal ?? undefined;
    const redirect = init.redirect ?? undefined;
    const requestBody =
      init.body !== undefined && init.body !== null ? init.body : undefined;
    const jar = persistentJar ?? new CookieJar();
    const baseHeaders = mergeHeaders(defaultHeaders, requestHeaders);

    async function rawSolverRequest(
      target: string | URL,
      rawInit: WaferRequestInit = {},
    ): Promise<WaferResponse> {
      let targetNormalized: URL;
      try {
        targetNormalized =
          target instanceof URL ? new URL(target.href) : new URL(target);
      } catch {
        throw new TypeError(`Invalid URL: ${String(target)}`);
      }
      const targetUrl = targetNormalized.toString();
      const rawMethod = (rawInit.method ?? "GET").toUpperCase();
      const extraHeaders = normalizeHeadersInit(rawInit.headers);
      const headers = buildRequestHeaders(
        baseHeaders,
        extraHeaders,
        jar,
        targetUrl,
      );
      const rawBody =
        rawInit.body !== undefined && rawInit.body !== null
          ? rawInit.body
          : undefined;
      const rawRedirect = rawInit.redirect ?? undefined;
      const rawSignal = rawInit.signal ?? callerSignal;
      const response = await runWithTimeout(
        timeout,
        rawSignal,
        (operationSignal) =>
          transport.fetch(
            createTransportRequest({
              url: targetUrl,
              method: rawMethod,
              headers,
              signal: operationSignal,
              ...(rawBody !== undefined ? { body: rawBody } : {}),
              ...(rawRedirect !== undefined ? { redirect: rawRedirect } : {}),
            }),
          ),
      );
      recordResponseCookies(response, targetUrl, jar);
      const effectiveUrl = response.url || targetUrl;
      return wrapResponse(
        response,
        {
          initialChallenge: null,
          challenge: null,
          solver: null,
          replayed: false,
          retries: 0,
        },
        effectiveUrl,
      );
    }

    let retriesUsed = 0;

    async function handleChallenge(hit: ChallengeHit): Promise<WaferResponse> {
      const { challenge, input: detectionInput, response: challengedResponse, effectiveUrl } =
        hit;
      const solver = registry.get(challenge);
      if (!solver) {
        const wrapped = wrapChallengedResponse(
          challengedResponse,
          effectiveUrl,
          challenge,
          null,
          retriesUsed,
        );
        throw new ChallengeSolveError(
          `No solver registered for challenge "${challenge}"`,
          {
            code: "ERR_NO_SOLVER",
            challenge,
            url: effectiveUrl,
            solverId: null,
            requiresBrowser: false,
            response: wrapped,
          },
        );
      }

      const solverContext: SolverContext = {
        challenge,
        url: effectiveUrl,
        response: detectionInput,
        cookies: jar,
        ...(callerSignal ? { signal: callerSignal } : {}),
        request: rawSolverRequest,
      };

      let result: SolverResult;
      try {
        result = await solver.solve(solverContext);
      } catch (error) {
        if (error instanceof WaferError) throw error;
        const wrapped = wrapChallengedResponse(
          challengedResponse,
          effectiveUrl,
          challenge,
          solver.id,
          retriesUsed,
        );
        const reason = error instanceof Error ? error.message : String(error);
        throw new ChallengeSolveError(
          `Solver "${solver.id}" failed: ${reason}`,
          {
            code: "ERR_SOLVER_FAILED",
            challenge,
            url: effectiveUrl,
            solverId: solver.id,
            requiresBrowser: false,
            response: wrapped,
            ...(error !== undefined ? { cause: error } : {}),
          },
        );
      }

      if (result.status === "unsolved") {
        const requiresBrowser = result.requiresBrowser === true;
        const wrapped = wrapChallengedResponse(
          challengedResponse,
          effectiveUrl,
          challenge,
          solver.id,
          retriesUsed,
        );
        throw new ChallengeSolveError(
          `Solver "${solver.id}" could not solve ${challenge} challenge: ${result.reason}`,
          {
            code: requiresBrowser ? "ERR_BROWSER_REQUIRED" : "ERR_SOLVER_FAILED",
            challenge,
            url: effectiveUrl,
            solverId: solver.id,
            requiresBrowser,
            response: wrapped,
          },
        );
      }

      for (const cookie of result.cookies ?? []) {
        jar.setCookie(cookie.setCookie, cookie.url || effectiveUrl);
      }

      let replayUrl = requestUrl;
      if (result.replay?.url !== undefined) {
        try {
          replayUrl = new URL(result.replay.url, effectiveUrl).toString();
        } catch (error) {
          const wrapped = wrapChallengedResponse(
            challengedResponse,
            effectiveUrl,
            challenge,
            solver.id,
            retriesUsed,
          );
          throw new ChallengeSolveError(
            `Solver "${solver.id}" returned an invalid replay URL`,
            {
              code: "ERR_SOLVER_FAILED",
              challenge,
              url: effectiveUrl,
              solverId: solver.id,
              requiresBrowser: false,
              response: wrapped,
              cause: error,
            },
          );
        }
      }
      const replayBody =
        result.replay !== undefined && "body" in result.replay
          ? (result.replay.body ?? undefined)
          : requestBody;
      const replayHeaders = buildRequestHeaders(
        defaultHeaders,
        requestHeaders,
        jar,
        replayUrl,
      );
      const replayResponse = await runWithTimeout(
        timeout,
        callerSignal,
        (operationSignal) =>
          transport.fetch(
            createTransportRequest({
              url: replayUrl,
              method,
              headers: replayHeaders,
              signal: operationSignal,
              ...(replayBody !== undefined ? { body: replayBody } : {}),
              ...(redirect !== undefined ? { redirect } : {}),
            }),
          ),
      );
      recordResponseCookies(replayResponse, replayUrl, jar);
      const replayEffectiveUrl = replayResponse.url || replayUrl;
      let replayChallenge: ChallengeType | null = null;
      if (solveChallenges) {
        const inspection = await inspectResponse(replayResponse, replayUrl, {
          detectBytes,
          detectors,
          method,
        });
        replayChallenge = inspection.challenge;
      }
      return wrapResponse(
        replayResponse,
        {
          initialChallenge: challenge,
          challenge: replayChallenge,
          solver: solver.id,
          replayed: true,
          retries: retriesUsed,
        },
        replayEffectiveUrl,
      );
    }

    for (;;) {
      const headers = buildRequestHeaders(
        defaultHeaders,
        requestHeaders,
        jar,
        requestUrl,
      );
      let response: FetchResponse;
      try {
        response = await runWithTimeout(
          timeout,
          callerSignal,
          (operationSignal) =>
            transport.fetch(
              createTransportRequest({
                url: requestUrl,
                method,
                headers,
                signal: operationSignal,
                ...(requestBody !== undefined ? { body: requestBody } : {}),
                ...(redirect !== undefined ? { redirect } : {}),
              }),
            ),
        );
      } catch (error) {
        if (callerSignal?.aborted) throw error;
        if (retriesUsed < retries) {
          await waitForRetry(
            backoffDelay(retryDelayMs, retriesUsed),
            callerSignal,
          );
          retriesUsed += 1;
          continue;
        }
        throw error;
      }

      recordResponseCookies(response, requestUrl, jar);
      const effectiveUrl = response.url || requestUrl;

      let challenge: ChallengeType | null = null;
      let detectionInput: DetectionInput | null = null;
      if (solveChallenges) {
        const inspection = await inspectResponse(response, requestUrl, {
          detectBytes,
          detectors,
          method,
        });
        challenge = inspection.challenge;
        detectionInput = inspection.input;
      }

      if (challenge !== null && detectionInput !== null) {
        return handleChallenge({
          challenge,
          input: detectionInput,
          response,
          effectiveUrl,
        });
      }

      if (RETRYABLE_STATUSES[response.status] === true && retriesUsed < retries) {
        await discardResponseBody(response);
        await waitForRetry(
          backoffDelay(retryDelayMs, retriesUsed),
          callerSignal,
        );
        retriesUsed += 1;
        continue;
      }

      const meta: WaferResponseMeta = {
        initialChallenge: null,
        challenge: null,
        solver: null,
        replayed: false,
        retries: retriesUsed,
      };
      return wrapResponse(response, meta, effectiveUrl);
    }
  }

  function buildMethodInit(
    init: Omit<WaferRequestInit, "method" | "body"> | undefined,
    method: string,
  ): WaferRequestInit {
    return { ...(init ?? {}), method };
  }

  function buildBodyInit(
    init: Omit<WaferRequestInit, "method" | "body"> | undefined,
    method: string,
    body: ReplayableBody | null | undefined,
  ): WaferRequestInit {
    const request: WaferRequestInit = { ...(init ?? {}), method };
    if (body !== undefined) request.body = body;
    return request;
  }

  function close(): Promise<void> {
    if (!closing) {
      closed = true;
      const closeMethod = transport.close;
      if (typeof closeMethod === "function") {
        closing = Promise.resolve().then(() => closeMethod.call(transport));
      } else {
        closing = Promise.resolve();
      }
    }
    return closing;
  }

  return {
    fetch(input, init) {
      return performFetch(input, init);
    },
    get(input, init) {
      return performFetch(input, buildMethodInit(init, "GET"));
    },
    delete(input, init) {
      return performFetch(input, buildMethodInit(init, "DELETE"));
    },
    head(input, init) {
      return performFetch(input, buildMethodInit(init, "HEAD"));
    },
    options(input, init) {
      return performFetch(input, buildMethodInit(init, "OPTIONS"));
    },
    post(input, body, init) {
      return performFetch(input, buildBodyInit(init, "POST", body));
    },
    put(input, body, init) {
      return performFetch(input, buildBodyInit(init, "PUT", body));
    },
    patch(input, body, init) {
      return performFetch(input, buildBodyInit(init, "PATCH", body));
    },
    cookies: persistentJar,
    close,
  };
}
