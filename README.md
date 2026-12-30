<a id="readme-top"></a>

<!-- PROJECT SHIELDS -->
[![Contributors][contributors-shield]][contributors-url]
[![Forks][forks-shield]][forks-url]
[![Stargazers][stars-shield]][stars-url]
[![Issues][issues-shield]][issues-url]
[![License][license-shield]][license-url]
[![Node.js][node-shield]][node-url]
[![Bun][bun-shield]][bun-url]
[![TypeScript][typescript-shield]][typescript-url]

<!-- PROJECT LOGO -->
<br />
<div align="center">
  <a href="https://github.com/originalFactor/wafer-ts">
    <img src="icon-band.svg" alt="wafer-ts logo" width="360" height="96">
  </a>

  <p align="center">
    Anti-detection HTTP client for Node.js (18+) and Bun with typed challenge
    detection, a solver registry, an RFC 6265 cookie jar, retries and a
    one-replay request pipeline.
    <br />
    <a href="#usage"><strong>Explore the docs »</strong></a>
    <br />
    <br />
    <a href="https://github.com/originalFactor/wafer-ts">Repository</a>
    &middot;
    <a href="https://github.com/originalFactor/wafer-ts/issues/new?labels=bug">Report Bug</a>
    &middot;
    <a href="https://github.com/originalFactor/wafer-ts/issues/new?labels=enhancement">Request Feature</a>
    &middot;
    <a href="README.zh-CN.md">简体中文</a>
  </p>
</div>

<!-- TABLE OF CONTENTS -->
<details>
  <summary>Table of Contents</summary>
  <ol>
    <li>
      <a href="#about-the-project">About The Project</a>
      <ul>
        <li><a href="#built-with">Built With</a></li>
      </ul>
    </li>
    <li>
      <a href="#getting-started">Getting Started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#installation">Installation</a></li>
      </ul>
    </li>
    <li>
      <a href="#usage">Usage</a>
      <ul>
        <li><a href="#quickstart">Quickstart</a></li>
        <li><a href="#client-options">Client options</a></li>
        <li><a href="#responses-and-metadata">Responses and metadata</a></li>
        <li><a href="#cookies">Cookies</a></li>
        <li><a href="#detection-solving-and-retry">Detection, solving and retry</a></li>
        <li><a href="#write-a-detector-and-solver">Write a detector and solver</a></li>
        <li><a href="#browser-solver">Browser solver</a></li>
        <li><a href="#transports">Transports</a></li>
        <li><a href="#errors">Errors</a></li>
      </ul>
    </li>
    <li><a href="#roadmap">Roadmap</a></li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
    <li><a href="#disclaimer">Disclaimer</a></li>
    <li><a href="#acknowledgments">Acknowledgments</a></li>
  </ol>
</details>

<!-- ABOUT THE PROJECT -->
## About The Project

