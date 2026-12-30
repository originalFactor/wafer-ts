import type { CookieJar } from "./cookies";

/** Built-in challenge types recognized by wafer-ts. */
export type BuiltinChallengeType =
  | "acw"
  | "aliyun-waf"
  | "baxia"
  | "cloudflare";

/** Challenge identifier: a built-in type or a custom string. */
export type ChallengeType = BuiltinChallengeType | (string & {});

/** Case-insensitive response header collection returned by transports. */
export interface ResponseHeaders {
  /** Return the combined value for a header name, or null when absent. */
  get(name: string): string | null;
  /** Whether a header with this name is present. */
  has(name: string): boolean;
  /** Invoke a callback for every header entry. */
  forEach(cb: (value: string, key: string) => void): void;
  /** Return every Set-Cookie value separately when the implementation supports it. */
  getSetCookie?(): string[];
  /** Iterate over header name/value pairs. */
  entries(): IterableIterator<[string, string]>;
}

/** Minimal response shape implemented by transport backends. */
export interface FetchResponse {
  /** HTTP status code. */
  readonly status: number;
  /** HTTP reason phrase. */
  readonly statusText: string;
  /** Whether the status code is in the 2xx range. */
  readonly ok: boolean;
  /** Final response URL when the backend reports it, otherwise empty. */
  readonly url: string;
  /** Response headers. */
  readonly headers: ResponseHeaders;
  /** Body stream when the backend exposes one. */
  readonly body: ReadableStream<Uint8Array> | null;
  /** Read the full body as text. */
  text(): Promise<string>;
  /** Parse the full body as JSON. */
  json(): Promise<unknown>;
  /** Read the full body as an ArrayBuffer. */
  arrayBuffer(): Promise<ArrayBuffer>;
  /** Read the full body as bytes when supported by the backend. */
  bytes?(): Promise<Uint8Array>;
  /** Clone the response so its body can be inspected without consuming it. */
  clone(): FetchResponse;
}

/** Response data passed to challenge detectors. */
export interface DetectionInput {
  /** Effective request or response URL. */
  readonly url: string;
  /** HTTP status code. */
  readonly status: number;
  /** Response headers. */
  readonly headers: ResponseHeaders;
  /** Decoded body prefix, capped by the client's detectBytes option. */
  readonly body: string;
  /** Whether the body prefix stopped at the cap with more bytes remaining. */
  readonly truncated: boolean;
}

/** Detects a challenge type from response metadata and body prefix. */
export interface ChallengeDetector {
  /** Detector name for diagnostics. */
  readonly name: string;
  /** Return a challenge type when detected, or null otherwise. */
  detect(input: DetectionInput): ChallengeType | null;
}

/** Request body types wafer-ts can replay after a challenge is solved. */
export type ReplayableBody =
  | string
  | URLSearchParams
  | Blob
  | FormData
  | ArrayBuffer
  | ArrayBufferView;

/** Request options accepted by the wafer client, with replayable bodies only. */
export interface WaferRequestInit extends Omit<RequestInit, "body"> {
  /** Request body that can be sent again on replay. */
  body?: ReplayableBody | null;
}

/** Fetch-compatible function accepted as a custom transport. */
export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<FetchResponse>;

/** Single transport-level request with ordered headers. */
export interface TransportRequest {
  /** Absolute request URL. */
  readonly url: string;
  /** HTTP method, uppercase by convention. */
  readonly method: string;
  /** Ordered header tuples preserving caller casing. */
  readonly headers: readonly [string, string][];
  /** Replayable request body when present. */
  readonly body?: ReplayableBody;
  /** Abort signal for this operation. */
  readonly signal?: AbortSignal;
  /** Transport-managed redirect mode. */
  readonly redirect?: RequestRedirect;
}

/** Low-level HTTP transport used by the client pipeline. */
export interface Transport {
  /** Transport name for diagnostics. */
  readonly name: string;
  /** Perform one HTTP request without challenge handling. */
  fetch(request: TransportRequest): Promise<FetchResponse>;
  /** Release backend resources when the client closes. */
  close?(): void | Promise<void>;
}

/** Processing metadata attached to every WaferResponse. */
export interface WaferResponseMeta {
  /** Challenge detected on the first response, when present. */
  readonly initialChallenge: ChallengeType | null;
  /** Challenge remaining on the final response, when present. */
  readonly challenge: ChallengeType | null;
  /** Solver id that handled the initial challenge, when present. */
  readonly solver: string | null;
  /** Whether the request was replayed after a solve. */
  readonly replayed: boolean;
  /** Number of normal retries performed. */
  readonly retries: number;
}

