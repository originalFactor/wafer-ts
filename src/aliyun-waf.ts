import {
  requestWafHttp,
  type WafHttpRequest,
} from "./aliyun-waf-http";
import {
  createAliyunWafDom,
  createMouseEvent,
  createPointerEvent,
  type WafDom,
} from "./aliyun-waf-dom";
import { inlineJavaScript, scanHtml } from "./markup";
import { extractArg1, isAcwChallenge } from "./solvers/acw";
import { createWafBrowserUserAgent } from "./waf-user-agent";

const WAF_COOKIE_NAME = /^(?:acw_|ssxmod_|aliyungf_|_aliyunwaf_)/i;
const WAF_PARAM_NAMES = ["u_aref", "u_asig", "u_atoken", "alichlgref"] as const;
/** Maximum challenge HTML size accepted for Aliyun WAF parsing. */
export const ALIYUN_WAF_MAX_CHALLENGE_BYTES = 2 * 1024 * 1024;
const MAX_WAF_ORIGINS = 128;
const MAX_WAF_COOKIES_PER_ORIGIN = 64;
const MAX_WAF_COOKIE_VALUE_LENGTH = 4096;
const WAF_STATE_IDLE_MS = 30 * 60 * 1000;
const MAX_CAPTCHA_SOLVES = 2;
const MAX_CAPTCHA_WAITERS = 64;

/** XOR key used by the legacy Aliyun ACW sc v2 cookie algorithm. */
export const ACW_XOR_KEY = "3000176000856006061501533003690027800375";
/** Unsbox table used by the legacy Aliyun ACW sc v2 cookie algorithm. */
export const ACW_UNSBOX_TABLE = [
  0xf, 0x23, 0x1d, 0x18, 0x21, 0x10, 0x1, 0x26, 0xa, 0x9, 0x13, 0x1f, 0x28,
  0x1b, 0x16, 0x17, 0x19, 0xd, 0x6, 0xb, 0x27, 0x12, 0x14, 0x8, 0xe, 0x15,
  0x20, 0x1a, 0x2, 0x1e, 0x7, 0x4, 0x11, 0x5, 0x3, 0x1c, 0x22, 0x25, 0xc, 0x24,
] as const;

/** Parsed Aliyun captcha requestInfo object embedded in the challenge page. */
export interface AliyunCaptchaRequestInfo {
  /** Optional base64 form payload for POST challenges. */
  data?: string;
  /** Captcha region code. */
  region?: string;
  /** Captcha scene identifier. */
  sceneId: string;
  /** WAF token returned as u_atoken on replay. */
  token: string;
  /** Trace identifier used as the certify id fallback. */
  traceid: string;
  /** Original request method recorded by the challenge page. */
  type?: string;
  /** Optional user identifier. */
  userId?: string;
  /** Optional secondary user identifier. */
  userUserId?: string;
  /** Optional referer value. */
  refer?: string;
  /** Whether referer repair is enabled ("1"). */
  supportRefererRepair?: string;
  /** Captcha language code. */
  language?: string;
}

/** Parsed Aliyun WAF challenge, either legacy ACW or interactive captcha. */
export type AliyunWafChallenge =
  | {
      /** Legacy ACW challenge kind. */
      kind: "acw";
      /** 40-character hex arg1 value. */
      arg1: string;
    }
  | {
      /** Interactive captcha challenge kind. */
      kind: "captcha";
      /** Parsed captcha requestInfo. */
      requestInfo: AliyunCaptchaRequestInfo;
      /** aliyun_waf_aa meta content. */
      metaAa: string;
      /** aliyun_waf_bb meta content. */
      metaBb: string;
      /** Hidden textarea content. */
      textarea: string;
      /** Dynamic WAF script source path. */
      scriptSrc: string;
    };

/** Cookies and query parameters produced by a solved Aliyun WAF challenge. */
export interface AliyunWafSolution {
  /** Solved challenge kind. */
  kind: "acw" | "captcha";
  /** Cookies to attach to the replayed request. */
  cookies: Record<string, string>;
  /** Verification query parameters for captcha replays. */
  params?: {
    /** Token query parameter. */
    u_atoken?: string;
    /** Verification signature query parameter. */
    u_asig?: string;
    /** Referer query parameter. */
    u_aref?: string;
    /** Referer repair query parameter. */
    alichlgref?: string;
  };
}

/** Progress event emitted while detecting and solving an Aliyun WAF challenge. */
export type AliyunWafEvent =
  | { stage: "challenge"; url: string; kind: "acw" | "captcha"; attempt: number }
  | { stage: "wait"; url: string }
  | { stage: "solve-start"; url: string; kind: "acw" | "captcha" }
  | { stage: "waf-script"; url: string }
  | { stage: "captcha-sdk"; url: string }
  | { stage: "captcha-instance"; ok: boolean }
  | { stage: "captcha-error"; message: string }
  | { stage: "drag-ready"; elapsedMs: number }
  | { stage: "verify-request"; url: string }
  | { stage: "verified"; certifyId: string; verifyCode?: string; cookies: string[] }
  | { stage: "replay"; url: string; certifyId?: string }
  | { stage: "replay-challenged"; url: string }
  | { stage: "solve-failed"; url: string; message: string };

