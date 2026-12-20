import type { ChallengeDetector } from "../types";
import { isAcwChallenge } from "../solvers/acw";

/** Detects Alibaba Cloud WAF ACW SC v2 inline-script challenges. */
export const acwDetector: ChallengeDetector = {
  name: "acw",
  detect(input) {
    return isAcwChallenge(input.body) ? "acw" : null;
  },
};
