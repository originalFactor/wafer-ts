import { WaferError } from "../errors";
import { isRecord } from "../guards";
import type { FetchResponse, ResponseHeaders } from "../types";

function invalidResponse(backend: string, detail: string): WaferError {
  return new WaferError(`${backend} returned an invalid response: ${detail}`, {
    code: "ERR_BACKEND_RESPONSE",
  });
}

function normalizeHeaders(raw: unknown, backend: string): ResponseHeaders {
  if (!isRecord(raw)) {
    throw invalidResponse(backend, "headers is not an object");
  }
  const getRaw = raw["get"];
  const hasRaw = raw["has"];
  const forEachRaw = raw["forEach"];
  const entriesRaw = raw["entries"];
  if (
    typeof getRaw !== "function" ||
    typeof hasRaw !== "function" ||
    typeof forEachRaw !== "function" ||
    typeof entriesRaw !== "function"
  ) {
    throw invalidResponse(backend, "headers does not implement ResponseHeaders");
  }
  const getSetCookieRaw = raw["getSetCookie"];
  const headers: ResponseHeaders = {
    get(name: string): string | null {
      const value: unknown = getRaw.call(raw, name);
      return typeof value === "string" ? value : null;
    },
    has(name: string): boolean {
      const value: unknown = hasRaw.call(raw, name);
      return value === true;
    },
    forEach(cb: (value: string, key: string) => void): void {
      forEachRaw.call(raw, cb);
    },
    entries(): IterableIterator<[string, string]> {
      const iterator: unknown = entriesRaw.call(raw);
      const typed = iterator as IterableIterator<[string, string]>;
      return typed;
    },
  };
  if (typeof getSetCookieRaw === "function") {
    headers.getSetCookie = (): string[] => {
      const values: unknown = getSetCookieRaw.call(raw);
      if (!Array.isArray(values)) return [];
      return values.filter((value): value is string => typeof value === "string");
    };
  }
  return headers;
}

function asBodyStream(value: unknown): ReadableStream<Uint8Array> | null {
  if (value === null || value === undefined) return null;
  if (isRecord(value) && typeof value["getReader"] === "function") {
    const stream = value as unknown as ReadableStream<Uint8Array>;
    return stream;
  }
  return null;
}

function toArrayBuffer(value: unknown, backend: string): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    const copy = new Uint8Array(value.byteLength);
    copy.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    return copy.buffer;
  }
  throw invalidResponse(backend, "arrayBuffer() did not return binary data");
}

function toUint8Array(value: unknown, backend: string): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  throw invalidResponse(backend, "bytes() did not return binary data");
}

/**
 * Validate a backend response object and expose it as wafer's FetchResponse.
 * Keeps clone/text/json/arrayBuffer/bytes bound to the backend response.
 */
export function normalizeBackendResponse(
  raw: unknown,
  backend: string,
): FetchResponse {
  if (!isRecord(raw)) {
    throw invalidResponse(backend, "response is not an object");
  }
  const statusRaw = raw["status"];
  if (typeof statusRaw !== "number") {
    throw invalidResponse(backend, "status is not a number");
  }
  const status = statusRaw;
  const statusTextRaw = raw["statusText"];
  const statusText = typeof statusTextRaw === "string" ? statusTextRaw : "";
  const okRaw = raw["ok"];
  const ok =
    typeof okRaw === "boolean" ? okRaw : status >= 200 && status < 300;
  const urlRaw = raw["url"];
  const url = typeof urlRaw === "string" ? urlRaw : "";
  const headers = normalizeHeaders(raw["headers"], backend);
  const body = asBodyStream(raw["body"]);

  const textRaw = raw["text"];
  const jsonRaw = raw["json"];
  const arrayBufferRaw = raw["arrayBuffer"];
  const cloneRaw = raw["clone"];
  if (
    typeof textRaw !== "function" ||
    typeof jsonRaw !== "function" ||
    typeof arrayBufferRaw !== "function" ||
    typeof cloneRaw !== "function"
  ) {
    throw invalidResponse(
      backend,
      "response must implement text(), json(), arrayBuffer() and clone()",
    );
  }

  const response: FetchResponse = {
    status,
    statusText,
    ok,
    url,
    headers,
    body,
    async text(): Promise<string> {
      const value: unknown = await textRaw.call(raw);
      return typeof value === "string" ? value : String(value);
    },
    async json(): Promise<unknown> {
      const value: unknown = await jsonRaw.call(raw);
      return value;
    },
    async arrayBuffer(): Promise<ArrayBuffer> {
      const value: unknown = await arrayBufferRaw.call(raw);
      return toArrayBuffer(value, backend);
    },
    clone(): FetchResponse {
      const cloned: unknown = cloneRaw.call(raw);
      return normalizeBackendResponse(cloned, backend);
    },
  };

  const bytesRaw = raw["bytes"];
  if (typeof bytesRaw === "function") {
    response.bytes = async (): Promise<Uint8Array> => {
      const value: unknown = await bytesRaw.call(raw);
      return toUint8Array(value, backend);
    };
  }

  return response;
}
