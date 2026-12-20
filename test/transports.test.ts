import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  BackendUnavailableError,
  WaferError,
  createClient,
  createFetchTransport,
  createImpitTransport,
  createNodeWreqTransport,
  type FetchLike,
  type FetchResponse,
  type TransportRequest,
} from "../src/index";

const require = createRequire(import.meta.url);

function isInstalled(name: string): boolean {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
}

const impitInstalled = isInstalled("impit");
const nodeWreqInstalled = isInstalled("node-wreq");

describe("transports", () => {
  it("forwards request fields through createFetchTransport", async () => {
    let seenInit: RequestInit | undefined;
    let seenInput: string | URL | undefined;
    const fetchImpl: FetchLike = async (input, init) => {
      seenInput = input;
      seenInit = init;
      return new Response("ok") as unknown as FetchResponse;
    };
    const transport = createFetchTransport(fetchImpl);
    expect(transport.name).toBe("fetch");
    expect(transport.close).toBeUndefined();

    const controller = new AbortController();
    await transport.fetch({
      url: "https://example.com/path",
      method: "POST",
      headers: [
        ["X-Custom", "custom"],
        ["Content-Type", "text/plain"],
      ],
      body: "payload",
      signal: controller.signal,
      redirect: "manual",
    });

    expect(seenInput).toBe("https://example.com/path");
    expect(seenInit?.method).toBe("POST");
    expect(seenInit?.body).toBe("payload");
    expect(seenInit?.signal).toBe(controller.signal);
    expect(seenInit?.redirect).toBe("manual");
    const headers = new Headers(seenInit?.headers);
    expect(headers.get("x-custom")).toBe("custom");
    expect(headers.get("content-type")).toBe("text/plain");
  });

  it("wraps a fetch function passed directly to createClient", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response("wrapped", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }) as unknown as FetchResponse;
    const client = createClient({ transport: fetchImpl });
    const response = await client.fetch("https://example.com/");
    expect(await response.text()).toBe("wrapped");
  });

  it("lazily reports missing impit with install guidance", async () => {
    if (impitInstalled) return;
    const transport = createImpitTransport();
    const error = await transport
      .fetch({
        url: "https://example.com/",
        method: "GET",
        headers: [],
      })
      .then(
        () => null,
        (caught: unknown) => caught,
      );
    expect(error).toBeInstanceOf(BackendUnavailableError);
    if (error instanceof BackendUnavailableError) {
      expect(error.code).toBe("ERR_BACKEND_UNAVAILABLE");
      expect(error.message).toContain("npm install impit");
      expect(error.message).toContain("createFetchTransport");
    }

    const client = createClient();
    const clientError = await client
      .fetch("https://example.com/")
      .then(
        () => null,
        (caught: unknown) => caught,
      );
    expect(clientError).toBeInstanceOf(BackendUnavailableError);
  });

  it("lazily reports missing node-wreq with install guidance", async () => {
    if (nodeWreqInstalled) return;
    const transport = createNodeWreqTransport({ browser: "chrome_149" });
    expect(transport.name).toBe("node-wreq");
    await transport.close?.();
    const error = await transport
      .fetch({
        url: "https://example.com/",
        method: "GET",
        headers: [],
      })
      .then(
        () => null,
        (caught: unknown) => caught,
      );
    expect(error).toBeInstanceOf(BackendUnavailableError);
    if (error instanceof BackendUnavailableError) {
      expect(error.code).toBe("ERR_BACKEND_UNAVAILABLE");
      expect(error.message).toContain("npm install node-wreq");
    }
  });

  it("preserves ordered header tuples for a custom Transport", async () => {
    let seen: TransportRequest | undefined;
    const client = createClient({
      headers: [
        ["X-Default", "default"],
        ["X-Override", "from-default"],
      ],
      transport: {
        name: "capture",
        async fetch(request) {
          seen = request;
          return new Response("ok") as unknown as FetchResponse;
        },
      },
    });
    await client.fetch("https://example.com/", {
      headers: [
        ["X-Override", "from-request"],
        ["X-Extra", "extra"],
      ],
    });
    expect(seen).toBeDefined();
    expect(seen?.headers).toEqual([
      ["X-Default", "default"],
      ["X-Override", "from-request"],
      ["X-Extra", "extra"],
    ]);
  });

  it("rejects invalid transport objects", () => {
    expect(() => createClient({ transport: {} as never })).toThrow(TypeError);
    expect(() => createClient({ transport: null as never })).toThrow(TypeError);
  });

  it("keeps WaferError code and cause fields", () => {
    const cause = new Error("root");
    const error = new WaferError("wrapped", { code: "ERR_CUSTOM", cause });
    expect(error.code).toBe("ERR_CUSTOM");
    expect(error.cause).toBe(cause);
  });
});
