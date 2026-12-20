import type { FetchResponse, ResponseHeaders } from "./types";

/** Decoded body prefix and truncation state. */
export interface BodyPrefix {
  /** Decoded text prefix, at most detectBytes bytes of input. */
  readonly text: string;
  /** Whether more bytes exist beyond the cap. */
  readonly truncated: boolean;
}

/** Extract a charset label from a Content-Type header when present. */
export function parseCharset(contentType: string | null): string | null {
  if (!contentType) return null;
  const match = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
  const value = match?.[1]?.trim();
  return value ? value : null;
}

/** Decode bytes with the requested charset, falling back to non-fatal UTF-8. */
export function decodeBytes(bytes: Uint8Array, contentType: string | null): string {
  const charset = parseCharset(contentType);
  if (charset) {
    try {
      return new TextDecoder(charset, { fatal: false }).decode(bytes);
    } catch {
      // An unknown charset label falls back to UTF-8 below.
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/** Concatenate byte chunks into one Uint8Array. */
function joinChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

/**
 * Read at most maxBytes from a response clone without consuming the original.
 * Uses the body stream when available, otherwise clone.text().
 */
export async function readBodyPrefix(
  response: Pick<FetchResponse, "clone" | "headers">,
  maxBytes: number,
): Promise<BodyPrefix> {
  const clone = response.clone();
  const contentType = clone.headers.get("content-type");
  const stream = clone.body;

  if (!stream) {
    let full: string;
    try {
      full = await clone.text();
    } catch {
      full = "";
    }
    if (full.length > maxBytes) {
      return { text: full.slice(0, maxBytes), truncated: true };
    }
    return { text: full, truncated: false };
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  let done = false;

  try {
    while (total < maxBytes) {
      const step = await reader.read();
      if (step.done) {
        done = true;
        break;
      }
      const value = step.value;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        truncated = true;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }

    if (!truncated && !done && total >= maxBytes) {
      try {
        const probe = await reader.read();
        if (!probe.done && probe.value && probe.value.byteLength > 0) {
          truncated = true;
        }
      } catch {
        truncated = true;
      }
    }
  } finally {
    try {
      // Do not await cancel: cancelling one tee branch waits for the original
      // branch to be consumed, which would block returning the response.
      void reader.cancel().catch(() => {});
    } catch {
      // The stream may already be closed or cancelled.
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release errors after cancellation.
    }
  }

  const bytes = joinChunks(chunks, total);
  return { text: decodeBytes(bytes, contentType), truncated };
}

/** Return an empty prefix for bodyless responses. */
export function emptyPrefix(): BodyPrefix {
  return { text: "", truncated: false };
}

/** Helper for callers that need to pass headers without cloning. */
export type HeadersSource = Pick<ResponseHeaders, "get">;