/** Cached cookies and activity timestamp for one WAF origin. */
export interface AliyunWafOriginState {
  /** WAF cookies cached for the origin. */
  cookies: Map<string, string>;
  /** Last access timestamp in milliseconds. */
  lastUsed: number;
}

interface OriginWafState extends AliyunWafOriginState {
  inflight: Promise<SolveReplayResult> | undefined;
}

/** Bounded per-origin cookie cache shared between Aliyun WAF requests. */
export interface AliyunWafState {
  /** Per-origin WAF state keyed by URL origin. */
  origins: Map<string, AliyunWafOriginState>;
}

/** Request init extended with Bun/Node protocol and TLS options. */
export type WafRequestInit = RequestInit & {
  /** Protocol override accepted by host runtimes. */
  protocol?: string;
  /** TLS options accepted by host runtimes. */
  tls?: { rejectUnauthorized?: boolean };
};

/** Fetch-compatible function used by the Aliyun WAF wrapper. */
export type WafFetch = (
  input: RequestInfo | URL,
  init?: WafRequestInit,
) => Response | Promise<Response>;

/** Context passed to an Aliyun WAF solver implementation. */
export interface AliyunWafSolveContext {
  /** Challenged request URL. */
  url: string;
  /** Parsed challenge. */
  challenge: AliyunWafChallenge;
  /** Cookies received on the challenge response. */
  responseCookies: Record<string, string>;
  /** Explicit proxy URL, or null to disable proxy use. */
  proxy?: string | null;
  /** Environment map used for proxy discovery. */
  env?: Record<string, string | undefined>;
  /** Caller abort signal. */
  signal?: AbortSignal;
  /** Solve timeout in milliseconds. */
  timeoutMs?: number;
  /** Optional event callback. */
  onEvent?: (event: AliyunWafEvent) => void;
}

/** Function that solves one parsed Aliyun WAF challenge. */
export type AliyunWafSolver = (
  context: AliyunWafSolveContext,
) => Promise<AliyunWafSolution>;

/** Options accepted by withAliyunWaf and createAliyunWafFetch. */
export interface AliyunWafOptions {
  /** Fetch implementation used for challenge and replay requests. */
  fetchImpl?: WafFetch;
  /** Custom solver; omitted uses the built-in DOM captcha solver. */
  solver?: AliyunWafSolver;
  /** Shared WAF state; omitted uses the module-level bounded cache. */
  state?: AliyunWafState;
  /** Explicit proxy URL, or null to disable proxy use. */
  proxy?: string | null;
  /** Environment map used for proxy discovery. */
  env?: Record<string, string | undefined>;
  /** Solve timeout in milliseconds. */
  timeoutMs?: number;
  /** Maximum challenge rounds per request, default 3. */
  maxAttempts?: number;
  /** Optional progress event callback. */
  onEvent?: (event: AliyunWafEvent) => void;
}

interface SolveReplayResult {
  response: Response;
  solution: AliyunWafSolution;
  replayUrl: URL;
  replayInit: WafRequestInit;
}

interface CaptchaWaiter {
  signal: AbortSignal;
  grant: () => void;
  onAbort: () => void;
}

let activeCaptchaSolves = 0;
const captchaWaiters: CaptchaWaiter[] = [];

function abortError(signal?: AbortSignal): Error {
  if (!signal) return new Error("WAF solve aborted");
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("WAF solve aborted");
}

function acquireCaptchaSlot(signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  if (activeCaptchaSolves < MAX_CAPTCHA_SOLVES) {
    activeCaptchaSolves += 1;
    return Promise.resolve(() => releaseCaptchaSlot());
  }
  if (captchaWaiters.length >= MAX_CAPTCHA_WAITERS) {
    return Promise.reject(new Error("WAF captcha solver queue is full"));
  }
  return new Promise<() => void>((resolve, reject) => {
    const waiter: CaptchaWaiter = {
      signal,
      grant: () => {
        signal.removeEventListener("abort", waiter.onAbort);
        activeCaptchaSolves += 1;
        resolve(() => releaseCaptchaSlot());
      },
      onAbort: () => {
        const index = captchaWaiters.indexOf(waiter);
        if (index >= 0) captchaWaiters.splice(index, 1);
        reject(abortError(signal));
      },
    };
    signal.addEventListener("abort", waiter.onAbort, { once: true });
    captchaWaiters.push(waiter);
  });
}

function releaseCaptchaSlot(): void {
  activeCaptchaSolves = Math.max(0, activeCaptchaSolves - 1);
  while (activeCaptchaSolves < MAX_CAPTCHA_SOLVES && captchaWaiters.length) {
    const waiter = captchaWaiters.shift()!;
    if (waiter.signal.aborted) {
      waiter.onAbort();
      continue;
    }
    waiter.grant();
  }
}

