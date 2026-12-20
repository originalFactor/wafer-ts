# wafer-ts

Anti-detection HTTP client for Node.js (`>=18`) and Bun. `wafer-ts` is
explicitly inspired by [Python wafer](https://github.com/Averyy/wafer) and
licensed under Apache-2.0, but it is an independent TypeScript package, not
the Python package. Fingerprinting stays in pluggable transports (lazy
optional `impit` by default, optional `node-wreq`, or any injected fetch);
`wafer-ts` adds typed challenge detection, a solver registry, an RFC 6265
cookie jar, retries, and a one-replay request pipeline.

## Install

```bash
npm install wafer-ts impit
```

`impit` is the default transport and is an optional peer dependency. Other
optional peers:

```bash
npm install wafer-ts node-wreq    # alternative native fingerprint transport
npm install wafer-ts patchright   # optional browser solver
npx patchright install chromium
```

Core `wafer-ts` has no required native dependencies and targets Node `>=18`
and Bun. `impit` 0.14.x, `node-wreq` 4.x and `patchright` currently require
Node `>=20`; on Node 18, inject a fetch implementation with
`createFetchTransport(fetch)` or a custom `Transport`. Optional peers are
loaded lazily with dynamic `import()` and missing packages throw typed
`BackendUnavailableError` / `BrowserSolverUnavailableError` errors rather
than failing at install or import time.

## Quickstart

```js
import { createClient, createFetchTransport } from "wafer-ts";

let calls = 0;

const mockFetch = async (url, init) => {
  calls += 1;
  if (calls === 1) {
    return new Response(
      "<html><script>var arg1 = '0123456789abcdef0123456789abcdef01234567'; acw_sc__v2();</script></html>",
      {
        status: 403,
        headers: {
          "content-type": "text/html",
          "set-cookie": "acw_tc=demo; Path=/",
        },
      },
    );
  }
  const cookie = new Headers(init?.headers).get("cookie") ?? "";
  if (
    !cookie.includes("acw_tc=demo") ||
    !cookie.includes("acw_sc__v2=d2c7186598ab1a508a4f6064e4fa746323ab17c6")
  ) {
    throw new Error(`missing replay cookies for ${url}: ${cookie}`);
  }
  return new Response("solved", {
    status: 200,
    headers: { "content-type": "text/plain" },
  });
};

const client = createClient({
  transport: createFetchTransport(mockFetch),
});

const response = await client.fetch("https://example.com/");
const text = await response.text();
console.log(text, response.status, response.ok, calls);
```

Expected output:

```text
solved 200 true 2
```

The same example lives in `examples/quickstart.mjs` and is run by CI after
`npm run build` (`npm run example:quickstart`) and under Bun
(`bun examples/quickstart.mjs`).

## Client options

```ts
const client = createClient({
  transport: undefined,
  browser: "chrome",
  proxy: undefined,
  timeout: 30_000,
  headers: { "user-agent": "my-app" },
  cookieJar: true,
  retries: 0,
  retryDelayMs: 200,
  solveChallenges: true,
  detectBytes: 131_072,
  detectors: [],
  solvers: [],
  browserSolver: undefined,
});
```

| Option | Default | Behavior |
| --- | --- | --- |
| `transport` | lazy `impit` | A `Transport` object with `fetch`, a fetch function wrapped with `createFetchTransport`, or omitted for `createImpitTransport({ browser, proxy })`. |
| `browser` | `"chrome"` | Impit profile; only used by the default transport. Impit names include `"chrome"`, `"chrome155"`, `"firefox"`. |
| `proxy` | omitted | Proxy URL; only used by the default transport. |
| `timeout` | `30000` ms | Per transport operation timeout; must be positive and finite. Linked to the caller's `signal`; throws `WaferTimeoutError` when the per-operation timer fires. |
| `headers` | none | Default headers merged case-insensitively into every request. Request headers replace defaults; default headers stay first; Record/tuple casing is preserved where available. |
| `cookieJar` | `true` | `true`/omitted creates one persistent jar exposed as `client.cookies`; a `CookieJar` instance is used and exposed; `false` leaves `client.cookies` null and creates a temporary jar for each top-level `fetch` call, shared by that call's retries, solver and replay. |
| `retries` | `0` | Normal retries after transport errors or retryable statuses `408`, `429`, `500`, `502`, `503`, `504`. Challenge detection runs before deciding to retry. |
| `retryDelayMs` | `200` ms | Base delay; each normal retry waits `min(retryDelayMs * 2^retryIndex, 2000)` ms abortably. |
| `solveChallenges` | `true` | When `false`, no response body is read for detection and no solver or replay runs; normal retries still work. |
| `detectBytes` | `131072` | Maximum body bytes read from a response clone for detection. |
| `detectors` | `[]` | Custom detectors run before built-ins (`acw`, `baxia`, `cloudflare`). The first non-null, non-empty challenge type wins. |
| `solvers` | `[]` | Custom solvers registered after built-ins ACW, Baxia and Cloudflare, overriding matching challenge mappings. |
| `browserSolver` | lazy `patchright` | Custom `BrowserSolver`; `false` disables browser solving and makes Cloudflare fail with `ERR_BROWSER_REQUIRED`. |

Invalid numeric options throw `RangeError`; invalid transports throw
`TypeError`; solver registration rejects empty `id` or empty `challenges`
with `TypeError`.

Client methods: `fetch`, `get`, `delete`, `head`, `options`, `post`, `put`,
`patch`, `close`. `post`/`put`/`patch` accept a replayable body (`string`,
`URLSearchParams`, `Blob`, `FormData`, `ArrayBuffer`, `ArrayBufferView` or
`null`). Bodies are reused unchanged for retries and the single replay; stream
bodies are intentionally not accepted. After `close()`, later requests throw
`WaferError` with code `ERR_CLIENT_CLOSED`; `close()` invokes
`transport.close()` once.

## Responses and metadata

Every request resolves to a `WaferResponse`:

- `status`, `statusText`, `ok`, `headers`, `body` (stream or null), `url`
  (falls back to the effective request URL when the backend reports an empty
  URL).
- `text()`, `json<T>()`, `arrayBuffer()`, `bytes()` (delegates to the backend
  when present, otherwise wraps `arrayBuffer()`), and `clone()`.
- `wafer: WaferResponseMeta`:
  - `initialChallenge`: challenge detected on the first response, or `null`.
  - `challenge`: challenge still detected on a replayed final response, or
    `null`. A still-challenged replay is returned as a normal response, not
    thrown, with `replayed: true`.
  - `solver`: solver id that handled the initial challenge, or `null`.
  - `replayed`: whether the request was replayed once after solving.
  - `retries`: number of normal retries used.

The pipeline reads a capped body prefix from `response.clone()`, so the
returned response body remains readable. Bodyless responses (`HEAD`, `204`,
`304`, or absent streams) use an empty prefix. Normal retry status handling
never overwrites a detected challenge: a retryable status that is also a
challenge goes to the solver path.

## Cookies

`CookieJar` is an in-memory, dependency-free RFC 6265 subset:

- Multiple `Set-Cookie` values are read individually from
  `headers.getSetCookie()` when available, otherwise a combined header is
  split only at commas that begin a new `name=` pair. Malformed entries are
  ignored.
- Cookies are recorded from every returned response before detection or
  solving, scoped to `response.url || requestUrl`.
- Host-only cookies come from omitted `Domain`; `Domain` accepts exact hosts
  or subdomains and rejects unrelated domains. `Path` defaults to the RFC
  6265 default-path. `Secure` cookies require `https:`.
- `Max-Age` (integer seconds) takes precedence over `Expires`; `Max-Age <= 0`
  deletes a matching stored cookie; invalid `Expires` is a session cookie;
  past expiry stores nothing or removes and lazily deletes expired entries.
- `getCookies(url)` returns matching copies sorted longest path first, then
  creation order; `getCookie(name, url)` returns a copy; `getCookieHeader(url)`
  joins `name=value` pairs with `"; "`; `clear()` empties the jar.

When a jar is active, outgoing headers contain jar cookies for the request URL
first, then explicit caller `Cookie` pairs whose names are not in the jar
(jar wins). Transports manage redirects themselves, so the jar observes
`Set-Cookie` from returned/final responses only; cookies set on intermediate
redirect hops are not captured. The jar is in-memory only; it is never shared
between processes or persisted.

## Detection, solving and retry

Built-in detector order is `acwDetector`, `baxiaDetector`,
`cloudflareDetector`, after custom `detectors`. Detection uses the status,
headers, URL, body prefix and `truncated` flag.

| Challenge | Detection | Built-in solver | Limits |
| --- | --- | --- | --- |
| `acw` | Executable inline JavaScript contains `acw_sc__v2` and a valid 40+ hex `var arg1` assignment; status-agnostic. | `acw-sc-v2`: pure-JS shuffle and XOR, returns `acw_sc__v2` cookie; one replay. | Prose/preformatted/data-block markers do not count. |
| `baxia` | `RGV587` at status 200/403/429/503. At 200, TMD markers (`/_____tmd_____/punish`, `_____tmd_____`, `x5sec`) on Alibaba-family hosts, with `bxpunish: 1`, or with a structural punish load/navigation target. | `baxia-warm`: one raw GET to the origin homepage `/` so homepage cookies such as `acw_tc`/`cna` enter the jar, then the pipeline replays the original request. | Sliders, signatures and captcha are not implemented. When already on `/` or the homepage still fails/challenges, returns `requiresBrowser: true` (`ERR_BROWSER_REQUIRED`). Use a custom/browser solver for the remaining steps. |
| `cloudflare` | `cf-mitigated` containing `challenge` at any status; or at 403/429/503 body markers (`just a moment`, `cf-chl`, `window._cf_chl_opt`, `_cf_chl_ctx`, exact element id `challenge-form`, Turnstile markers, `challenge-platform` not followed by `/scripts/jsd/`). | `cloudflare-browser`: optional browser solver (default lazy `patchright`) returns cookies, mainly `cf_clearance`; one replay. | Best-effort browser clearance; no interactive CAPTCHA clicking or persistent profile. The JS-detections `jsd` beacon alone, normal 200 pages with Turnstile widgets, and Error 1020/origin block pages do not match. |

Other WAFs — Akamai, DataDome, Kasada, PerimeterX and others — are not built
in. Add a `ChallengeDetector` and `Solver` (see below) when you need them.

When a challenge is detected and solving is enabled:

1. The challenge response's `Set-Cookie` values are already in the jar.
2. A registered solver runs once with `SolverContext` (`challenge`, `url`,
   `response: DetectionInput`, `cookies`, `signal`, and a `request()` helper
   that performs one raw transport call using the current client headers, jar
   and timeout, recording cookies without detection or retries).
3. Solved cookies are applied in order (defaulting an empty cookie URL to
   `ctx.url`), then the original method, URL and body are replayed **exactly
   once** with headers rebuilt from defaults, original request headers and the
   updated jar. The replay has a fresh timeout, no normal retries, and no
   further solving or replay.
4. An `unsolved` result throws `ChallengeSolveError` with
   `ERR_BROWSER_REQUIRED` when `requiresBrowser` is true, otherwise
   `ERR_SOLVER_FAILED`. A missing solver throws `ERR_NO_SOLVER`. Solver-thrown
   `WaferError` subclasses (such as `BrowserSolverUnavailableError`) propagate
   unchanged; other solver throws are wrapped as `ERR_SOLVER_FAILED` with
   `cause`. The challenged response is attached to `ChallengeSolveError.response`.

Normal retries use `min(retryDelayMs * 2^retryIndex, 2000)` and only cover
initial transport attempts. Transport errors are retried unless the caller's
signal aborted; per-operation timeouts count as retryable. After retries are
exhausted, errors propagate (`WaferTimeoutError` for the client's own timer).

## Write a detector and solver

```ts
import {
  createClient,
  type ChallengeDetector,
  type DetectionInput,
  type Solver,
  type SolverContext,
  type SolverResult,
} from "wafer-ts";

const detector: ChallengeDetector = {
  name: "my-gate",
  detect(input: DetectionInput) {
    return input.status === 403 && input.body.includes("my-gate")
      ? "my-gate"
      : null;
  },
};

const solver: Solver = {
  id: "my-gate-cookie",
  challenges: ["my-gate"],
  async solve(context: SolverContext): Promise<SolverResult> {
    const value = /my_gate=([a-z0-9]+)/.exec(context.response.body)?.[1];
    if (!value) {
      return { status: "unsolved", reason: "marker not found" };
    }
    return {
      status: "solved",
      cookies: [
        { setCookie: `my_gate=${value}; Path=/`, url: context.url },
      ],
    };
  },
};

const client = createClient({
  detectors: [detector],
  solvers: [solver],
});
```

Registration rules:

- `detectors` run in array order before built-ins; returning `null`, `""`, or
  another falsy check value does not stop detection. The first non-empty
  string result wins.
- Solvers map every challenge listed in `challenges` to that solver; later
  registrations replace earlier mappings per challenge. Built-in solvers are
  registered in order ACW, Baxia, Cloudflare, then `options.solvers`, so your
  solver overrides only the challenges it lists.
- `SolverRegistry` can also be used directly: `register(solver)` returns the
  registry, `get(challenge)` returns the current solver, and `list()` returns
  unique registered solvers in registration order. Empty `id` or empty
  `challenges` throws `TypeError`.
- To clear a challenge without setting cookies (for example after
  `context.request()` warmed cookies into the jar), return
  `{ status: "solved" }`.
- To tell the caller that a browser is needed, return
  `{ status: "unsolved", requiresBrowser: true, reason: "..." }`; this becomes
  `ChallengeSolveError` with code `ERR_BROWSER_REQUIRED`.

## Browser solver

`createPatchrightBrowserSolver(options?)` returns a lazy `BrowserSolver` for
Cloudflare. Construction performs no imports or browser launches; the first
`solve()` dynamically imports `patchright`.

```ts
import { createClient, createPatchrightBrowserSolver } from "wafer-ts";

const client = createClient({
  browserSolver: createPatchrightBrowserSolver({
    headless: false,
    channel: "chrome",
    timeoutMs: 60_000,
  }),
});
```

| Option | Default | Behavior |
| --- | --- | --- |
| `headless` | `true` | Run the browser headless. |
| `channel` | omitted | Playwright channel such as `"chrome"`; omitted uses bundled Chromium. `{ headless: false, channel: "chrome" }` is recommended for real sites. |
| `proxy` | omitted | `http(s)` or `socks5` proxy URL, parsed into Playwright `{ server, username?, password? }`. |
| `timeoutMs` | `60000` | Total solve deadline; polls every 250 ms and aborts via the caller signal by closing the browser. |

On `solve()`, the browser solver:

- Seeds the context with `input.cookies`: host-only cookies use a URL built
  from scheme/host/path; domain cookies use `.domain`; `expiresAt` becomes
  epoch seconds or `-1` for session cookies.
- Navigates to `input.url` with `waitUntil: "domcontentloaded"` and the
  remaining timeout.
- Polls until the deadline: success requires a non-empty `cf_clearance`
  cookie for the URL and page HTML that no longer matches Cloudflare challenge
  body markers.
- Returns all context cookies for the URL as `CookieToSet[]` (`name=value;
  Path=...`, `Domain` only when Playwright returns a leading dot, `Expires`
  when positive, `HttpOnly`, `Secure`, `SameSite` when present).
- Always closes the context and browser in `finally`.

Install notes: `npm install patchright` and
`npx patchright install chromium`. If the package cannot be imported, solving
throws `BrowserSolverUnavailableError` (`ERR_BROWSER_SOLVER_UNAVAILABLE`) whose
message names `patchright`, the install commands, and the custom
`browserSolver` alternative. Timeouts throw `WaferError` with code
`ERR_BROWSER_SOLVE_TIMEOUT`; caller aborts throw a `WaferError` carrying the
abort reason (`ERR_BROWSER_SOLVE_ABORTED` or a rethrown `WaferError` reason).
This is best-effort Turnstile/Cloudflare clearance only: there is no
interactive CAPTCHA clicking and no persistent profile. Passing
`browserSolver: false` gives `ERR_BROWSER_REQUIRED` when Cloudflare needs a
browser.

## Transports

```ts
import {
  createClient,
  createFetchTransport,
  createImpitTransport,
  createNodeWreqTransport,
} from "wafer-ts";

const impit = createImpitTransport({
  browser: "chrome",
  proxy: "http://user:pass@localhost:8080",
  followRedirects: true,
  maxRedirects: 5,
  ignoreTlsErrors: false,
});

const wreq = createNodeWreqTransport({ browser: "chrome_149" });
const fetchTransport = createFetchTransport(globalThis.fetch);
const client = createClient({ transport: impit });
```

- `createFetchTransport(fetchImpl?)`: uses the runtime `fetch` or an injected
  fetch function; throws `BackendUnavailableError` when neither exists.
- `createImpitTransport(options?)`: lazily imports `impit`, memoizes
  `new Impit({ browser, proxyUrl, followRedirects, maxRedirects,
  ignoreTlsErrors })` with undefined fields omitted, and forwards `method`,
  ordered header tuples, `body`, `signal` and `redirect`. Missing package or
  load failure throws `BackendUnavailableError` with an `npm install impit`
  message and suggests `createFetchTransport(fetch)`.
- `createNodeWreqTransport(options?)`: lazily imports `node-wreq` and
  memoizes `createClient({ browser, proxy })` (fields omitted when
  undefined). Profile names look like `"chrome_149"`; query node-wreq's
  `getProfiles()`. `close()` calls `client.close()`. Missing module throws
  `BackendUnavailableError` mentioning `npm install node-wreq`.
- No transport receives a cookie jar; `wafer-ts` owns cookies through request
  headers and response `Set-Cookie` parsing.
- `TransportRequest.headers` is an ordered `[name, value][]` list preserving
  caller casing. Each transport maps it directly (`fetch` wraps in `Headers`;
  `impit`/`node-wreq` receive tuples).
- Redirects are transport-managed; only returned/final response cookies are
  captured. `redirect` is forwarded when defined. Custom transports implement
  `{ name, fetch(request), close?() }`.

## Errors

| Class | Code | When |
| --- | --- | --- |
| `WaferError` | `ERR_WAFER` or supplied code | Base class; also `ERR_CLIENT_CLOSED`, `ERR_ABORTED`, `ERR_BACKEND_RESPONSE`, `ERR_BROWSER_SOLVE_FAILED`, `ERR_BROWSER_SOLVE_TIMEOUT`, `ERR_BROWSER_SOLVE_ABORTED`. |
| `BackendUnavailableError` | `ERR_BACKEND_UNAVAILABLE` | Optional transport backend or global fetch is unavailable. |
| `BrowserSolverUnavailableError` | `ERR_BROWSER_SOLVER_UNAVAILABLE` | Optional `patchright` browser solver is unavailable. |
| `WaferTimeoutError` | `ERR_TIMEOUT` | A transport operation exceeded `timeout` or the browser solve deadline expired. |
| `ChallengeSolveError` | `ERR_NO_SOLVER` | No solver registered for a detected challenge. |
| `ChallengeSolveError` | `ERR_SOLVER_FAILED` | Solver returned `unsolved` without `requiresBrowser`, or threw a non-`WaferError`. |
| `ChallengeSolveError` | `ERR_BROWSER_REQUIRED` | Solver returned `unsolved` with `requiresBrowser: true` (for example Baxia warm-up failure or disabled Cloudflare browser solving). |

All `WaferError` instances expose `code: string` and optional `cause`.
`ChallengeSolveError` additionally exposes `challenge`, `url`, `solverId`,
`requiresBrowser`, and `response` (`WaferResponse | null`).

## Attribution and disclaimer

`wafer-ts` is Apache-2.0 licensed and derived from
[Python wafer](https://github.com/Averyy/wafer), also Apache-2.0. The ACW SC
v2 algorithm, Baxia/Cloudflare detection notes and referenced fixtures are
attributed in `NOTICE`, source comments and `test/fixtures/README.md`.

Use `wafer-ts` only against systems you own or are authorized to test. It is
best-effort anti-detection tooling, not a guarantee of bypassing any given
WAF. Contributions and solver improvements are welcome via pull requests.
