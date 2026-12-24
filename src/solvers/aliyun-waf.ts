import {
  ALIYUN_WAF_MAX_CHALLENGE_BYTES,
  applyAliyunWafParams,
  parseAliyunWafChallenge,
  solveAliyunWaf,
} from "../aliyun-waf";
import { readBodyPrefix } from "../body";
import type {
  CookieToSet,
  ReplayableBody,
  Solver,
  SolverReplay,
} from "../types";

function replayBodyFromChallenge(
  challenge: ReturnType<typeof parseAliyunWafChallenge>,
): ReplayableBody | undefined {
  if (
    challenge?.kind !== "captcha" ||
    challenge.requestInfo.type?.toUpperCase() !== "POST" ||
    !challenge.requestInfo.data
  ) {
    return undefined;
  }
  return Buffer.from(challenge.requestInfo.data, "base64").toString("utf8");
}

/** Create the built-in Aliyun WAF captcha and legacy ACW solver. */
export function createAliyunWafSolver(): Solver {
  return {
    id: "aliyun-waf",
    challenges: ["aliyun-waf"],
    async solve(context) {
      let challenge = parseAliyunWafChallenge(context.response.body);
      if (!challenge) {
        const response = await context.request(context.url, { method: "GET" });
        const prefix = await readBodyPrefix(
          response,
          ALIYUN_WAF_MAX_CHALLENGE_BYTES,
        );
        if (prefix.truncated) {
          return {
            status: "unsolved",
            reason: "Aliyun WAF challenge page exceeds the size limit",
          };
        }
        challenge = parseAliyunWafChallenge(prefix.text);
      }
      if (!challenge) {
        return {
          status: "unsolved",
          reason: "Could not parse the Aliyun WAF challenge page",
        };
      }

      const responseCookies: Record<string, string> = {};
      for (const cookie of context.cookies.getCookies(context.url)) {
        responseCookies[cookie.name] = cookie.value;
      }
      const solution = await solveAliyunWaf({
        url: context.url,
        challenge,
        responseCookies,
        ...(context.signal ? { signal: context.signal } : {}),
      });

      const cookies: CookieToSet[] = Object.entries(solution.cookies).map(
        ([name, value]) => ({
          setCookie: `${name}=${value}; Path=/`,
          url: context.url,
        }),
      );
      const replayUrl = applyAliyunWafParams(context.url, solution).toString();
      const replayBody = replayBodyFromChallenge(challenge);
      if (
        cookies.length === 0 &&
        replayUrl === context.url &&
        replayBody === undefined
      ) {
        return {
          status: "unsolved",
          reason: "Aliyun WAF solver returned no cookies or replay parameters",
        };
      }

      const replay: SolverReplay = {
        ...(replayUrl !== context.url ? { url: replayUrl } : {}),
        ...(replayBody !== undefined ? { body: replayBody } : {}),
      };
      return {
        status: "solved",
        cookies,
        ...(replay.url !== undefined || replay.body !== undefined
          ? { replay }
          : {}),
      };
    },
  };
}