`wafer-ts` is an anti-detection HTTP client for Node.js (`>=18`) and Bun. It
is explicitly inspired by [Python wafer](https://github.com/Averyy/wafer) and
licensed under Apache-2.0, but it is an independent TypeScript package, not
the Python package. Fingerprinting stays in pluggable transports (lazy
optional `impit` by default, optional `node-wreq`, or any injected fetch);
`wafer-ts` adds typed challenge detection, a solver registry, an RFC 6265
cookie jar, retries, and a one-replay request pipeline.

Here's why:
* **Transport-agnostic fingerprinting.** Native TLS/HTTP fingerprints live
  behind a small `Transport` contract, so backends can be swapped without
  rewriting request logic.
* **Challenge-aware pipeline.** Built-in ACW, Aliyun WAF, Baxia and Cloudflare
  detectors pair with a solver registry; cookies and solver replay overrides
  are applied before the request is replayed exactly once.
* **Boring where it matters.** Ordered, case-preserving headers, pragmatic
  RFC 6265 cookie semantics, capped body-prefix inspection and typed errors
  with stable codes.
* **No required native dependencies.** Optional peers (`impit`, `node-wreq`,
  `happy-dom`, `patchright`) are lazy-loaded and fail with typed, actionable
  errors, so the package installs and imports anywhere Node `>=18` or Bun
  runs.
* **Typed extensibility.** Custom detectors, solvers, transports and an
  optional browser solver plug in through public interfaces.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Built With

* [![TypeScript][typescript-shield]][typescript-url]
* [![Node.js][node-shield]][node-url]
* [![Bun][bun-shield]][bun-url]
* [![impit][impit-shield]][impit-url]
* [![node-wreq][node-wreq-shield]][node-wreq-url]
* [![patchright][patchright-shield]][patchright-url]

Core runtime has no required dependencies. `tsdown` builds ESM, CJS and
declarations; Vitest runs the deterministic offline suite; GitHub Actions
checks run on Node 22, with tag releases built and published on Node 24.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- GETTING STARTED -->
## Getting Started

### Prerequisites

* Node.js `>=18` or Bun.
* For repository development, use Node 22 and the pnpm version pinned in
  `package.json`. The repository commits `pnpm-lock.yaml`, and CI uses
  `pnpm install --frozen-lockfile`.
* Optional peers — `impit` 0.14.x, `node-wreq` 4.x and `patchright` — currently
  require Node `>=20`. `happy-dom` enables the built-in Aliyun WAF captcha
  solver. On Node 18, inject a fetch implementation with
  `createFetchTransport(fetch)` or provide a custom `Transport`.

### Installation

```bash
npm install wafer-ts impit
```

`impit` is the default transport and is an optional peer dependency. Other
optional peers:

```bash
npm install wafer-ts node-wreq    # alternative native fingerprint transport
npm install wafer-ts happy-dom    # Aliyun WAF captcha DOM solver
npm install wafer-ts patchright   # optional browser solver
npx patchright install chromium
```

Core `wafer-ts` has no required native dependencies and targets Node `>=18`
and Bun. Optional peers are loaded lazily with dynamic `import()`; missing
packages throw typed `BackendUnavailableError` /
`BrowserSolverUnavailableError` errors rather than failing at install or
import time.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- USAGE EXAMPLES -->
## Usage

### Quickstart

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

The same example lives in
[`examples/quickstart.mjs`](https://github.com/originalFactor/wafer-ts/blob/main/examples/quickstart.mjs)
and is run by CI after `pnpm run build` (`pnpm run example:quickstart`).
You can also run it under Bun (`bun examples/quickstart.mjs`).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Client options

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
| `detectors` | `[]` | Custom detectors run before built-ins (`acw`, `aliyun-waf`, `baxia`, `cloudflare`). The first non-null, non-empty challenge type wins. |
| `solvers` | `[]` | Custom solvers registered after built-ins ACW, Aliyun WAF, Baxia and Cloudflare, overriding matching challenge mappings. |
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

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Responses and metadata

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

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Cookies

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

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Detection, solving and retry

Built-in detector order is `acwDetector`, `aliyunWafDetector`,
`baxiaDetector`, `cloudflareDetector`, after custom `detectors`. Detection
uses the status, headers, URL, body prefix and `truncated` flag.

| Challenge | Detection | Built-in solver | Limits |
| --- | --- | --- | --- |
| `acw` | Executable inline JavaScript contains `acw_sc__v2` and a valid 40+ hex `var arg1` assignment; status-agnostic. | `acw-sc-v2`: pure-JS shuffle and XOR, returns `acw_sc__v2` cookie; one replay. | Prose/preformatted/data-block markers do not count. |
| `aliyun-waf` | Captcha pages containing `aliyun_waf_` markup and a `requestInfo` object with string `sceneId`, `token` and `traceid` fields; status-agnostic. Legacy ACW pages remain under `acw`. | `aliyun-waf`: pure-JS ACW cookie calculation, or a bounded `happy-dom` captcha environment that completes slider verification and returns WAF cookies plus replay query parameters (`u_atoken`, `u_asig`, `u_aref`, `alichlgref`) and decoded POST form data when present. | Captcha solving requires the optional `happy-dom` peer. Challenge HTML is capped at 2 MiB, WAF state keeps at most 128 origins with 64 cookies per origin and a 30-minute idle expiry, and at most two captcha solves run concurrently. |
| `baxia` | `RGV587` at status 200/403/429/503. At 200, TMD markers (`/_____tmd_____/punish`, `_____tmd_____`, `x5sec`) on any host with `bxpunish: 1` or a structural punish load, navigation, component or config target. | `baxia-warm`: one raw GET to the origin homepage `/` so homepage cookies such as `acw_tc`/`cna` enter the jar, then the pipeline replays the original request. | Sliders, signatures and captcha are not implemented. When already on `/` or the homepage still fails/challenges, returns `requiresBrowser: true` (`ERR_BROWSER_REQUIRED`). Use a custom/browser solver for the remaining steps. |
| `cloudflare` | `cf-mitigated` containing `challenge` at any status; or at 403/429/503 body markers (`just a moment`, `cf-chl`, `window._cf_chl_opt`, `_cf_chl_ctx`, exact element id `challenge-form`, Turnstile markers, `challenge-platform` not followed by `/scripts/jsd/`). | `cloudflare-browser`: optional browser solver (default lazy `patchright`) returns cookies, mainly `cf_clearance`; one replay. | Best-effort browser clearance with optional Turnstile checkbox clicking; no image/audio CAPTCHA solving or persistent profile. The JS-detections `jsd` beacon alone, normal 200 pages with Turnstile widgets, and Error 1020/origin block pages do not match. |

Other WAFs — Akamai, DataDome, Kasada, PerimeterX and others — are not built
in. Add a `ChallengeDetector` and `Solver` (see below) when you need them.

For direct fetch integration, `withWaf(input, init?, options?)` wraps a
fetch-compatible function with the same detector and solver set (ACW, Aliyun
WAF, Baxia, Cloudflare), a bounded per-origin WAF cookie state, challenge
solving and replay. `createWafState()` creates an isolated state container;
the default is a module-level state capped at 128 origins with 64 cookies per
origin, dropping origins idle for over 30 minutes when full. Only WAF-related
cookies (`acw_`, `ssxmod_`, `aliyungf_`, `_aliyunwaf_`, `cf_clearance`,
`__cf_bm`, `__cfruid`, `_cfuvid`, `cf_chl_`, `x5sec`, `x5secdata`, `baxia`,
`tmd`, `cna`) are stored there, so business cookies never enter the shared
state. `wafCookieHeader(url, state?)` returns the cached WAF `Cookie` header
for a URL so requests sent outside `withWaf` can attach the same cookies.

`withWaf` options: `fetchImpl` (default `globalThis.fetch`), `state`, custom
`detectors` (run before the built-ins), custom `solvers` (registered after the
built-ins), `browserSolver` (default lazy `patchright`; `false` disables
browser solving), `maxAttempts` (challenge rounds per request, default 3) and
`detectBytes` (HTML bytes read for detection, default 2 MiB). Requests with a
non-replayable body such as a stream pass through without solving.

Lower-level helpers remain exported: `withAliyunWaf`, `createAliyunWafFetch`,
`parseAliyunWafChallenge`, `solveAliyunWaf`, `createAliyunWafState`,
`computeAcwCookie`, `createWafBrowserUserAgent`, `requestWafHttp` and
`createWafFetch`.

When a challenge is detected and solving is enabled:

1. The challenge response's `Set-Cookie` values are already in the jar.
2. A registered solver runs once with `SolverContext` (`challenge`, `url`,
   `response: DetectionInput`, `cookies`, `signal`, and a `request()` helper
   that performs one raw transport call using the current client headers, jar
   and timeout, recording cookies without detection or retries).
3. Solved cookies are applied in order (defaulting an empty cookie URL to
   `ctx.url`). A solved result may also provide `replay.url` and `replay.body`
   overrides; relative URLs resolve against the challenged URL and
   `replay.body: null` clears the body. The original method and any omitted
   replay fields are reused, then the request is replayed **exactly once** with
   headers rebuilt for the replay URL from defaults, original request headers
   and the updated jar. The replay has a fresh timeout, no normal retries, and
   no further solving or replay.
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

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Write a detector and solver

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
  registered in order ACW, Aliyun WAF, Baxia, Cloudflare, then
  `options.solvers`, so your solver overrides only the challenges it lists.
- `SolverRegistry` can also be used directly: `register(solver)` returns the
  registry, `get(challenge)` returns the current solver, and `list()` returns
  unique registered solvers in registration order. Empty `id` or empty
  `challenges` throws `TypeError`.
- To clear a challenge without setting cookies (for example after
  `context.request()` warmed cookies into the jar), return
  `{ status: "solved" }`.
- To change the replay request, include
  `replay: { url?: string, body?: ReplayableBody | null }` in a solved result.
- To tell the caller that a browser is needed, return
  `{ status: "unsolved", requiresBrowser: true, reason: "..." }`; this becomes
  `ChallengeSolveError` with code `ERR_BROWSER_REQUIRED`.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Browser solver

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
    autoSolve: true,
  }),
});
```

| Option | Default | Behavior |
| --- | --- | --- |
| `headless` | `true` | Run the browser headless. |
| `channel` | omitted | Playwright channel such as `"chrome"`; omitted uses bundled Chromium. `{ headless: false, channel: "chrome" }` is recommended for real sites. |
| `proxy` | omitted | `http(s)` or `socks5` proxy URL, parsed into Playwright `{ server, username?, password? }`. |
| `timeoutMs` | `60000` | Total solve deadline; polls every 250 ms and aborts via the caller signal by closing the browser. |
| `autoSolve` | `false` | Try clicking visible Turnstile checkboxes inside Cloudflare challenge frames, at most once every 1500 ms. |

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
This is best-effort Cloudflare clearance. Set `autoSolve: true` to attempt
Turnstile checkbox interaction; image/audio puzzles and persistent profiles
are unsupported. Passing
`browserSolver: false` gives `ERR_BROWSER_REQUIRED` when Cloudflare needs a
browser.

#### Turnstile response tokens

`createPatchrightTurnstileSolver(options?)` returns a lazy `TurnstileSolver`
with two workflows inspired by
[cf-clearance-scraper](https://github.com/zfcsoftware/cf-clearance-scraper).
It uses the same optional `patchright` installation and browser options as
the clearance solver, with `autoSolve` defaulting to `true`.

```ts
import { createPatchrightTurnstileSolver } from "wafer-ts";

