# Repository Guidelines

## Project Overview

`wafer-ts` is a TypeScript anti-detection HTTP client for Node.js (`>=18`) and Bun, published as an npm library. It wraps pluggable transports with challenge detection, a solver registry, an RFC 6265 cookie jar, retries, and a one-replay request pipeline.

The package is an independent TypeScript implementation inspired by Python wafer. The upstream checkout is preserved read-only at `reference/wafer/`; it is gitignored and never edited, tested by this package, or included in the npm tarball.

Scope boundaries: library only. Do not add a CLI, proxy rotation/pooling, HTML scraping helpers, batch concurrency helpers, or extra install modes. Core runtime has no required dependencies; optional peers (`impit`, `node-wreq`, `happy-dom`, `patchright`) are lazy-loaded only.

## Architecture & Data Flow

`createClient()` in `src/client.ts` owns the request pipeline. Public contracts live in `src/types.ts`, errors in `src/errors.ts`, and the public barrel is `src/index.ts` (the only tsdown entry).

1. Validate options (`timeout`, `retries`, `retryDelayMs`, `detectBytes`) and resolve the transport (default: lazy `impit`; otherwise a `Transport`, `FetchLike`, or custom object).
2. Merge default and request headers (request wins case-insensitively), inject matching jar cookies, and run each transport operation under a linked timeout/abort controller.
3. Record every returned response's `Set-Cookie` headers into the cookie jar before detection or retry logic.
4. When `solveChallenges` is enabled, read a capped body prefix from `response.clone()` and run detectors: custom `detectors` first, then built-ins `acw`, `aliyun-waf`, `baxia`, `cloudflare`. First non-empty string result wins.
5. On a challenge, resolve a solver from `SolverRegistry`, run it with `SolverContext` (including a raw `request()` helper), install returned cookies, apply optional `replay.url`/`replay.body` overrides, and replay the request **exactly once** with rebuilt headers. Still-challenged replays are returned normally with `wafer.replayed = true`; they are not thrown or re-solved.
6. If not challenged, retry retryable statuses (`408`, `429`, `500`, `502`, `503`, `504`) and thrown transport errors with capped exponential backoff: `min(retryDelayMs * 2^retryIndex, 2000)`. Detection runs before the retry decision, so a retryable status carrying a challenge goes to the solver path.
7. Return a `WaferResponse` wrapping the backend response plus `wafer` metadata: `{ initialChallenge, challenge, solver, replayed, retries }`.

The direct fetch wrapper `withWaf()` in `src/waf.ts` applies the same built-in detector/solver set outside `createClient()`. It keeps a bounded per-origin `CookieJar` state (`createWafState()`, module-level default, max 128 origins, 64 cookies per origin, 30-minute idle eviction when full), stores only WAF-name response cookies, shares concurrent solves per origin, replays up to `maxAttempts` (default 3) with solver `replay.url`/`replay.body` overrides, and reads at most `detectBytes` (default 2 MiB) of HTML. `wafCookieHeader(url, state?)` exposes cached WAF cookies to callers that send requests outside `withWaf`. Bodies are snapshotted up to 64 MiB; non-replayable streams pass through unsolved. Aliyun WAF solving lives in `src/solvers/aliyun-waf.ts`, `src/aliyun-waf.ts` and the bounded `happy-dom` environment in `src/aliyun-waf-dom.ts`; auxiliary HTTP requests use `src/aliyun-waf-http.ts`, and browser-style user agents come from `src/waf-user-agent.ts`.

Key invariants:

- `solveChallenges: false` skips body inspection, clones, detectors, solvers, and replay; normal retries still run.
- `retries` counts normal attempts only; the solver replay gets one fresh timeout and no normal retries or further solving.
- Solver-thrown `WaferError` subclasses propagate unchanged; other solver errors become `ChallengeSolveError` with `ERR_SOLVER_FAILED` and `cause`. `unsolved` becomes `ERR_BROWSER_REQUIRED` when `requiresBrowser` is true, otherwise `ERR_SOLVER_FAILED`; missing solvers use `ERR_NO_SOLVER`.
- Transports are injected; they never receive a jar. Redirects are transport-managed, so only returned/final responses contribute `Set-Cookie`.
- Optional peers are imported lazily at first use and missing packages must fail with typed unavailable errors and install guidance, not at install/import time.

## Key Directories

