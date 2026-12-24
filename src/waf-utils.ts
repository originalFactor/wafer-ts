import { collectSetCookies } from "./headers";
import type { CookieJar } from "./cookies";
import type { ReplayableBody } from "./types";

const MAX_REPLAY_BODY_BYTES = 64 * 1024 * 1024;

/** Request init accepted by the generic WAF fetch wrapper. */
export type WafFetchInit = RequestInit & {
  /** Protocol override accepted by host runtimes. */
  protocol?: string;
  /** TLS options accepted by host runtimes. */
  tls?: { rejectUnauthorized?: boolean };
};

/** Fetch-compatible function used by withWaf. */
export type WafFetchHandler = (
  input: RequestInfo | URL,
  init?: WafFetchInit,
) => Response | Promise<Response>;

/** Replayable request body snapshot. */
export interface BodySnapshot {
  /** Whether the body can be sent again on replay. */
  readonly replayable: boolean;
  /** Stored body value when replayable and present. */
  readonly value?: ReplayableBody;
}

/** Normalized request data used by fetch-level WAF wrappers. */
export interface NormalizedWafRequest {
  /** Parsed request URL. */
  readonly url: URL;
  /** Canonical request init with merged headers and replayable body. */
  readonly init: WafFetchInit;
  /** Replay snapshot for the request body. */
  readonly snapshot: BodySnapshot;
  /** Original request used when its body cannot be normalized for replay. */
  readonly passthrough?: RequestInfo | URL;
}

/** Snapshot a request body that may be sent again after a challenge solve. */
export function snapshotBody(body: unknown): BodySnapshot {
  if (body === undefined || body === null) return { replayable: true };
  if (typeof body === "string") return { replayable: true, value: body };
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    return { replayable: true, value: new URLSearchParams(body) };
  }
  if (body instanceof ArrayBuffer) {
    return { replayable: true, value: body };
  }
  if (ArrayBuffer.isView(body)) {
    const view = body as ArrayBufferView;
    return {
      replayable: true,
      value: new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
    };
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    return { replayable: true, value: body };
  }
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    return { replayable: true, value: body };
  }
  return { replayable: false };
}

async function readStreamBytes(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array | null> {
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
        void reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    oversized = true;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors after cancellation.
    }
  }
  if (oversized) return null;
  if (!chunks.length) return new Uint8Array(0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

/** Normalize a fetch request without consuming its original body. */
export async function normalizeWafRequest(
  input: RequestInfo | URL,
  init?: WafFetchInit,
): Promise<NormalizedWafRequest | null> {
  if (typeof Request !== "undefined" && input instanceof Request) {
    let url: URL;
    try {
      url = new URL(input.url);
    } catch {
      return null;
    }
    const method = (init?.method ?? input.method).toUpperCase();
    const headers = init?.headers !== undefined ? init.headers : input.headers;
    const normalizedInit: WafFetchInit = {
      ...init,
      method,
      headers,
      redirect: init?.redirect ?? input.redirect,
      signal: init?.signal ?? input.signal,
    };
    if (init?.body !== undefined) {
      const snapshot = snapshotBody(init.body);
      if (!snapshot.replayable) {
        return {
          url,
          init: normalizedInit,
          snapshot,
          passthrough: input,
        };
      }
      if (snapshot.value !== undefined) normalizedInit.body = snapshot.value as BodyInit;
      else delete normalizedInit.body;
      return { url, init: normalizedInit, snapshot };
    }
    if (method === "GET" || method === "HEAD" || input.body === null) {
      delete normalizedInit.body;
      return { url, init: normalizedInit, snapshot: { replayable: true } };
    }
    const clonedBody = input.clone().body;
    if (!clonedBody) {
      delete normalizedInit.body;
      return { url, init: normalizedInit, snapshot: { replayable: true } };
    }
    const body = await readStreamBytes(clonedBody, MAX_REPLAY_BODY_BYTES);
    if (body === null) {
      return {
        url,
        init: normalizedInit,
        snapshot: { replayable: false },
        passthrough: input,
      };
    }
    const value = body.byteLength ? body : undefined;
    if (value !== undefined) normalizedInit.body = value as BodyInit;
    else delete normalizedInit.body;
    return { url, init: normalizedInit, snapshot: { replayable: true, ...(value !== undefined ? { value } : {}) } };
  }

  let url: URL;
  try {
    url = new URL(String(input));
  } catch {
    return null;
  }
  const normalizedInit: WafFetchInit = { ...init };
  const snapshot = snapshotBody(init?.body);
  if (snapshot.replayable && snapshot.value !== undefined) normalizedInit.body = snapshot.value as BodyInit;
  else if (snapshot.replayable) delete normalizedInit.body;
  return { url, init: normalizedInit, snapshot };
}

/** Whether a response may carry an HTML challenge body. */
export function isHtmlResponse(response: Response): boolean {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.trim()) return true;
  return /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType);
}

async function readStreamText(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<string | null> {
  const bytes = await readStreamBytes(stream, maxBytes);
  if (bytes === null) return null;
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/** Read a capped HTML challenge body from a response clone. */
export async function readHtmlPrefix(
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
  if (!clone.body) {
    try {
      const text = await clone.text();
      return text.length > maxBytes ? null : text;
    } catch {
      return null;
    }
  }
  return readStreamText(clone.body, maxBytes);
}

/** Store response Set-Cookie values matching an optional name filter. */
export function storeResponseCookies(
  jar: CookieJar,
  response: Response,
  url: string,
  nameFilter?: RegExp,
): void {
  for (const setCookie of collectSetCookies(response.headers)) {
    const name = /^\s*([^=;\s]+)\s*=/.exec(setCookie)?.[1];
    if (!name) continue;
    if (nameFilter && !nameFilter.test(name)) continue;
    jar.setCookie(setCookie, url);
  }
}

/** Reject with the signal reason while a shared task is still running. */
export function raceAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new Error("Request aborted"),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Request aborted"),
      );
    };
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
