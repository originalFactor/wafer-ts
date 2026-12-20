import { createPatchrightBrowserSolver } from "../browser/patchright";
import type { BrowserSolver, Solver } from "../types";

/** Create the Cloudflare solver backed by an optional browser solver. */
export function createCloudflareSolver(
  browserSolver: BrowserSolver | null = createPatchrightBrowserSolver(),
): Solver {
  return {
    id: "cloudflare-browser",
    challenges: ["cloudflare"],
    async solve(context) {
      if (browserSolver === null) {
        return {
          status: "unsolved",
          requiresBrowser: true,
          reason:
            "Cloudflare requires a browser solver but browser solving is disabled",
        };
      }

      const result = await browserSolver.solve({
        url: context.url,
        challenge: "cloudflare",
        cookies: context.cookies.getCookies(context.url),
        ...(context.signal ? { signal: context.signal } : {}),
      });

      if (result.cookies.length === 0) {
        return {
          status: "unsolved",
          requiresBrowser: true,
          reason: "Cloudflare browser solver returned no cookies",
        };
      }

      return { status: "solved", cookies: result.cookies };
    },
  };
}
