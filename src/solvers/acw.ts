/*
 * Ported from Python wafer (https://github.com/Averyy/wafer),
 * wafer/_solvers.py (ACW SC V2 Solver) and its test vector,
 * licensed under Apache-2.0. See NOTICE.
 */

import { inlineJavaScript, scanHtml } from "../markup";
import type { Solver } from "../types";

const ACW_SHUFFLE = [
  15, 35, 29, 24, 33, 16, 1, 38, 10, 9, 19, 31, 40, 27, 22, 23,
  25, 13, 6, 11, 39, 18, 20, 8, 14, 21, 32, 26, 2, 30, 7, 4,
  17, 5, 3, 28, 34, 37, 12, 36,
] as const;

const ACW_KEY = "3000176000856006061501533003690027800375";

const ACW_ARG1_RE =
  /var\s+arg1\s*=\s*(?:'([0-9A-Fa-f]{40,})'|"([0-9A-Fa-f]{40,})"|([0-9A-Fa-f]{40,})(?![0-9A-Fa-f]))/;

/** Extract the hex arg1 value from an ACW challenge body, or null. */
export function extractArg1(body: string): string | null {
  const match = ACW_ARG1_RE.exec(body);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

/**
 * Compute the 40-character lowercase hex acw_sc__v2 value from arg1.
 * Also accepts a challenge body containing a valid arg1 assignment.
 */
export function solveAcwScV2(input: string): string | null {
  const arg1 = /^[0-9A-Fa-f]+$/.test(input) ? input : extractArg1(input);
  if (!arg1 || !/^[0-9A-Fa-f]+$/.test(arg1)) return null;
  if (arg1.length < ACW_SHUFFLE.length) return null;
  let shuffled = "";
  for (const index of ACW_SHUFFLE) {
    shuffled += arg1.charAt(index - 1);
  }
  let result = "";
  const limit = Math.min(shuffled.length, ACW_KEY.length);
  for (let i = 0; i < limit; i += 2) {
    const left = Number.parseInt(shuffled.slice(i, i + 2), 16);
    const right = Number.parseInt(ACW_KEY.slice(i, i + 2), 16);
    result += (left ^ right).toString(16).padStart(2, "0");
  }
  return result;
}

/**
 * Whether a body contains an ACW challenge: executable inline JavaScript that
 * names acw_sc__v2 and contains a valid arg1 assignment.
 */
export function isAcwChallenge(body: string): boolean {
  const scripts = inlineJavaScript(scanHtml(body));
  if (!scripts.includes("acw_sc__v2")) return false;
  return extractArg1(scripts) !== null;
}

/** Solve an ACW challenge body into the acw_sc__v2 cookie value, or null. */
export function solveAcwChallenge(body: string): string | null {
  const arg1 = extractArg1(inlineJavaScript(scanHtml(body)));
  if (!arg1) return null;
  return solveAcwScV2(arg1);
}

/** Create the built-in ACW SC v2 solver. */
export function createAcwSolver(): Solver {
  return {
    id: "acw-sc-v2",
    challenges: ["acw"],
    async solve(context) {
      const value = solveAcwChallenge(context.response.body);
      if (!value) {
        return {
          status: "unsolved",
          reason: "Could not extract arg1 from the ACW challenge",
        };
      }
      return {
        status: "solved",
        cookies: [
          {
            setCookie: `acw_sc__v2=${value}; Path=/`,
            url: context.url,
          },
        ],
      };
    },
  };
}