/** Final response returned by the wafer client. */
export interface WaferResponse {
  /** HTTP status code. */
  readonly status: number;
  /** HTTP reason phrase. */
  readonly statusText: string;
  /** Whether the status code is in the 2xx range. */
  readonly ok: boolean;
  /** Effective final URL, falling back to the request URL. */
  readonly url: string;
  /** Final response headers. */
  readonly headers: ResponseHeaders;
  /** Final response body stream. */
  readonly body: ReadableStream<Uint8Array> | null;
  /** Read the full body as text. */
  text(): Promise<string>;
  /** Parse the full body as JSON and cast it to T. */
  json<T = unknown>(): Promise<T>;
  /** Read the full body as an ArrayBuffer. */
  arrayBuffer(): Promise<ArrayBuffer>;
  /** Read the full body as bytes. */
  bytes(): Promise<Uint8Array>;
  /** Clone the final response. */
  clone(): WaferResponse;
  /** Wafer pipeline metadata for this response. */
  readonly wafer: WaferResponseMeta;
}

/** Stored cookie entry exposed by CookieJar reads. */
export interface StoredCookie {
  /** Cookie name. */
  readonly name: string;
  /** Cookie value. */
  readonly value: string;
  /** Domain matched by the cookie: exact host for host-only cookies. */
  readonly domain: string;
  /** RFC 6265 cookie path. */
  readonly path: string;
  /** Expiry as Unix epoch milliseconds; null means a session cookie. */
  readonly expiresAt: number | null;
  /** Whether the cookie applies only to https URLs. */
  readonly secure: boolean;
  /** Whether the cookie is invisible to document.cookie. */
  readonly httpOnly: boolean;
  /** Whether the cookie is scoped to the exact host. */
  readonly hostOnly: boolean;
}

/** Read-only cookie view passed to solvers and exposed by CookieJar. */
export interface CookieReader {
  /** Find a matching cookie by name for a URL. */
  getCookie(name: string, url: string | URL): StoredCookie | undefined;
  /** Return all matching cookies for a URL, longest path first. */
  getCookies(url: string | URL): readonly StoredCookie[];
}

/** Cookie to add to the jar after a solver succeeds. */
export interface CookieToSet {
  /** Set-Cookie header value for the cookie. */
  readonly setCookie: string;
  /** URL whose origin/path scopes the cookie. */
  readonly url: string;
}

/** Context passed to a solver for one detected challenge response. */
export interface SolverContext {
  /** Detected challenge type. */
  readonly challenge: ChallengeType;
  /** Effective request URL of the challenged response. */
  readonly url: string;
  /** Response metadata and body prefix used for detection. */
  readonly response: DetectionInput;
  /** Cookie jar view for the active jar. */
  readonly cookies: CookieReader;
  /** Caller abort signal, when provided. */
  readonly signal?: AbortSignal;
  /** Perform one raw transport request without detection or retries. */
  request(url: string | URL, init?: WaferRequestInit): Promise<WaferResponse>;
}

/** Replay overrides returned by a solver after clearing a challenge. */
export interface SolverReplay {
  /** Replacement URL for the replay request; relative URLs resolve against the challenge URL. */
  readonly url?: string;
  /** Replacement body for the replay request; null clears the body. */
  readonly body?: ReplayableBody | null;
}

/** Outcome returned by a solver. */
export type SolverResult =
  | {
      /** Solver cleared the challenge. */
      status: "solved";
      /** Cookies to install before replaying the original request. */
      cookies?: readonly CookieToSet[];
      /** Optional URL or body overrides for the replay request. */
      replay?: SolverReplay;
    }
  | {
      /** Solver could not clear the challenge. */
      status: "unsolved";
      /** Human-readable failure reason included in ChallengeSolveError messages. */
      reason: string;
      /** Whether clearing the challenge requires a browser solver. */
      requiresBrowser?: boolean;
    };

/** Challenge solver registered for one or more challenge types. */
export interface Solver {
  /** Stable solver identifier recorded in response metadata. */
  readonly id: string;
  /** Challenge types this solver handles. */
  readonly challenges: readonly ChallengeType[];
  /** Attempt to clear a detected challenge. */
  solve(context: SolverContext): Promise<SolverResult>;
}

/** Input passed to an optional browser solver. */
export interface BrowserSolveInput {
  /** URL of the challenged request. */
  readonly url: string;
  /** Challenge type that requires a browser. */
  readonly challenge: ChallengeType;
  /** Cookies currently matching the challenged URL. */
  readonly cookies: readonly StoredCookie[];
  /** Caller abort signal, when provided. */
  readonly signal?: AbortSignal;
}

/** Cookies obtained by a browser solver. */
export interface BrowserSolveResult {
  /** Cookies to install before replaying the original request. */
  readonly cookies: readonly CookieToSet[];
}

/** Optional browser-based challenge solver. */
export interface BrowserSolver {
  /** Clear a challenge in a browser and return cookies for replay. */
  solve(input: BrowserSolveInput): Promise<BrowserSolveResult>;
}

