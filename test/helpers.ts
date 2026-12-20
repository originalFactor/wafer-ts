import { readFileSync } from "node:fs";
import type {
  FetchLike,
  FetchResponse,
  WaferResponse,
  WaferResponseMeta,
} from "../src/index";
import { wrapResponse } from "../src/response";

/** One request observed by a mock fetch implementation. */
export interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: unknown;
  readonly signal: AbortSignal | undefined;
  readonly redirect: RequestRedirect | undefined;
}

/** Build a Response with optional separate Set-Cookie headers. */
export function makeResponse(
  options: {
    status?: number;
    body?: string | null;
    headers?: Record<string, string>;
    setCookies?: string[];
  } = {},
): Response {
  const headers = new Headers(options.headers ?? {});
  if (!headers.has("content-type")) {
    headers.set("content-type", "text/html; charset=utf-8");
  }
  for (const cookie of options.setCookies ?? []) {
    headers.append("set-cookie", cookie);
  }
  const body = options.body === undefined ? "" : options.body;
  return new Response(body, { status: options.status ?? 200, headers });
}

/** Boundary cast from DOM Response to the transport FetchResponse contract. */
export function asFetchResponse(response: Response): FetchResponse {
  const typed = response as unknown as FetchResponse;
  return typed;
}

/** Create a fetch function that records requests and delegates to a handler. */
export function createMockFetch(
  handler: (
    request: RecordedRequest,
    index: number,
  ) => Response | FetchResponse | Promise<Response | FetchResponse>,
): { fetch: FetchLike; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fetch: FetchLike = async (input, init) => {
    const headers = new Headers(init?.headers);
    const request: RecordedRequest = {
      url: input instanceof URL ? input.toString() : input,
      method: init?.method ?? "GET",
      headers,
      body: init?.body,
      signal: init?.signal ?? undefined,
      redirect: init?.redirect ?? undefined,
    };
    requests.push(request);
    const result = await handler(request, requests.length - 1);
    if (result instanceof Response) return asFetchResponse(result);
    return result;
  };
  return { fetch, requests };
}

/** Read one test fixture as UTF-8 text. */
export function readFixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

/** Capture the rejection value of a promise. */
export function captureError(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("Expected promise to reject");
    },
    (error: unknown) => error,
  );
}

/** Construct a wrapped WaferResponse from a synthetic body. */
export function fakeWaferResponse(
  body: string,
  options: {
    status?: number;
    url?: string;
    headers?: Record<string, string>;
    meta?: WaferResponseMeta;
  } = {},
): WaferResponse {
  const inner = asFetchResponse(
    makeResponse({
      status: options.status ?? 200,
      body,
      ...(options.headers !== undefined ? { headers: options.headers } : {}),
    }),
  );
  const meta: WaferResponseMeta = options.meta ?? {
    initialChallenge: null,
    challenge: null,
    solver: null,
    replayed: false,
    retries: 0,
  };
  return wrapResponse(inner, meta, options.url ?? "https://example.com/");
}
