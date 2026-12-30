import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  BrowserSolverUnavailableError,
  createCloudflareSolver,
  createPatchrightBrowserSolver,
  createPatchrightTurnstileSolver,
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

const patchrightInstalled = isInstalled("patchright");

describe("patchright browser solver", () => {
  it("constructs lazily without importing patchright or launching a browser", () => {
    const solver = createPatchrightBrowserSolver({
      headless: false,
      channel: "chrome",
      proxy: "http://user:pass@localhost:8080",
      timeoutMs: 1_000,
    });
    expect(typeof solver.solve).toBe("function");
  });

  it("lets createCloudflareSolver construct its default solver lazily", () => {
    const solver = createCloudflareSolver();
    expect(solver.id).toBe("cloudflare-browser");
    expect(solver.challenges).toEqual(["cloudflare"]);
  });

  it.skipIf(patchrightInstalled)(
    "reports a missing optional peer when obtaining Turnstile tokens",
    async () => {
      await expect(createPatchrightTurnstileSolver().solve({
        url: "https://example.com/",
      })).rejects.toMatchObject({ code: "ERR_BROWSER_SOLVER_UNAVAILABLE" });
    },
  );

  it.skipIf(patchrightInstalled)(
    "throws a clear BrowserSolverUnavailableError when patchright is missing",
    async () => {
      const solver = createPatchrightBrowserSolver();
      const error = await solver
        .solve({
          url: "https://example.com/",
          challenge: "cloudflare",
          cookies: [],
        })
        .then(
          () => null,
          (caught: unknown) => caught,
        );
      expect(error).toBeInstanceOf(BrowserSolverUnavailableError);
      if (!(error instanceof BrowserSolverUnavailableError)) {
        throw new Error("expected BrowserSolverUnavailableError");
      }
      expect(error.code).toBe("ERR_BROWSER_SOLVER_UNAVAILABLE");
      expect(error.message).toContain("patchright");
      expect(error.message).toContain("npm install patchright");
      expect(error.message).toContain("npx patchright install chromium");
      expect(error.message).toContain("browserSolver");
    },
  );
});