const solver = createPatchrightTurnstileSolver({
  headless: false,
  channel: "chrome",
  timeoutMs: 60_000,
  autoSolve: true,
});

// Load the original page and read its completed widget.
const result = await solver.solve({ url: "https://example.com/form" });
console.log(result.token);

// Supply a site key to render a minimal widget at the target URL instead.
const minimal = await solver.solve({
  url: "https://example.com/form",
  siteKey: "your-site-key",
  action: "login",
  cData: "application-data",
});
console.log(minimal.token);
```

| Solve input | Behavior |
| --- | --- |
| `url` | Required absolute HTTP(S) URL for the widget's origin. |
| `siteKey` | Omit to load the original page. Supply a non-empty key to replace only the target main document with a minimal page that loads the official Turnstile script. |
| `action`, `cData`, `chlPageData` | Optional parameters passed to `turnstile.render()`; require `siteKey`. Original-page mode preserves the site's own widget configuration. |
| `cookies` | Optional `StoredCookie[]` to seed the isolated browser context, for example `client.cookies?.getCookies(url)`. |
| `signal` | Optional caller `AbortSignal`. |

The solver polls `turnstile.getResponse()` and non-empty
`cf-turnstile-response` / `cf-response` input or textarea fields. It returns
the first available token with `{ token, cookies, userAgent }`; cookies are
scoped to the input URL and may be empty. Token acquisition does not require
a `cf_clearance` cookie. Each call uses a fresh browser and context and
closes them when finished. The deadline covers loading, browser startup,
navigation and polling. Error codes match the browser solver; other browser
failures use `ERR_BROWSER_SOLVE_FAILED` and preserve their `cause`. Invalid
`timeoutMs` throws `RangeError`; invalid solve inputs throw `TypeError`.

Submit the token using the application's expected form field or API payload.
Tokens expire after five minutes and are single use; the site's server must
validate them with Turnstile Siteverify. Keep the browser's proxy/IP and
User-Agent consistent with the submission when required by the site. The
HTTP client does not automatically insert tokens into request bodies or
solve widgets on ordinary 200 responses. The minimal-page workflow may fail
for widgets tied to the original page's state; use original-page mode in
that case. Automatic interaction handles visible checkboxes when available
and cannot guarantee that a site will accept a token.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Transports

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

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Errors

| Class | Code | When |
| --- | --- | --- |
| `WaferError` | `ERR_WAFER` or supplied code | Base class; also `ERR_CLIENT_CLOSED`, `ERR_ABORTED`, `ERR_BACKEND_RESPONSE`, `ERR_BROWSER_SOLVE_FAILED`, `ERR_BROWSER_SOLVE_TIMEOUT`, `ERR_BROWSER_SOLVE_ABORTED`. |
| `BackendUnavailableError` | `ERR_BACKEND_UNAVAILABLE` | Optional transport backend, `happy-dom` captcha backend or global fetch is unavailable. |
| `BrowserSolverUnavailableError` | `ERR_BROWSER_SOLVER_UNAVAILABLE` | Optional `patchright` browser solver is unavailable. |
| `WaferTimeoutError` | `ERR_TIMEOUT` | A transport operation exceeded `timeout` or the browser solve deadline expired. |
| `ChallengeSolveError` | `ERR_NO_SOLVER` | No solver registered for a detected challenge. |
| `ChallengeSolveError` | `ERR_SOLVER_FAILED` | Solver returned `unsolved` without `requiresBrowser`, or threw a non-`WaferError`. |
| `ChallengeSolveError` | `ERR_BROWSER_REQUIRED` | Solver returned `unsolved` with `requiresBrowser: true` (for example Baxia warm-up failure or disabled Cloudflare browser solving). |

All `WaferError` instances expose `code: string` and optional `cause`.
`ChallengeSolveError` additionally exposes `challenge`, `url`, `solverId`,
`requiresBrowser`, and `response` (`WaferResponse | null`).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ROADMAP -->
## Roadmap

- [x] Full request pipeline: retries, challenge detection, solver registry,
  cookie jar and one-replay handling
- [x] Built-in ACW, Aliyun WAF captcha and Baxia warm-up solvers
- [x] Optional `patchright` Cloudflare browser solver
- [x] Turnstile tokens from original or minimal pages, with optional checkbox interaction
- [x] Custom detectors, solvers and transports through public contracts
- [ ] Additional built-in WAF detectors/solvers (Akamai, DataDome, Kasada,
  PerimeterX)
- [ ] Image/audio CAPTCHA solving
- [ ] Persistent browser profiles

The unchecked items are documented current limits, not built-in behavior
today; see [Detection, solving and retry](#detection-solving-and-retry) and
[Browser solver](#browser-solver). See the
[open issues](https://github.com/originalFactor/wafer-ts/issues) for a full
list of proposed features and known issues.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTRIBUTING -->
## Contributing

Contributions are what make the open source community such an amazing place
to learn, inspire, and create. Any contributions you make are **greatly
appreciated**.

If you have a suggestion that would make this better, please fork the repo
and create a pull request. You can also simply open an issue with the tag
"enhancement". Don't forget to give the project a star! Thanks again!

1. Fork the project
2. Clone your fork
   (`git clone https://github.com/<your-username>/wafer-ts.git`) and install
   dependencies (`pnpm install --frozen-lockfile`)
