import { BackendUnavailableError } from "../errors";
import { isRecord } from "../guards";
import type { FetchResponse, Transport } from "../types";
import { normalizeBackendResponse } from "./normalize";

/** Options for the lazy impit transport. */
export interface ImpitTransportOptions {
  /** Impit browser profile name such as "chrome" or "chrome155"; defaults to "chrome". */
  browser?: string;
  /** Proxy URL forwarded to impit as proxyUrl. */
  proxy?: string;
  /** Whether impit follows redirects. */
  followRedirects?: boolean;
  /** Maximum redirect hops impit follows when configured. */
  maxRedirects?: number;
  /** Whether impit ignores TLS certificate errors. */
  ignoreTlsErrors?: boolean;
}

interface ImpitInstance {
  fetch(url: string, init: Record<string, unknown>): Promise<unknown>;
}

type ImpitConstructor = new (options: Record<string, unknown>) => unknown;

const IMPIT_UNAVAILABLE_MESSAGE =
  "impit is not available. Run `npm install impit`, or provide a custom " +
  "`transport` or `createFetchTransport(fetch)` as a fallback.";

function asImpitConstructor(value: unknown): ImpitConstructor | null {
  if (typeof value !== "function") return null;
  // Runtime function check suffices for constructing the optional backend.
  const ctor = value as ImpitConstructor;
  return ctor;
}

function extractImpitConstructor(loaded: unknown): ImpitConstructor | null {
  if (!isRecord(loaded)) return null;
  const named = asImpitConstructor(loaded["Impit"]);
  if (named) return named;
  const defaultExport = loaded["default"];
  const directDefault = asImpitConstructor(defaultExport);
  if (directDefault) return directDefault;
  if (isRecord(defaultExport)) {
    const nested = asImpitConstructor(defaultExport["Impit"]);
    if (nested) return nested;
  }
  return null;
}

async function createImpitInstance(
  options: ImpitTransportOptions,
): Promise<ImpitInstance> {
  const moduleName = "impit";
  let loaded: unknown;
  try {
    // Dynamic import keeps the optional peer out of static module resolution.
    loaded = await import(moduleName);
  } catch (error) {
    throw new BackendUnavailableError(
      IMPIT_UNAVAILABLE_MESSAGE,
      error !== undefined ? { cause: error } : undefined,
    );
  }
  const Impit = extractImpitConstructor(loaded);
  if (!Impit) {
    throw new BackendUnavailableError(IMPIT_UNAVAILABLE_MESSAGE);
  }

  const constructorOptions: Record<string, unknown> = {
    browser: options.browser ?? "chrome",
  };
  if (options.proxy !== undefined) constructorOptions["proxyUrl"] = options.proxy;
  if (options.followRedirects !== undefined) {
    constructorOptions["followRedirects"] = options.followRedirects;
  }
  if (options.maxRedirects !== undefined) {
    constructorOptions["maxRedirects"] = options.maxRedirects;
  }
  if (options.ignoreTlsErrors !== undefined) {
    constructorOptions["ignoreTlsErrors"] = options.ignoreTlsErrors;
  }

  let created: unknown;
  try {
    created = new Impit(constructorOptions);
  } catch (error) {
    throw new BackendUnavailableError(
      IMPIT_UNAVAILABLE_MESSAGE,
      error !== undefined ? { cause: error } : undefined,
    );
  }
  if (!isRecord(created) || typeof created["fetch"] !== "function") {
    throw new BackendUnavailableError(IMPIT_UNAVAILABLE_MESSAGE);
  }
  const instance = created as unknown as ImpitInstance;
  return instance;
}

/** Create a transport backed by the optional impit package, imported lazily. */
export function createImpitTransport(
  options: ImpitTransportOptions = {},
): Transport {
  let instancePromise: Promise<ImpitInstance> | null = null;

  function getInstance(): Promise<ImpitInstance> {
    if (!instancePromise) {
      instancePromise = createImpitInstance(options).catch((error) => {
        instancePromise = null;
        throw error;
      });
    }
    return instancePromise;
  }

  return {
    name: "impit",
    async fetch(request): Promise<FetchResponse> {
      const instance = await getInstance();
      const init: Record<string, unknown> = {
        method: request.method,
        headers: [...request.headers],
      };
      if (request.body !== undefined) init["body"] = request.body;
      if (request.signal !== undefined) init["signal"] = request.signal;
      if (request.redirect !== undefined) init["redirect"] = request.redirect;
      const raw = await instance.fetch(request.url, init);
      return normalizeBackendResponse(raw, "impit");
    },
  };
}