```text
src/
  client.ts            request pipeline, retries, solver coordination, close()
  cookies.ts           in-memory RFC 6265 cookie jar
  headers.ts           ordered tuple headers, merging, Set-Cookie parsing
  body.ts              capped response-prefix reader
  detect.ts            detector ordering and response inspection
  detectors/           acw, aliyun-waf, baxia, cloudflare detectors
  solvers/             registry, acw, aliyun-waf, baxia-warm, cloudflare solvers
  waf.ts               direct fetch withWaf pipeline and bounded per-origin WAF state
  waf-utils.ts         fetch request normalization, capped HTML reads, cookie filtering
  waf-user-agent.ts    built-in Windows Chrome user agents and version helpers
  aliyun-waf.ts        Aliyun WAF/ACW parsing, cookie math, captcha orchestration
  aliyun-waf-dom.ts    bounded happy-dom captcha environment
  aliyun-waf-http.ts   raw node:http/https/proxy helper with redirects and compression
  transport/           fetch, lazy impit, lazy node-wreq, response normalization
  browser/patchright.ts lazy optional browser solver
  markup.ts, guards.ts shared HTML scanner and type guard
  types.ts, errors.ts, response.ts, index.ts  public contracts and wrapper
test/                  Vitest suites, shared helpers, fixtures with provenance
examples/              runnable quickstart example
reference/wafer/       read-only upstream Python wafer checkout (gitignored)
.github/workflows/     CI workflow
```

## Development Commands

Run from the repository root (Node 22 for development; pnpm version pinned in `package.json`, with committed `pnpm-lock.yaml`):

```bash
pnpm install --frozen-lockfile # install dev tooling and optional peers when present
pnpm run typecheck             # tsc --noEmit
pnpm test                      # vitest run
pnpm run test:watch            # vitest watch mode
pnpm run build                 # tsdown -> dist/index.js, index.cjs, .d.ts, .d.cts
pnpm run example:quickstart    # node examples/quickstart.mjs
bun examples/quickstart.mjs    # Bun smoke
pnpm pack --dry-run            # verify published file set
```

The quickstart prints exactly `solved 200 true 2`. CI runs on `ubuntu-latest` with Node `22.x`: `pnpm install --frozen-lockfile`, typecheck, test, build, quickstart, and `pnpm pack --dry-run`. Tag releases repeat install, typecheck, test, build, and pack checks on Node `24.x`, then use `pnpm publish --provenance --access public --no-git-checks`. Both jobs set up the pinned pnpm version before configuring the pnpm cache.

## Code Conventions & Common Patterns

- **Strict TypeScript:** `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes` are enabled. Add optional fields only when defined using conditional spreads (`...(value !== undefined ? { value } : {})`), not explicit `undefined`; use `readonly` on public interfaces and tuple lists; avoid `any` in source.
- **Public API discipline:** `src/index.ts` is the single exported entry. Every exported symbol, interface, and public field needs JSDoc. Keep implementation classes internal and export contracts/types and factories (`createClient`, `create*Transport`, `create*Solver`, `createPatchrightBrowserSolver`).
- **Naming:** files and functions use camelCase; factories use `createX`; option types end in `Options`; errors end in `Error`; challenge names are kebab-case (`acw`, `aliyun-waf`, `baxia`, `cloudflare`, or custom strings); built-in solver ids are `acw-sc-v2`, `aliyun-waf`, `baxia-warm`, `cloudflare-browser`.
- **Errors:** throw typed `WaferError` subclasses with stable `code` values (`ERR_TIMEOUT`, `ERR_BROWSER_REQUIRED`, `ERR_BACKEND_UNAVAILABLE`, etc.) and preserve `cause` when wrapping. Numeric option errors use `RangeError`; invalid transport/solver registration shapes use `TypeError`. Missing optional peers use `BackendUnavailableError` or `BrowserSolverUnavailableError` with install instructions.
- **Injection and registration:** extensibility is through `transport`, `detectors`, `solvers`, and `browserSolver`. Custom solvers register after built-ins and override per-challenge mappings; later registrations replace earlier ones for those challenges. `SolverRegistry.register()` is chainable and rejects empty `id` or empty `challenges`.
- **Lazy optional loading:** dynamic-import `impit`, `node-wreq`, `happy-dom`, and `patchright` with runtime shape validation. Memoize client/solver setup but reset a failed promise so a later call can retry loading. Construction of lazy solvers/transports must not touch packages or network/browser.
- **Body/stream handling:** accepted request bodies are replayable (`string`, `URLSearchParams`, `Blob`, `FormData`, `ArrayBuffer`, views, or `null`); reject streams. Body-prefix inspection reads from `response.clone()` with `detectBytes` cap and detects truncation by probing one extra chunk. Do not await `reader.cancel()` on the clone: tee cancellation can wait on the unconsumed original branch.
- **Headers and cookies:** `TransportRequest.headers` is ordered `[name, value][]` preserving casing. Default headers stay first; request headers replace matching defaults. Injected jar cookies come first; explicit caller `Cookie` names already in the jar are omitted (jar wins). Only final responses populate the jar.
- **Async/timeouts:** wrap each transport operation in the client timeout helper and link the caller's `AbortSignal`; retry waits must be abortable. Preserve caller abort errors instead of converting them into timeouts.
- **Markup rules:** use `src/markup.ts` scanner helpers rather than raw regex over HTML where script/style/comment boundaries matter. ACW requires both `acw_sc__v2` and a valid `arg1` assignment inside executable inline JavaScript.