/** Compute the legacy `acw_sc__v2=...` cookie string for an arg1 value. */
export function computeAcwCookie(arg1: string): string {
  const unsboxed = ACW_UNSBOX_TABLE.map((index) => arg1[index - 1]).join("");
  let output = "";
  for (let index = 0; index < 40; index += 2) {
    const left = Number.parseInt(unsboxed.slice(index, index + 2), 16);
    const right = Number.parseInt(ACW_XOR_KEY.slice(index, index + 2), 16);
    output += (left ^ right).toString(16).padStart(2, "0");
  }
  return `acw_sc__v2=${output}`;
}

function metaContent(html: string, name: string): string {
  const tag = new RegExp(
    `<meta[^>]*name=["']${name}["'][^>]*>`,
    "i",
  ).exec(html)?.[0];
  return /content=["']([^"']*)["']/i.exec(tag ?? "")?.[1] ?? "";
}

function textareaContent(html: string, id: string): string {
  return (
    new RegExp(
      `<textarea[^>]*id=["']${id}["'][^>]*>([\\s\\S]*?)</textarea>`,
      "i",
    ).exec(html)?.[1] ?? ""
  );
}

function dynamicWafScript(html: string): string {
  const sources: string[] = [];
  for (const match of html.matchAll(
    /<script[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi,
  )) {
    const source = match[1]?.trim();
    if (
      !source ||
      /^(?:data|javascript|blob):/i.test(source) ||
      /aliyunCaptcha/i.test(source)
    ) {
      continue;
    }
    if (
      /^(?:https?:)?\/\//i.test(source) ||
      source.startsWith("/") ||
      source.startsWith("./") ||
      source.startsWith("../") ||
      /\.js(?:[?#]|$)/i.test(source)
    ) {
      sources.push(source);
    }
  }
  return sources.find((source) => source.startsWith("/") && !source.startsWith("//")) ??
    sources[0] ??
    "";
}

/** Parse an Aliyun WAF challenge page, returning null for other content. */
export function parseAliyunWafChallenge(
  html: string,
): AliyunWafChallenge | null {
  if (!html || html.length > ALIYUN_WAF_MAX_CHALLENGE_BYTES) return null;
  if (isAcwChallenge(html)) {
    const arg1 = extractArg1(inlineJavaScript(scanHtml(html)));
    if (arg1) return { kind: "acw", arg1 };
  }
  const match =
    /var\s+requestInfo\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/textarea>/.exec(html) ??
    /var\s+requestInfo\s*=\s*(\{[\s\S]*?\})\s*;/.exec(html);
  if (!match?.[1]) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as AliyunCaptchaRequestInfo).sceneId !== "string" ||
    typeof (parsed as AliyunCaptchaRequestInfo).token !== "string" ||
    typeof (parsed as AliyunCaptchaRequestInfo).traceid !== "string"
  ) {
    return null;
  }
  if (!html.includes("aliyun_waf_") && !html.includes("requestInfo")) return null;
  const requestInfo = parsed as AliyunCaptchaRequestInfo;
  return {
    kind: "captcha",
    requestInfo,
    metaAa: metaContent(html, "aliyun_waf_aa"),
    metaBb: metaContent(html, "aliyun_waf_bb"),
    textarea: textareaContent(html, "aliyun_waf_fa9faf9f45"),
    scriptSrc: dynamicWafScript(html),
  };
}

/** Whether an Aliyun WAF challenge page is recognized. */
export function detectAliyunWafChallenge(html: string): boolean {
  return parseAliyunWafChallenge(html) !== null;
}

/** Create an empty Aliyun WAF state container. */
export function createAliyunWafState(): AliyunWafState {
  return { origins: new Map() };
}

const sharedWafState = createAliyunWafState();

function pruneOrigins(state: AliyunWafState, now: number): void {
  for (const [origin, value] of state.origins) {
    const internal = value as OriginWafState;
    if (!internal.inflight && now - value.lastUsed > WAF_STATE_IDLE_MS) {
      state.origins.delete(origin);
    }
  }
}

function originState(
  state: AliyunWafState,
  origin: string,
  now = Date.now(),
): OriginWafState {
  const existing = state.origins.get(origin) as OriginWafState | undefined;
  if (existing) {
    existing.lastUsed = now;
    state.origins.delete(origin);
    state.origins.set(origin, existing);
    return existing;
  }
  if (state.origins.size >= MAX_WAF_ORIGINS) {
    pruneOrigins(state, now);
    while (state.origins.size >= MAX_WAF_ORIGINS) {
      const first = state.origins.entries().next().value;
      if (!first) break;
      if ((first[1] as OriginWafState).inflight) break;
      state.origins.delete(first[0]);
    }
  }
  const value: OriginWafState = {
    cookies: new Map(),
    inflight: undefined,
    lastUsed: now,
  };
  if (state.origins.size < MAX_WAF_ORIGINS) {
    state.origins.set(origin, value);
  }
  return value;
}

function cookiePairs(
  header: string | null | undefined,
): [string, string][] {
  const result: [string, string][] = [];
  if (!header) return result;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index > 0) {
      result.push([
        part.slice(0, index).trim(),
        part.slice(index + 1).trim(),
      ]);
    }
  }
  return result;
}

