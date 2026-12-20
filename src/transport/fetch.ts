import { BackendUnavailableError } from "../errors";
import type { FetchLike, FetchResponse, ReplayableBody, Transport } from "../types";

/** Convert a replayable body into a typed fetch BodyInit. */
function toBodyInit(body: ReplayableBody): BodyInit {
  if (ArrayBuffer.isView(body)) {
    if (body.buffer instanceof ArrayBuffer) {
      return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    }
    const copy = new Uint8Array(body.byteLength);
    copy.set(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
    return copy;
  }
  return body;
}

/** Create a transport backed by the runtime fetch or an injected fetch function. */
export function createFetchTransport(fetchImpl?: FetchLike): Transport {
  let resolved: FetchLike;
  if (fetchImpl !== undefined) {
    resolved = fetchImpl;
  } else {
    if (typeof globalThis.fetch !== "function") {
      throw new BackendUnavailableError(
        "Global fetch is unavailable in this runtime. Pass a fetch implementation to createFetchTransport or provide a custom transport.",
      );
    }
    const boundFetch = globalThis.fetch.bind(globalThis);
    resolved = (input, init) => {
      // DOM Response structurally satisfies FetchResponse in supporting runtimes.
      const response = boundFetch(input, init) as unknown as Promise<FetchResponse>;
      return response;
    };
  }

  return {
    name: "fetch",
    async fetch(request): Promise<FetchResponse> {
      const headers = new Headers([...request.headers]);
      const init: RequestInit = {
        method: request.method,
        headers,
      };
      if (request.body !== undefined) {
        init.body = toBodyInit(request.body);
      }
      if (request.signal !== undefined) init.signal = request.signal;
      if (request.redirect !== undefined) init.redirect = request.redirect;
      return resolved(request.url, init);
    },
  };
}
