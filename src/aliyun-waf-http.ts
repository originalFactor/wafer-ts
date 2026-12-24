import {
  Agent as HttpAgent,
  request as httpRequest,
  type ClientRequest,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import {
  brotliDecompressSync,
  gunzipSync,
  inflateRawSync,
  inflateSync,
} from "node:zlib";
import {
  createWafBrowserUserAgent,
  wafBrowserChromeMajor,
  wafBrowserChromeVersion,
} from "./waf-user-agent";

export {
  createWafBrowserUserAgent,
  wafBrowserChromeMajor,
  wafBrowserChromeVersion,
} from "./waf-user-agent";

const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** Low-level response returned by the WAF script HTTP helper. */
export interface WafHttpResponse {
  /** HTTP status code. */
  status: number;
  /** HTTP reason phrase. */
  statusText: string;
  /** Response headers. */
  headers: Headers;
  /** Complete response body bytes. */
  body: Buffer;
  /** Effective response URL. */
  url: string;
}

/** Options accepted by requestWafHttp. */
export interface WafHttpRequestOptions {
  /** HTTP method, default "GET". */
  method?: string;
  /** Request headers. */
  headers?: Record<string, string>;
  /** Request body. */
  body?: string | Buffer | Uint8Array | null;
  /** Explicit proxy URL, or null to disable proxy use. */
  proxy?: string | null;
  /** Caller abort signal. */
  signal?: AbortSignal;
  /** Total request timeout in milliseconds. */
  timeoutMs?: number;
  /** Maximum redirects to follow, default 5. */
  maxRedirects?: number;
  /** Environment map used for proxy discovery, default process.env. */
  env?: Record<string, string | undefined>;
  /** Whether TLS certificate validation is enabled, default true. */
  rejectUnauthorized?: boolean;
  /** Maximum accepted response bytes, default 8 MiB. */
  maxResponseBytes?: number;
}

/** Function signature used by the WAF solver for auxiliary HTTP requests. */
export type WafHttpRequest = (
  url: string,
  options?: WafHttpRequestOptions,
) => Promise<WafHttpResponse>;

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";

function envValue(env: Record<string, string | undefined>, name: string) {
  return env[name] ?? env[name.toLowerCase()];
}

function noProxyMatch(target: URL, raw: string | undefined): boolean {
  if (!raw) return false;
  const port =
    target.port || (target.protocol === "https:" ? "443" : "80");
  const host = target.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  for (const entry of raw.split(/[\s,]+/).filter(Boolean)) {
    if (entry === "*") return true;
    const [name, entryPort] = entry
      .toLowerCase()
      .replace(/^\*?\./, ".")
      .split(/:(?=\d+$)/);
    if (entryPort && entryPort !== port) continue;
    const bare = (name ?? "").replace(/^\./, "");
    if (bare && (host === bare || host.endsWith(`.${bare}`))) return true;
  }
  return false;
}

function proxyFor(
  target: URL,
  env: Record<string, string | undefined>,
): URL | undefined {
  if (noProxyMatch(target, envValue(env, "NO_PROXY"))) return undefined;
  const secure = target.protocol === "https:";
  const raw =
    secure
      ? envValue(env, "HTTPS_PROXY") ?? envValue(env, "HTTP_PROXY")
      : envValue(env, "HTTP_PROXY");
  if (!raw) return undefined;
  const proxy = new URL(raw.includes("://") ? raw : `http://${raw}`);
  if (proxy.protocol !== "http:" && proxy.protocol !== "https:") {
    throw new Error("WAF requests do not support this proxy protocol");
  }
  return proxy;
}

function resolveProxy(
  target: URL,
  explicit: string | null | undefined,
  env: Record<string, string | undefined>,
): URL | undefined {
  if (explicit === null) return undefined;
  if (explicit !== undefined) {
    const raw = explicit.trim();
    if (!raw) return undefined;
    const proxy = new URL(raw.includes("://") ? raw : `http://${raw}`);
    if (proxy.protocol !== "http:" && proxy.protocol !== "https:") {
      throw new Error("WAF requests do not support this proxy protocol");
    }
    return proxy;
  }
  const configured = proxyFor(target, env);
  if (configured) return configured;
  const all = envValue(env, "ALL_PROXY");
  if (!all) return undefined;
  return proxyFor(target, {
    HTTPS_PROXY: all,
    HTTP_PROXY: all,
    NO_PROXY: envValue(env, "NO_PROXY"),
  });
}

function proxyAuthorization(proxy: URL): string | undefined {
  if (!proxy.username && !proxy.password) return undefined;
  const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  return `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`;
}

function hasHeader(headers: Record<string, string>, name: string) {
  const lowered = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lowered);
}