function mergeCookieHeader(
  base: string | null | undefined,
  extra: Iterable<[string, string]>,
): string {
  const cookies = new Map<string, string>(cookiePairs(base));
  for (const [name, value] of extra) {
    if (name) cookies.set(name, value);
  }
  return [...cookies]
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function splitSetCookie(value: string | null): string[] {
  if (!value) return [];
  return value.split(/,(?=\s*[^;,=\s]+=)/);
}

function parseResponseCookies(headers: Headers): Map<string, string> {
  const result = new Map<string, string>();
  const values =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : splitSetCookie(headers.get("set-cookie"));
  for (const item of values) {
    const first = item.split(";", 1)[0] ?? "";
    const index = first.indexOf("=");
    if (index > 0) {
      const name = first.slice(0, index).trim();
      result.set(name, first.slice(index + 1).trim());
    }
  }
  return result;
}

function cacheCookies(
  target: OriginWafState,
  cookies: Iterable<[string, string]>,
): void {
  for (const [name, value] of cookies) {
    if (!WAF_COOKIE_NAME.test(name)) continue;
    const bounded = value.slice(0, MAX_WAF_COOKIE_VALUE_LENGTH);
    if (target.cookies.has(name)) target.cookies.delete(name);
    target.cookies.set(name, bounded);
    while (target.cookies.size > MAX_WAF_COOKIES_PER_ORIGIN) {
      const oldest = target.cookies.keys().next().value;
      if (oldest === undefined) break;
      target.cookies.delete(oldest);
    }
  }
}

function withCookies(
  init: WafRequestInit,
  cookies: Iterable<[string, string]>,
): WafRequestInit {
  const entries = [...cookies];
  if (!entries.length) return init;
  const headers = new Headers(init.headers);
  headers.set("cookie", mergeCookieHeader(headers.get("cookie"), entries));
  return { ...init, headers };
}

function snapshotBody(body: unknown): { replayable: boolean; value?: BodyInit } {
  if (body === undefined || body === null) return { replayable: true };
  if (typeof body === "string") return { replayable: true, value: body };
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    return { replayable: true, value: new URLSearchParams(body) };
  }
  if (body instanceof ArrayBuffer) {
    return { replayable: true, value: body.slice(0) };
  }
  if (ArrayBuffer.isView(body)) {
    const view = body as ArrayBufferView;
    const copy = new Uint8Array(view.byteLength);
    copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return { replayable: true, value: copy.buffer };
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    return { replayable: true, value: body };
  }
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    return { replayable: true, value: body };
  }
  return { replayable: false };
}

async function normalizeRequest(
  input: RequestInfo | URL,
  init?: WafRequestInit,
): Promise<{ url: URL; init: WafRequestInit } | null> {
  if (typeof Request !== "undefined" && input instanceof Request) {
    let body = init?.body;
    if (
      body === undefined &&
      input.body !== null &&
      input.method !== "GET" &&
      input.method !== "HEAD"
    ) {
      body = await input.clone().arrayBuffer();
    }
    const headers = init?.headers !== undefined ? init.headers : input.headers;
    const normalizedInit: WafRequestInit = {
      ...init,
      method: init?.method ?? input.method,
      headers,
      redirect: init?.redirect ?? input.redirect,
      signal: init?.signal ?? input.signal,
    };
    if (body !== undefined) normalizedInit.body = body;
    else delete normalizedInit.body;
    return { url: new URL(input.url), init: normalizedInit };
  }
  try {
    return { url: new URL(String(input)), init: { ...init } };
  } catch {
    return null;
  }
}

function isHtmlResponse(response: Response): boolean {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.trim()) return true;
  return /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType);
}

function joinChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

async function readHtmlChallenge(
  response: Response,
  maxBytes: number,
): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  let clone: Response;
  try {
    clone = response.clone();
  } catch {
    return null;
  }
  const stream = clone.body;
  if (!stream) {
    try {
      const text = await clone.text();
      return text.length > maxBytes ? null : text;
    } catch {
      return null;
    }
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let oversized = false;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      const value = part.value;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        oversized = true;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    oversized = true;
  } finally {
    try {
      // Do not await cancel: the clone tee may wait for the unconsumed branch.
      void reader.cancel().catch(() => {});
    } catch {
      // The stream may already be closed.
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors after cancellation.
    }
  }
  if (oversized) return null;
  return new TextDecoder("utf-8", { fatal: false }).decode(
    joinChunks(chunks, total),
  );
}

