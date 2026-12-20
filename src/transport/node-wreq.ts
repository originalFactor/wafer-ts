import { BackendUnavailableError } from "../errors";
import { isRecord } from "../guards";
import type { FetchResponse, Transport } from "../types";
import { normalizeBackendResponse } from "./normalize";

/** Options for the lazy node-wreq transport. */
export interface NodeWreqTransportOptions {
  /** node-wreq browser profile such as "chrome_149"; omitted uses its default. */
  browser?: string;
  /** Proxy URL, or false to disable proxy use. */
  proxy?: string | false;
}

interface NodeWreqClient {
  fetch(url: string, init: Record<string, unknown>): Promise<unknown>;
  close?(): void | Promise<void>;
}

type NodeWreqFactory = (options: Record<string, unknown>) => unknown;

const NODE_WREQ_UNAVAILABLE_MESSAGE =
  "node-wreq is not available. Run `npm install node-wreq`, or provide a " +
  "custom `transport` or `createFetchTransport(fetch)` as a fallback.";

function asFactory(value: unknown): NodeWreqFactory | null {
  if (typeof value !== "function") return null;
  const factory = value as NodeWreqFactory;
  return factory;
}

function extractFactory(loaded: unknown): NodeWreqFactory | null {
  if (!isRecord(loaded)) return null;
  const named = asFactory(loaded["createClient"]);
  if (named) return named;
  const defaultExport = loaded["default"];
  const directDefault = asFactory(defaultExport);
  if (directDefault) return directDefault;
  if (isRecord(defaultExport)) {
    const nested = asFactory(defaultExport["createClient"]);
    if (nested) return nested;
  }
  return null;
}

async function createNodeWreqClient(
  options: NodeWreqTransportOptions,
): Promise<NodeWreqClient> {
  const moduleName = "node-wreq";
  let loaded: unknown;
  try {
    // Dynamic import keeps the optional peer out of static module resolution.
    loaded = await import(moduleName);
  } catch (error) {
    throw new BackendUnavailableError(
      NODE_WREQ_UNAVAILABLE_MESSAGE,
      error !== undefined ? { cause: error } : undefined,
    );
  }
  const createClient = extractFactory(loaded);
  if (!createClient) {
    throw new BackendUnavailableError(NODE_WREQ_UNAVAILABLE_MESSAGE);
  }

  const clientOptions: Record<string, unknown> = {};
  if (options.browser !== undefined) clientOptions["browser"] = options.browser;
  if (options.proxy !== undefined) clientOptions["proxy"] = options.proxy;

  let created: unknown;
  try {
    created = await Promise.resolve(createClient(clientOptions));
  } catch (error) {
    throw new BackendUnavailableError(
      NODE_WREQ_UNAVAILABLE_MESSAGE,
      error !== undefined ? { cause: error } : undefined,
    );
  }
  if (!isRecord(created) || typeof created["fetch"] !== "function") {
    throw new BackendUnavailableError(NODE_WREQ_UNAVAILABLE_MESSAGE);
  }
  const client = created as unknown as NodeWreqClient;
  return client;
}

/** Create a transport backed by the optional node-wreq package, imported lazily. */
export function createNodeWreqTransport(
  options: NodeWreqTransportOptions = {},
): Transport {
  let clientPromise: Promise<NodeWreqClient> | null = null;

  function getClient(): Promise<NodeWreqClient> {
    if (!clientPromise) {
      clientPromise = createNodeWreqClient(options).catch((error) => {
        clientPromise = null;
        throw error;
      });
    }
    return clientPromise;
  }

  return {
    name: "node-wreq",
    async fetch(request): Promise<FetchResponse> {
      const client = await getClient();
      const init: Record<string, unknown> = {
        method: request.method,
        headers: [...request.headers],
      };
      if (request.body !== undefined) init["body"] = request.body;
      if (request.signal !== undefined) init["signal"] = request.signal;
      if (request.redirect !== undefined) init["redirect"] = request.redirect;
      const raw = await client.fetch(request.url, init);
      return normalizeBackendResponse(raw, "node-wreq");
    },
    async close(): Promise<void> {
      if (!clientPromise) return;
      let client: NodeWreqClient;
      try {
        client = await clientPromise;
      } catch {
        return;
      }
      if (typeof client.close === "function") {
        await client.close();
      }
    },
  };
}