function requestHeaders(
  options: WafHttpRequestOptions,
  body: Buffer | undefined,
) {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    headers[key] = value;
  }
  if (!hasHeader(headers, "accept")) headers["Accept"] = "*/*";
  if (!hasHeader(headers, "accept-encoding")) {
    headers["Accept-Encoding"] = "identity";
  }
  if (!hasHeader(headers, "user-agent")) {
    headers["User-Agent"] = createWafBrowserUserAgent();
  }
  if (!isBun && !hasHeader(headers, "connection")) {
    headers["Connection"] = "close";
  }
  if (body && body.length && !hasHeader(headers, "content-length")) {
    headers["Content-Length"] = String(body.length);
  }
  return headers;
}

function decompress(
  body: Buffer,
  encoding: string | null,
  maxBytes: number,
): Buffer {
  if (!encoding) return body;
  const encodings = encoding
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .reverse();
  let output = body;
  const opts = { maxOutputLength: Math.max(1, maxBytes) };
  for (const item of encodings) {
    if (item === "identity" || item === "none") continue;
    if (item === "gzip" || item === "x-gzip") output = gunzipSync(output, opts);
    else if (item === "br") output = brotliDecompressSync(output, opts);
    else if (item === "deflate") {
      try {
        output = inflateSync(output, opts);
      } catch {
        output = inflateRawSync(output, opts);
      }
    } else return output;
    if (output.length > maxBytes) {
      throw new Error(`WAF response exceeds ${maxBytes} bytes`);
    }
  }
  return output;
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("WAF request aborted");
}

function createOperationSignal(
  caller: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const onCallerAbort = (): void => {
    if (!controller.signal.aborted) controller.abort(abortReason(caller!));
  };
  if (caller) {
    if (caller.aborted) {
      controller.abort(abortReason(caller));
    } else {
      caller.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (!controller.signal.aborted) {
    timer = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort(new Error("WAF request timed out"));
      }
    }, timeoutMs);
  }
  return {
    signal: controller.signal,
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      caller?.removeEventListener("abort", onCallerAbort);
    },
  };
}