3. Create your feature branch (`git checkout -b feature/my-feature`)
4. Make your change; keep tests deterministic and offline
5. Run the repository checks:
   ```bash
   pnpm run typecheck
   pnpm test
   pnpm run build
   pnpm run example:quickstart
   pnpm pack --dry-run
   ```
6. Commit your changes (`git commit -m 'Add some feature'`)
7. Push to the branch (`git push origin feature/my-feature`)
8. Open a pull request

When public API or behavior changes, update
[`README.md`](https://github.com/originalFactor/wafer-ts/blob/main/README.md)
and
[`README.zh-CN.md`](https://github.com/originalFactor/wafer-ts/blob/main/README.zh-CN.md)
in parallel. Keep the quickstart code block identical to
[`examples/quickstart.mjs`](https://github.com/originalFactor/wafer-ts/blob/main/examples/quickstart.mjs)
and preserve its expected output `solved 200 true 2`.

### Top contributors

<a href="https://github.com/originalFactor/wafer-ts/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=originalFactor/wafer-ts" alt="Top contributors" />
</a>

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- LICENSE -->
## License

Distributed under the Apache License 2.0. See
[`LICENSE`](https://github.com/originalFactor/wafer-ts/blob/main/LICENSE) for
more information. `wafer-ts` is derived from
[Python wafer](https://github.com/Averyy/wafer), also Apache-2.0; attribution
details live in
[`NOTICE`](https://github.com/originalFactor/wafer-ts/blob/main/NOTICE),
source comments and
[`test/fixtures/README.md`](https://github.com/originalFactor/wafer-ts/blob/main/test/fixtures/README.md).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTACT -->
## Contact

originalFactor - [github.com/originalFactor](https://github.com/originalFactor)

Project Link: [https://github.com/originalFactor/wafer-ts](https://github.com/originalFactor/wafer-ts)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- DISCLAIMER -->
## Disclaimer

Use `wafer-ts` only against systems you own or are authorized to test. It is
best-effort anti-detection tooling, not a guarantee of bypassing any given
WAF.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ACKNOWLEDGMENTS -->
## Acknowledgments

* [Python wafer](https://github.com/Averyy/wafer) — inspiration, Apache-2.0
  derivative attribution, ACW SC v2 algorithm notes and copied test fixtures.
* [cf-clearance-scraper](https://github.com/zfcsoftware/cf-clearance-scraper)
  — MIT-licensed inspiration for original-page and minimal-page Turnstile workflows.
* [impit](https://www.npmjs.com/package/impit),
  [node-wreq](https://www.npmjs.com/package/node-wreq),
  [happy-dom](https://www.npmjs.com/package/happy-dom) and
  [patchright](https://www.npmjs.com/package/patchright) — optional transport,
  DOM and browser backends.
* [othneildrew/Best-README-Template](https://github.com/othneildrew/Best-README-Template)
  — README structure.
* [Img Shields](https://shields.io) — README badges.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- MARKDOWN LINKS & IMAGES -->
[contributors-shield]: https://img.shields.io/github/contributors/originalFactor/wafer-ts.svg?style=for-the-badge
[contributors-url]: https://github.com/originalFactor/wafer-ts/graphs/contributors
[forks-shield]: https://img.shields.io/github/forks/originalFactor/wafer-ts.svg?style=for-the-badge
[forks-url]: https://github.com/originalFactor/wafer-ts/network/members
[stars-shield]: https://img.shields.io/github/stars/originalFactor/wafer-ts.svg?style=for-the-badge
[stars-url]: https://github.com/originalFactor/wafer-ts/stargazers
[issues-shield]: https://img.shields.io/github/issues/originalFactor/wafer-ts.svg?style=for-the-badge
[issues-url]: https://github.com/originalFactor/wafer-ts/issues
[license-shield]: https://img.shields.io/github/license/originalFactor/wafer-ts.svg?style=for-the-badge
[license-url]: https://github.com/originalFactor/wafer-ts/blob/main/LICENSE
[node-shield]: https://img.shields.io/badge/Node.js-%3E%3D18-5FA04E.svg?style=for-the-badge&logo=nodedotjs&logoColor=white
[node-url]: https://nodejs.org/
[bun-shield]: https://img.shields.io/badge/Bun-runtime-000000.svg?style=for-the-badge&logo=bun&logoColor=white
[bun-url]: https://bun.sh/
[typescript-shield]: https://img.shields.io/badge/TypeScript-5.x-3178C6.svg?style=for-the-badge&logo=typescript&logoColor=white
[typescript-url]: https://www.typescriptlang.org/
[impit-shield]: https://img.shields.io/badge/impit-optional-6E56CF.svg?style=for-the-badge
[impit-url]: https://www.npmjs.com/package/impit
[node-wreq-shield]: https://img.shields.io/badge/node--wreq-optional-2E8B57.svg?style=for-the-badge
[node-wreq-url]: https://www.npmjs.com/package/node-wreq
[patchright-shield]: https://img.shields.io/badge/patchright-optional-2E8B57.svg?style=for-the-badge
[patchright-url]: https://www.npmjs.com/package/patchright