## Important Files

| Path | Purpose / contribution |
| --- | --- |
| `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsdown.config.ts`, `tsconfig.json`, `vitest.config.ts` | Package metadata, optional peer declarations, pnpm settings, build/type/test configuration; single tsdown entry `src/index.ts`; Vitest node environment. |
| `src/index.ts`, `src/types.ts`, `src/errors.ts` | Public exports, shared contract types, and error hierarchy/codes. |
| `src/client.ts` | Options validation, jar mode, detector/solver wiring, timeout/retry loop, one-replay pipeline, `close()`. |
| `src/cookies.ts`, `src/headers.ts`, `src/body.ts`, `src/response.ts` | Cookie jar behavior, ordered header operations, capped prefixes, response wrapping/metadata. |
| `src/detect.ts`, `src/detectors/*`, `src/solvers/*` | Built-in challenge detection and solver implementations; shared `hasCloudflareChallengeBody` helper for browser polling. |
| `src/waf.ts`, `src/waf-utils.ts`, `src/waf-user-agent.ts`, `src/aliyun-waf*.ts` | Direct fetch `withWaf` pipeline, WAF state and cookie filtering, built-in UA pool, Aliyun WAF parsing/captcha/DOM/raw HTTP helpers. |
| `src/transport/*`, `src/browser/patchright.ts` | Lazy optional peer loading, transport normalization, browser solver lifecycle and polling. |
| `test/helpers.ts`, `test/*.test.ts`, `test/fixtures/*` | Mock fetch/transport helpers, deterministic tests, copied/synthetic fixture provenance. |
| `README.md`, `README.zh-CN.md`, `NOTICE`, `LICENSE` | Packed public docs, mirrored English/Chinese contract, Apache-2.0 attribution, and usage disclaimer. |
| `.github/workflows/ci.yml` | Node 22 CI checks and pack verification; Node 24 tag publishing. |

## Runtime/Tooling Preferences

- **Package manager:** pnpm version pinned in `package.json`, with `pnpm-lock.yaml`; use `pnpm install --frozen-lockfile` in CI and commit lockfile changes when dependencies change.
- **Build:** tsdown builds ESM `.js`, CJS `.cjs`, and declarations `.d.ts`/`.d.cts` targeting Node 18. Public types must stay exportable from `src/index.ts`; generated declarations should contain no `any`.
- **Runtime support:** core Node `>=18` and Bun. Optional peers (`impit`, `node-wreq`, `patchright`) generally require Node `>=20`; `happy-dom` enables Aliyun WAF captcha solving. Node 18 users inject fetch via `createFetchTransport(fetch)` or a custom `Transport`. Do not add peers to `devDependencies` or turn them into required dependencies.
- **Reference checkout:** `reference/wafer/` is read-only inspiration/attribution material. Never commit or ship it; keep derivative attribution comments in source and entries in `NOTICE` / `test/fixtures/README.md`.

## Testing & QA

- Vitest runs in the `node` environment over `test/**/*.test.ts`. Tests must be deterministic, isolated, and offline: no real network requests or real browser launches.
- Use `test/helpers.ts` (`createMockFetch`, `makeResponse`, `captureError`, `readFixture`, `fakeWaferResponse`) to record requests and assert ordered headers, cookies, replays, and error metadata. Use `vi.useFakeTimers()` with `vi.useRealTimers()` cleanup for cookie expiry tests.
- Optional-peer missing-dependency tests are guarded with `require.resolve` / `skipIf(installed)` or early returns so the suite passes both with and without optional peers installed. Preserve both paths when changing lazy loading.
- Fixture provenance is mandatory: five copied fixtures came from Python wafer's `tests/fixtures/`; `acw-challenge.html`, `cloudflare-challenge.html`, and `baxia-rgv587.html` are synthetic. Record any new fixture's provenance in `test/fixtures/README.md` and update `NOTICE` if attribution changes.
- Before finishing a change, run `pnpm run typecheck`, `pnpm test`, `pnpm run build`, `pnpm run example:quickstart`, and `pnpm pack --dry-run` (plus Bun quickstart when available). Check tarball contents: only `package.json`, `dist/*`, both READMEs, `LICENSE`, and `NOTICE` should ship.
- Documentation and examples are contracts: update both `README.md` and `README.zh-CN.md` in parallel when public API/behavior changes. Keep their quickstart code block identical to `examples/quickstart.mjs` and preserve the exact output `solved 200 true 2`. Documented limitations (unsupported WAFs, no interactive CAPTCHA clicking, no persistent browser profile) must remain accurate.