function collectNodeResponse(
  request: ClientRequest,
  url: string,
  signal: AbortSignal,
  release: () => void,
  maxBytes: number,
): Promise<WafHttpResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      release();
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    const onAbort = () => {
      const reason = abortReason(signal);
      request.destroy(reason);
      fail(reason);
    };
    request.once("error", fail);
    request.once("response", (response) => {
      const chunks: Buffer[] = [];
      let total = 0;
      response.on("data", (chunk: Buffer) => {
        if (settled) return;
        total += chunk.byteLength;
        if (total > maxBytes) {
          request.destroy();
          response.destroy();
          fail(new Error(`WAF response exceeds ${maxBytes} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      response.once("error", fail);
      response.once("aborted", () => fail(new Error("WAF response aborted")));
      response.once("end", () => {
        if (settled) return;
        settled = true;
        cleanup();
        release();
        try {
          const headers = new Headers();
          for (let index = 0; index < response.rawHeaders.length; index += 2) {
            headers.append(
              response.rawHeaders[index] ?? "",
              response.rawHeaders[index + 1] ?? "",
            );
          }
          const raw = Buffer.concat(chunks, total);
          const body = decompress(
            raw,
            headers.get("content-encoding"),
            maxBytes,
          );
          resolve({
            status: response.statusCode ?? 0,
            statusText: response.statusMessage ?? "",
            headers,
            body,
            url,
          });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

async function connectTunnel(
  proxy: URL,
  target: URL,
  signal: AbortSignal,
  rejectUnauthorized: boolean,
): Promise<TLSSocket> {
  const targetPort = target.port || "443";
  const authority = `${target.hostname}:${targetPort}`;
  const headers: Record<string, string> = { Host: authority };
  const authorization = proxyAuthorization(proxy);
  if (authorization) headers["Proxy-Authorization"] = authorization;
  const proxyPort = Number(
    proxy.port || (proxy.protocol === "https:" ? 443 : 80),
  );
  const proxyHost = proxy.hostname.replace(/^\[|\]$/g, "");
  const request =
    proxy.protocol === "https:"
      ? httpsRequest({
          hostname: proxyHost,
          port: proxyPort,
          method: "CONNECT",
          path: authority,
          headers,
          agent: false,
          rejectUnauthorized,
        })
      : httpRequest({
          hostname: proxyHost,
          port: proxyPort,
          method: "CONNECT",
          path: authority,
          headers,
          agent: false,
        });
  return new Promise<TLSSocket>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      request.destroy();
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    const onAbort = () => fail(abortReason(signal));
    request.once("error", fail);
    request.once("connect", (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        fail(new Error(`proxy CONNECT returned HTTP ${response.statusCode}`));
        return;
      }
      cleanup();
      const hostname = target.hostname.replace(/^\[|\]$/g, "");
      const tlsSocket = tlsConnect({
        socket,
        servername: hostname,
        rejectUnauthorized,
        ALPNProtocols: ["http/1.1"],
      });
      const onError = (error: Error) => {
        tlsSocket.destroy();
        fail(error);
      };
      tlsSocket.once("error", onError);
      tlsSocket.once("secureConnect", () => {
        tlsSocket.removeListener("error", onError);
        if (settled) {
          tlsSocket.destroy();
          return;
        }
        settled = true;
        resolve(tlsSocket);
      });
    });
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    request.end();
  });
}

function maxBytesFor(options: WafHttpRequestOptions): number {
  const value = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  return Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : DEFAULT_MAX_RESPONSE_BYTES;
}

async function nodeRequestOnce(
  url: URL,
  options: WafHttpRequestOptions,
  signal: AbortSignal,
): Promise<WafHttpResponse> {
  const method = (options.method ?? "GET").toUpperCase();
  const body =
    options.body === undefined || options.body === null
      ? undefined
      : typeof options.body === "string"
        ? Buffer.from(options.body, "utf8")
        : Buffer.from(options.body);
  const headers = requestHeaders(options, body);
  const rejectUnauthorized = options.rejectUnauthorized ?? true;
  const proxy = resolveProxy(url, options.proxy, options.env ?? process.env);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const port = url.port
    ? Number(url.port)
    : url.protocol === "https:"
      ? 443
      : 80;
  const maxBytes = maxBytesFor(options);

  if (proxy && url.protocol === "https:") {
    const tlsSocket = await connectTunnel(
      proxy,
      url,
      signal,
      rejectUnauthorized,
    );
    const agent = new HttpAgent({ keepAlive: false });
    agent.createConnection = () => tlsSocket;
    const request = httpRequest({
      hostname,
      port,
      path: url.pathname + url.search,
      method,
      headers,
      agent,
    });
    const result = collectNodeResponse(
      request,
      url.href,
      signal,
      () => {
        agent.destroy();
        tlsSocket.destroy();
      },
      maxBytes,
    );
    if (body?.length) request.end(body);
    else request.end();
    return result;
  }

  if (proxy) {
    const proxyHeaders: Record<string, string> = {
      ...headers,
      Host: url.host,
    };
    const authorization = proxyAuthorization(proxy);
    if (authorization) {
      proxyHeaders["Proxy-Authorization"] = authorization;
    }
    const proxyPort = Number(
      proxy.port || (proxy.protocol === "https:" ? 443 : 80),
    );
    const proxyHost = proxy.hostname.replace(/^\[|\]$/g, "");
    const request =
      proxy.protocol === "https:"
        ? httpsRequest({
            hostname: proxyHost,
            port: proxyPort,
            method,
            path: url.href,
            headers: proxyHeaders,
            agent: false,
            rejectUnauthorized,
          })
        : httpRequest({
            hostname: proxyHost,
            port: proxyPort,
            method,
            path: url.href,
            headers: proxyHeaders,
            agent: false,
          });
    const result = collectNodeResponse(request, url.href, signal, () => {}, maxBytes);
    if (body?.length) request.end(body);
    else request.end();
    return result;
  }

  const request =
    url.protocol === "https:"
      ? httpsRequest({
          hostname,
          port,
          path: url.pathname + url.search,
          method,
          headers,
          agent: false,
          rejectUnauthorized,
        })
      : httpRequest({
          hostname,
          port,
          path: url.pathname + url.search,
          method,
          headers,
          agent: false,
        });
  const result = collectNodeResponse(request, url.href, signal, () => {}, maxBytes);
  if (body?.length) request.end(body);
  else request.end();
  return result;
}

async function bunRequestOnce(
  url: URL,
  options: WafHttpRequestOptions,
  signal: AbortSignal,
): Promise<WafHttpResponse> {
  const method = (options.method ?? "GET").toUpperCase();
  const body =
    options.body === undefined || options.body === null
      ? undefined
      : typeof options.body === "string"
        ? options.body
        : Buffer.from(options.body);
  const headers = requestHeaders(
    options,
    body === undefined
      ? undefined
      : typeof body === "string"
        ? Buffer.from(body)
        : body,
  );
  const proxy = resolveProxy(url, options.proxy, options.env ?? process.env);
  const init: RequestInit & { proxy?: string } = {
    method,
    headers,
    redirect: "follow",
    signal,
  };
  if (body !== undefined) init.body = body;
  if (proxy) init.proxy = proxy.href.replace(/\/$/, "");
  const response = await fetch(url.href, init);
  const maxBytes = maxBytesFor(options);
  let bytes: Buffer;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
        if (total > maxBytes) {
          void reader.cancel().catch(() => {});
          throw new Error(`WAF response exceeds ${maxBytes} bytes`);
        }
        chunks.push(part.value);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // The reader may already be released.
      }
    }
    bytes = Buffer.concat(chunks, total);
  } else {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new Error(`WAF response exceeds ${maxBytes} bytes`);
    }
    bytes = buffer;
  }
  return {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
    body: bytes,
    url: response.url || url.href,
  };
}

async function requestWithRedirects(
  url: URL,
  options: WafHttpRequestOptions,
  signal: AbortSignal,
  redirects: number,
): Promise<WafHttpResponse> {
  const response = isBun
    ? await bunRequestOnce(url, options, signal)
    : await nodeRequestOnce(url, options, signal);
  const location = response.headers.get("location");
  if (
    !location ||
    ![301, 302, 303, 307, 308].includes(response.status) ||
    redirects <= 0
  ) {
    return response;
  }
  const next = new URL(location, url);
  const method = (options.method ?? "GET").toUpperCase();
  const switchToGet =
    response.status === 303 ||
    ((response.status === 301 || response.status === 302) && method === "POST");
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    const lower = key.toLowerCase();
    if (
      switchToGet &&
      [
        "content-type",
        "content-length",
        "content-encoding",
        "transfer-encoding",
      ].includes(lower)
    ) {
      continue;
    }
    if (
      next.origin !== url.origin &&
      ["authorization", "cookie", "proxy-authorization"].includes(lower)
    ) {
      continue;
    }
    headers[key] = value;
  }
  const nextOptions: WafHttpRequestOptions = {
    ...options,
    method: switchToGet ? "GET" : method,
    headers,
    maxRedirects: redirects - 1,
  };
  if (switchToGet) nextOptions.body = null;
  return requestWithRedirects(next, nextOptions, signal, redirects - 1);
}

/** Perform one HTTP(S) request for auxiliary WAF script and verification calls. */
export async function requestWafHttp(
  url: string,
  options: WafHttpRequestOptions = {},
): Promise<WafHttpResponse> {
  const target = new URL(url);
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error("WAF requests only support HTTP(S)");
  }
  const operation = createOperationSignal(options.signal, options.timeoutMs ?? 30_000);
  try {
    operation.signal.throwIfAborted();
    return await requestWithRedirects(
      target,
      options,
      operation.signal,
      options.maxRedirects ?? 5,
    );
  } finally {
    operation.dispose();
  }
}

/** Create a fetch-compatible wrapper over requestWafHttp. */
export function createWafFetch(
  options: Omit<
    WafHttpRequestOptions,
    "method" | "headers" | "body" | "signal"
  > = {},
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const body = request.body
      ? Buffer.from(await request.arrayBuffer())
      : undefined;
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      if (key !== "host" && key !== "connection" && key !== "content-length") {
        headers[key] = value;
      }
    });
    const requestOptions: WafHttpRequestOptions = {
      ...options,
      method: request.method,
      headers,
      signal: request.signal,
    };
    if (body !== undefined) requestOptions.body = body;
    const result = await requestWafHttp(request.url, requestOptions);
    const empty =
      result.body.length === 0 ||
      result.status === 204 ||
      result.status === 205 ||
      result.status === 304;
    const response = new Response(
      empty ? null : new Uint8Array(result.body),
      {
        status: result.status,
        statusText: result.statusText,
        headers: result.headers,
      },
    );
    Object.defineProperty(response, "url", { value: result.url });
    return response;
  }) as typeof fetch;
}