/** Apply solved Aliyun WAF query parameters to a replay URL. */
export function applyAliyunWafParams(
  url: string | URL,
  solution: AliyunWafSolution,
): URL {
  const replay = new URL(url instanceof URL ? url.href : url);
  for (const name of WAF_PARAM_NAMES) replay.searchParams.delete(name);
  if (solution.kind === "captcha") {
    const params = solution.params ?? {};
    if (params.u_atoken) replay.searchParams.set("u_atoken", params.u_atoken);
    if (params.u_asig) replay.searchParams.set("u_asig", params.u_asig);
    if (params.u_aref) replay.searchParams.set("u_aref", params.u_aref);
    if (params.alichlgref) {
      replay.searchParams.set("alichlgref", params.alichlgref);
    }
  }
  return replay;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    if (ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  }
  if (signal.aborted) return Promise.reject(abortError(signal));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function formatUnknown(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function captchaScriptUrl(): string {
  const now = new Date();
  const cacheBuster =
    now.getFullYear() + (now.getMonth() + 1) + now.getDate() + now.getHours();
  return `https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js?t=${cacheBuster}`;
}

function buildDragPath(startX: number, endX: number): [number, number][] {
  const steps = 59;
  const wobble = 1;
  let state =
    (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const points: [number, number][] = [];
  const baseY = 290;
  for (let index = 1; index <= steps; index++) {
    const progress = index / steps;
    let curve: number;
    if (progress < 0.78) {
      const value = progress / 0.78;
      curve =
        value *
        value *
        value *
        (value * (value * 6 - 15) + 10) *
        0.97;
    } else {
      const value = (progress - 0.78) / 0.22;
      curve = 0.97 + 0.03 * (1 - Math.pow(1 - value, 2.2));
    }
    let x = startX + (endX - startX) * curve;
    if (progress > 0.85) x += (random() - 0.5) * 1.6;
    else x += (random() - 0.5) * 0.8;
    x = Math.max(startX, Math.min(endX, x));
    if (index === steps) x = endX;
    const y =
      baseY +
      Math.sin(progress * Math.PI * 3.1) * wobble +
      (random() - 0.5) * 1.4;
    points.push([
      Math.round(x * 10) / 10,
      Math.round(y * 10) / 10,
    ]);
  }
  return points;
}

function windowFlag(window: Window, name: string): unknown {
  return (window as unknown as Record<string, unknown>)[name];
}

async function dragSlider(
  dom: WafDom,
  signal: AbortSignal,
  settled: () => boolean,
  onEvent?: (event: AliyunWafEvent) => void,
): Promise<void> {
  const window = dom.window;
  for (let attempt = 0; attempt < 300; attempt++) {
    if (signal.aborted || settled()) return;
    const slider = window.document.querySelector("#aliyunCaptcha-sliding-slider");
    const readyAt = Number(windowFlag(window, "__feilinReadyAt") ?? 0);
    if (
      slider &&
      windowFlag(window, "__feilinReady") === true &&
      Date.now() - readyAt >= 500
    ) {
      onEvent?.({ stage: "drag-ready", elapsedMs: Date.now() - readyAt });
      const dispatchMouse = (
        type: string,
        x: number,
        y: number,
        movementX: number,
        movementY: number,
        target: Element = slider,
      ) => {
        target.dispatchEvent(
          createMouseEvent(window, type, x, y, movementX, movementY),
        );
      };
      const dispatchPointer = (
        type: string,
        x: number,
        y: number,
        movementX: number,
        movementY: number,
        target: Element = slider,
      ) => {
        target.dispatchEvent(
          createPointerEvent(window, type, x, y, movementX, movementY),
        );
      };
      await wait(1050 + Math.floor(Math.random() * 140), signal);
      const startX = 484;
      const startY = 290;
      let previousX = 264;
      let previousY = 410;
      const approachSteps = 13;
      for (let index = 1; index <= approachSteps; index++) {
        if (signal.aborted || settled()) return;
        const progress = index / approachSteps;
        const x = Math.round(
          264 + (startX - 264) * progress + (Math.random() - 0.5) * 1.8,
        );
        const y = Math.round(
          410 + (startY - 410) * progress + (Math.random() - 0.5) * 1.8,
        );
        await wait(
          38 + Math.floor(Math.random() * 32) + (index === 4 ? 35 : 0),
          signal,
        );
        if (signal.aborted || settled()) return;
        dispatchPointer("pointermove", x, y, x - previousX, y - previousY);
        dispatchMouse("mousemove", x, y, x - previousX, y - previousY);
        previousX = x;
        previousY = y;
      }
      await wait(150 + Math.floor(Math.random() * 40), signal);
      if (signal.aborted || settled()) return;
      dispatchPointer(
        "pointermove",
        startX,
        startY,
        startX - previousX,
        startY - previousY,
      );
      dispatchMouse(
        "mousemove",
        startX,
        startY,
        startX - previousX,
        startY - previousY,
      );
      previousX = startX;
      previousY = startY;
      await wait(150 + Math.floor(Math.random() * 35), signal);
      if (signal.aborted || settled()) return;
      dispatchPointer("pointerdown", startX, startY, 0, 0);
      dispatchMouse("mousedown", startX, startY, 0, 0);
      await wait(135 + Math.floor(Math.random() * 25), signal);
      const points = buildDragPath(startX, 764);
      let lastX = startX;
      let lastY = startY;
      for (let index = 0; index < points.length; index++) {
        if (signal.aborted || settled()) return;
        const point = points[index];
        if (!point) continue;
        const [x, y] = point;
        const delay =
          15 +
          Math.floor(Math.random() * 6) +
          (Math.random() < 0.25
            ? 28 + Math.floor(Math.random() * 18)
            : 0);
        await wait(delay, signal);
        if (signal.aborted || settled()) return;
        dispatchPointer("pointermove", x, y, x - lastX, y - lastY);
        dispatchMouse("mousemove", x, y, x - lastX, y - lastY);
        lastX = x;
        lastY = y;
        if (dom.hasVerifyRequest()) break;
      }
      await wait(160 + Math.floor(Math.random() * 60), signal);
      if (signal.aborted || settled()) return;
      dispatchPointer("pointerup", lastX, lastY, 0, 0);
      dispatchMouse("mouseup", lastX, lastY, 0, 0);
      return;
    }
    await wait(60, signal);
  }
  throw new Error("WAF slider did not become ready");
}

function linkedSolveSignal(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): { controller: AbortController; dispose(): void } {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onParentAbort = (): void => {
    if (!controller.signal.aborted) controller.abort(abortError(parent));
  };
  if (parent) {
    if (parent.aborted) controller.abort(abortError(parent));
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  if (!controller.signal.aborted) {
    timer = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort(new Error("WAF verification timed out"));
      }
    }, Math.max(1, timeoutMs));
  }
  return {
    controller,
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

/** Solve a parsed Aliyun WAF challenge with pure JavaScript. */
export async function solveAliyunWaf(
  context: AliyunWafSolveContext,
): Promise<AliyunWafSolution> {
  const { challenge } = context;
  context.onEvent?.({
    stage: "solve-start",
    url: context.url,
    kind: challenge.kind,
  });
  if (challenge.kind === "acw") {
    const cookie = computeAcwCookie(challenge.arg1);
    const index = cookie.indexOf("=");
    return {
      kind: "acw",
      cookies: { [cookie.slice(0, index)]: cookie.slice(index + 1) },
    };
  }

  const linked = linkedSolveSignal(context.signal, context.timeoutMs ?? 45_000);
  const signal = linked.controller.signal;
  let releaseSlot: (() => void) | undefined;
  let dom: WafDom | undefined;
  try {
    signal.throwIfAborted();
    releaseSlot = await acquireCaptchaSlot(signal);
    if (signal.aborted) throw abortError(signal);
    const browserUserAgent = createWafBrowserUserAgent();
    const request: WafHttpRequest = (url, options = {}) =>
      requestWafHttp(url, {
        ...options,
        ...(context.proxy === undefined ? {} : { proxy: context.proxy }),
        ...(context.env === undefined ? {} : { env: context.env }),
        signal,
        timeoutMs: 20_000,
      });
    const fetchScript = async (url: string): Promise<string> => {
      const response = await request(url, {
        headers: {
          Accept: "*/*",
          Referer: context.url,
          "User-Agent": browserUserAgent,
        },
      });
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`WAF script request failed with HTTP ${response.status}`);
      }
      return response.body.toString("utf8");
    };

    let settled = false;
    let resolveOutcome!: (value: {
      certifyId: string;
      verifyCode?: string;
    }) => void;
    let rejectOutcome!: (reason?: unknown) => void;
    const outcome = new Promise<{ certifyId: string; verifyCode?: string }>(
      (resolve, reject) => {
        resolveOutcome = resolve;
        rejectOutcome = reject;
      },
    );
    const finish = (value: { certifyId: string; verifyCode?: string }) => {
      if (settled) return;
      settled = true;
      resolveOutcome(value);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      rejectOutcome(
        error instanceof Error ? error : new Error(formatUnknown(error)),
      );
    };

    dom = await createAliyunWafDom({
      url: context.url,
      metaAa: challenge.metaAa,
      metaBb: challenge.metaBb,
      textarea: challenge.textarea,
      traceId: challenge.requestInfo.traceid,
      userAgent: browserUserAgent,
      signal,
      request: (url, options = {}) =>
        request(url, {
          ...(options.method === undefined
            ? {}
            : { method: options.method }),
          headers: {
            ...(options.headers ?? {}),
            "User-Agent": browserUserAgent,
          },
          ...(typeof options.body === "string" ? { body: options.body } : {}),
          signal,
        }),
      fetchScript,
      onVerify: finish,
      onVerifyError: (error) => fail(error),
      onVerifyRequest: () =>
        context.onEvent?.({ stage: "verify-request", url: context.url }),
    });
    if (!challenge.scriptSrc) {
      throw new Error("WAF challenge page is missing the dynamic script URL");
    }
    const wafUrl = new URL(challenge.scriptSrc, context.url).href;
    context.onEvent?.({ stage: "waf-script", url: wafUrl });
    const windowRecord = dom.window as unknown as Record<string, unknown>;
    const evaluator = windowRecord["eval"];
    if (typeof evaluator !== "function") {
      throw new Error("WAF DOM environment does not support eval");
    }
    (evaluator as (this: unknown, source: string) => unknown).call(
      dom.window,
      await fetchScript(wafUrl),
    );
    await wait(1500, signal);
    dom.installXhr();
    const sdkUrl = captchaScriptUrl();
    context.onEvent?.({ stage: "captcha-sdk", url: sdkUrl });
    (evaluator as (this: unknown, source: string) => unknown).call(
      dom.window,
      await fetchScript(sdkUrl),
    );
    const initCaptcha = windowRecord["initAliyunCaptcha"];
    if (typeof initCaptcha !== "function") {
      throw new Error("captcha SDK did not initialize");
    }
    const info = challenge.requestInfo;
    const initOptions: Record<string, unknown> = {
      userId: info.userId,
      userUserId: info.userUserId,
      SceneId: info.sceneId,
      region: info.region,
      UserCertifyId: info.traceid,
      mode: "embed",
      element: "#captcha-element",
      button: "#button",
      slideStyle: { width: 300, height: 40 },
      language: info.language || "cn",
      immediate: true,
      verifyType: "1.0",
      success: () => {},
      fail: (error: unknown) =>
        fail(
          new Error(
            `captcha initialization failed: ${formatUnknown(error)}`,
          ),
        ),
      onError: (error: unknown) => {
        const message = formatUnknown(error);
        context.onEvent?.({ stage: "captcha-error", message });
        fail(new Error(`captcha initialization failed: ${message}`));
      },
      getInstance: (instance: unknown) =>
        context.onEvent?.({
          stage: "captcha-instance",
          ok: Boolean(instance),
        }),
    };
    const initialized = (
      initCaptcha as (this: unknown, options: unknown) => unknown
    ).call(dom.window, initOptions);
    if (
      initialized &&
      typeof (initialized as PromiseLike<unknown>).then === "function"
    ) {
      void Promise.resolve(initialized).catch((error: unknown) => fail(error));
    }
    void dragSlider(dom, signal, () => settled, context.onEvent).catch(
      (error: unknown) => {
        if (!settled) fail(error);
      },
    );
    const verified = await raceAbort(outcome, signal);
    const cookies: Record<string, string> = {
      ...context.responseCookies,
    };
    for (const [name, value] of cookiePairs(dom.window.document.cookie)) {
      cookies[name] = value;
    }
    const params: NonNullable<AliyunWafSolution["params"]> = {
      u_atoken: info.token,
      u_asig: verified.certifyId,
    };
    if (info.refer) params.u_aref = info.refer;
    if (
      info.supportRefererRepair === "1" &&
      dom.window.document.referrer
    ) {
      params.alichlgref = dom.window.document.referrer;
    }
    context.onEvent?.({
      stage: "verified",
      certifyId: verified.certifyId,
      ...(verified.verifyCode === undefined
        ? {}
        : { verifyCode: verified.verifyCode }),
      cookies: Object.keys(cookies),
    });
    return { kind: "captcha", cookies, params };
  } finally {
    // Stop drag timers and pending XHR callbacks before closing the DOM.
    if (!linked.controller.signal.aborted) {
      linked.controller.abort(new Error("WAF verification finished"));
    }
    linked.dispose();
    await dom?.close();
    releaseSlot?.();
  }
}

async function solveAndReplay(params: {
  fetchImpl: WafFetch;
  originState: OriginWafState;
  url: URL;
  baseInit: WafRequestInit;
  snapshot: { replayable: boolean; value?: BodyInit };
  challenge: AliyunWafChallenge;
  challengeCookies: Map<string, string>;
  options: AliyunWafOptions;
}): Promise<SolveReplayResult> {
  const {
    fetchImpl,
    originState: state,
    url,
    baseInit,
    snapshot,
    challenge,
    challengeCookies,
    options,
  } = params;
  cacheCookies(state, challengeCookies);
  const solver = options.solver ?? solveAliyunWaf;
  const solution = await solver({
    url: url.href,
    challenge,
    responseCookies: Object.fromEntries(challengeCookies),
    ...(options.proxy === undefined ? {} : { proxy: options.proxy }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(baseInit.signal ? { signal: baseInit.signal } : {}),
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
    ...(options.onEvent === undefined
      ? {}
      : { onEvent: options.onEvent }),
  });
  if (
    !solution ||
    typeof solution !== "object" ||
    !solution.cookies
  ) {
    throw new Error("invalid WAF solver result");
  }
  cacheCookies(state, Object.entries(solution.cookies));
  const replayUrl = applyAliyunWafParams(url, solution);
  let replayInit: WafRequestInit = { ...baseInit };
  if (snapshot.value !== undefined) replayInit.body = snapshot.value;
  replayInit = withCookies(replayInit, challengeCookies);
  replayInit = withCookies(replayInit, Object.entries(solution.cookies));
  replayInit = withCookies(replayInit, state.cookies);
  if (
    replayInit.body == null &&
    solution.kind === "captcha" &&
    challenge.kind === "captcha" &&
    challenge.requestInfo.type === "POST" &&
    challenge.requestInfo.data
  ) {
    const decoded = Buffer.from(
      challenge.requestInfo.data,
      "base64",
    ).toString("utf8");
    const headers = new Headers(replayInit.headers);
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/x-www-form-urlencoded");
    }
    replayInit = { ...replayInit, headers, body: decoded };
  }
  options.onEvent?.({
    stage: "replay",
    url: replayUrl.href,
    ...(solution.params?.u_asig === undefined
      ? {}
      : { certifyId: solution.params.u_asig }),
  });
  const response = await fetchImpl(replayUrl, replayInit);
  cacheCookies(state, parseResponseCookies(response.headers));
  return { response, solution, replayUrl, replayInit };
}

/** Wrap a fetch implementation with generic Aliyun WAF detection and solving. */
export async function withAliyunWaf(
  input: RequestInfo | URL,
  init?: WafRequestInit,
  options: AliyunWafOptions = {},
): Promise<Response> {
  const fetchImpl = (options.fetchImpl ?? globalThis.fetch) as WafFetch;
  const state = options.state ?? sharedWafState;
  const maxAttempts = options.maxAttempts ?? 3;
  const normalized = await normalizeRequest(input, init);
  if (!normalized) return fetchImpl(input, init);
  const { url, init: baseInit } = normalized;
  const snapshot = snapshotBody(baseInit.body);
  const origin = originState(state, url.origin);
  let currentUrl = url;
  let currentInit = withCookies(baseInit, origin.cookies);
  let lastResponse: Response | undefined;
  for (let round = 0; round < maxAttempts; round++) {
    const response = await fetchImpl(currentUrl, currentInit);
    if (!isHtmlResponse(response)) {
      if (round > 0) cacheCookies(origin, parseResponseCookies(response.headers));
      return response;
    }
    const html = await readHtmlChallenge(
      response,
      ALIYUN_WAF_MAX_CHALLENGE_BYTES,
    );
    const challenge = html === null ? null : parseAliyunWafChallenge(html);
    if (!challenge) {
      if (round > 0) cacheCookies(origin, parseResponseCookies(response.headers));
      return response;
    }
    lastResponse = response;
    if (!snapshot.replayable) return response;
    options.onEvent?.({
      stage: "challenge",
      url: currentUrl.href,
      kind: challenge.kind,
      attempt: round + 1,
    });
    const challengeCookies = parseResponseCookies(response.headers);
    const existing = origin.inflight;
    if (existing) {
      options.onEvent?.({ stage: "wait", url: currentUrl.href });
      try {
        await raceAbort(existing, baseInit.signal ?? undefined);
      } catch {
        // Waiting failed or was aborted; retry from the original request.
      }
      currentUrl = url;
      currentInit = withCookies(baseInit, origin.cookies);
      continue;
    }
    const task = solveAndReplay({
      fetchImpl,
      originState: origin,
      url,
      baseInit,
      snapshot,
      challenge,
      challengeCookies,
      options,
    });
    origin.inflight = task;
    let result: SolveReplayResult;
    try {
      result = await task;
    } catch (error) {
      options.onEvent?.({
        stage: "solve-failed",
        url: url.href,
        message: errorMessage(error),
      });
      currentUrl = url;
      currentInit = withCookies(baseInit, origin.cookies);
      continue;
    } finally {
      if (origin.inflight === task) origin.inflight = undefined;
    }
    if (!isHtmlResponse(result.response)) return result.response;
    const replayHtml = await readHtmlChallenge(
      result.response,
      ALIYUN_WAF_MAX_CHALLENGE_BYTES,
    );
    if (replayHtml === null || !parseAliyunWafChallenge(replayHtml)) {
      return result.response;
    }
    options.onEvent?.({
      stage: "replay-challenged",
      url: result.replayUrl.href,
    });
    lastResponse = result.response;
    currentUrl = url;
    currentInit = withCookies(baseInit, origin.cookies);
  }
  if (lastResponse) return lastResponse;
  return fetchImpl(currentUrl, currentInit);
}

/** Create a reusable fetch wrapper configured with Aliyun WAF handling. */
export function createAliyunWafFetch(
  options: Omit<AliyunWafOptions, "fetchImpl" | "state"> & {
    /** Optional state container reused across calls. */
    state?: AliyunWafState;
  } = {},
): WafFetch {
  const state = options.state ?? createAliyunWafState();
  return (input, init) => withAliyunWaf(input, init, { ...options, state });
}
