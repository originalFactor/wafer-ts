import { inspectResponse } from "../detect";
import type { Solver } from "../types";

/** Create the built-in Baxia HTTP homepage warm-up solver. */
export function createBaxiaWarmSolver(): Solver {
  return {
    id: "baxia-warm",
    challenges: ["baxia"],
    async solve(context) {
      let homepage: string;
      try {
        homepage = new URL("/", context.url).toString();
      } catch {
        return {
          status: "unsolved",
          requiresBrowser: true,
          reason: "Could not derive a homepage URL for Baxia warm-up",
        };
      }

      if (homepage === context.url) {
        return {
          status: "unsolved",
          requiresBrowser: true,
          reason:
            "Already on the homepage; a browser is required for Baxia slider or signature steps",
        };
      }

      const response = await context.request(homepage, { method: "GET" });
      const inspection = await inspectResponse(response, homepage, {
        method: "GET",
      });
      const status = response.status;
      if (status >= 200 && status < 300 && inspection.challenge === null) {
        return { status: "solved" };
      }
      if (inspection.challenge !== null) {
        return {
          status: "unsolved",
          requiresBrowser: true,
          reason: `Homepage returned HTTP ${status} with a ${inspection.challenge} challenge`,
        };
      }
      return {
        status: "unsolved",
        requiresBrowser: true,
        reason: `Homepage returned HTTP ${status}`,
      };
    },
  };
}