/** Options for configuring a wafer-ts client. */
export interface ClientOptions {
  /** Custom transport or fetch-compatible function; omitted uses lazy impit. */
  transport?: Transport | FetchLike;
  /** Impit browser profile, default "chrome"; only used by the default transport. */
  browser?: string;
  /** Proxy URL forwarded to the default impit transport. */
  proxy?: string;
  /** Timeout in milliseconds for each transport operation, default 30_000. */
  timeout?: number;
  /** Default request headers merged into every request. */
  headers?: HeadersInit;
  /** Cookie jar mode: true/omitted persistent, false per-call ephemeral, or shared jar. */
  cookieJar?: boolean | CookieJar;
  /** Number of normal retries for retryable statuses and transport errors, default 0. */
  retries?: number;
  /** Base retry delay in milliseconds, default 200. */
  retryDelayMs?: number;
  /** Whether to inspect responses and solve challenges, default true. */
  solveChallenges?: boolean;
  /** Maximum body bytes read from a clone for detection, default 131_072. */
  detectBytes?: number;
  /** Custom detectors run before the built-in detectors. */
  detectors?: readonly ChallengeDetector[];
  /** Custom solvers registered after built-ins, overriding matching challenges. */
  solvers?: readonly Solver[];
  /** Browser solver instance, default lazy patchright; false disables browser solving. */
  browserSolver?: BrowserSolver | false;
}

/** HTTP client returned by createClient. */
export interface WaferClient {
  /** Send a request through the full retry, detection and solve pipeline. */
  fetch(input: string | URL, init?: WaferRequestInit): Promise<WaferResponse>;
  /** Send a GET request. */
  get(
    input: string | URL,
    init?: Omit<WaferRequestInit, "method" | "body">,
  ): Promise<WaferResponse>;
  /** Send a DELETE request. */
  delete(
    input: string | URL,
    init?: Omit<WaferRequestInit, "method" | "body">,
  ): Promise<WaferResponse>;
  /** Send a HEAD request. */
  head(
    input: string | URL,
    init?: Omit<WaferRequestInit, "method" | "body">,
  ): Promise<WaferResponse>;
  /** Send an OPTIONS request. */
  options(
    input: string | URL,
    init?: Omit<WaferRequestInit, "method" | "body">,
  ): Promise<WaferResponse>;
  /** Send a POST request with a replayable body. */
  post(
    input: string | URL,
    body?: ReplayableBody | null,
    init?: Omit<WaferRequestInit, "method" | "body">,
  ): Promise<WaferResponse>;
  /** Send a PUT request with a replayable body. */
  put(
    input: string | URL,
    body?: ReplayableBody | null,
    init?: Omit<WaferRequestInit, "method" | "body">,
  ): Promise<WaferResponse>;
  /** Send a PATCH request with a replayable body. */
  patch(
    input: string | URL,
    body?: ReplayableBody | null,
    init?: Omit<WaferRequestInit, "method" | "body">,
  ): Promise<WaferResponse>;
  /** Persistent client jar, or null when cookieJar is false. */
  readonly cookies: CookieJar | null;
  /** Close the client and release transport resources. */
  close(): Promise<void>;
}

/** Options for the lazy patchright browser solver. */
export interface PatchrightBrowserSolverOptions {
  /** Run the browser headless, default true. */
  headless?: boolean;
  /** Browser channel such as "chrome"; omitted uses bundled chromium. */
  channel?: string;
  /** Optional http(s) or socks5 proxy URL. */
  proxy?: string;
  /** Total solve timeout in milliseconds, default 60_000. */
  timeoutMs?: number;
  /** Try clicking visible Turnstile checkboxes, default false. */
  autoSolve?: boolean;
}

/** Options for the lazy patchright Turnstile token solver. */
export interface PatchrightTurnstileSolverOptions
  extends PatchrightBrowserSolverOptions {
  /** Try clicking visible Turnstile checkboxes, default true. */
  autoSolve?: boolean;
}

/** Input for obtaining a Turnstile token in an isolated browser context. */
export interface TurnstileSolveInput {
  /** Absolute HTTP(S) URL whose origin hosts the Turnstile widget. */
  readonly url: string;
  /** Render this site key on a minimal page; omitted loads the original page. */
  readonly siteKey?: string;
  /** Widget action passed to turnstile.render(); requires siteKey. */
  readonly action?: string;
  /** Widget custom data passed to turnstile.render(); requires siteKey. */
  readonly cData?: string;
  /** Challenge page data passed to turnstile.render(); requires siteKey. */
  readonly chlPageData?: string;
  /** Cookies to seed into the browser context, default empty. */
  readonly cookies?: readonly StoredCookie[];
  /** Caller abort signal, when provided. */
  readonly signal?: AbortSignal;
}

/** Token and browser session data returned after Turnstile completes. */
export interface TurnstileSolveResult {
  /** Non-empty Turnstile response token for the caller to submit. */
  readonly token: string;
  /** Browser cookies matching the input URL; may be empty. */
  readonly cookies: readonly CookieToSet[];
  /** User agent of the browser that obtained the token. */
  readonly userAgent: string;
}

/** Browser-based Turnstile token solver, independent of cookie clearance. */
export interface TurnstileSolver {
  /** Obtain a token from the original page or a widget rendered with siteKey. */
  solve(input: TurnstileSolveInput): Promise<TurnstileSolveResult>;
}
