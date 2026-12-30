import { hasCloudflareChallengeBody } from "../detectors/cloudflare";
import type { BrowserSolver, PatchrightBrowserSolverOptions } from "../types";
import {
  createTurnstileClicker,
  validateBrowserOptions,
  withBrowserSession,
} from "./patchrightRuntime";

export type { PatchrightBrowserSolverOptions } from "../types";

/**
 * Create a lazy patchright-backed browser solver for Cloudflare challenges.
 * Constructing the solver performs no imports or browser launches.
 */
export function createPatchrightBrowserSolver(
  options: PatchrightBrowserSolverOptions = {},
): BrowserSolver {
  validateBrowserOptions(options);
  return {
    async solve(input) {
      return withBrowserSession(
        options,
        input,
        "Cloudflare browser solve",
        ["goto", "content", ...(options.autoSolve ? ["frames"] : [])],
        async (session) => {
          await session.page.goto(input.url, {
            waitUntil: "domcontentloaded",
            timeout: session.remaining(),
          });
          const click = createTurnstileClicker(session);
          for (;;) {
            if (await session.hasClearance()) {
              const html = await session.page.content();
              if (!hasCloudflareChallengeBody(html)) {
                return { cookies: await session.cookies() };
              }
            }
            if (options.autoSolve) await click();
            await session.wait();
          }
        },
      );
    },
  };
}
