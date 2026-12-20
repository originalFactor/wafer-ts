import type {
  FetchResponse,
  ResponseHeaders,
  WaferResponse,
  WaferResponseMeta,
} from "./types";

/** Internal WaferResponse implementation wrapping a transport response. */
export class WaferResponseImpl implements WaferResponse {
  readonly wafer: WaferResponseMeta;
  private readonly inner: FetchResponse;
  private readonly effectiveUrl: string;

  constructor(inner: FetchResponse, meta: WaferResponseMeta, effectiveUrl: string) {
    this.inner = inner;
    this.effectiveUrl = effectiveUrl;
    this.wafer = meta;
  }

  get status(): number {
    return this.inner.status;
  }

  get statusText(): string {
    return this.inner.statusText;
  }

  get ok(): boolean {
    return this.inner.ok;
  }

  get url(): string {
    return this.inner.url || this.effectiveUrl;
  }

  get headers(): ResponseHeaders {
    return this.inner.headers;
  }

  get body(): ReadableStream<Uint8Array> | null {
    return this.inner.body;
  }

  text(): Promise<string> {
    return this.inner.text();
  }

  async json<T = unknown>(): Promise<T> {
    const value = await this.inner.json();
    return value as T;
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    return this.inner.arrayBuffer();
  }

  async bytes(): Promise<Uint8Array> {
    if (typeof this.inner.bytes === "function") {
      return this.inner.bytes();
    }
    return new Uint8Array(await this.inner.arrayBuffer());
  }

  clone(): WaferResponse {
    return new WaferResponseImpl(this.inner.clone(), this.wafer, this.effectiveUrl);
  }
}

/** Wrap a transport response with pipeline metadata and URL fallback. */
export function wrapResponse(
  inner: FetchResponse,
  meta: WaferResponseMeta,
  effectiveUrl: string,
): WaferResponse {
  return new WaferResponseImpl(inner, meta, effectiveUrl);
}
