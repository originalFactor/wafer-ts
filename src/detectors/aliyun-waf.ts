import { parseAliyunWafChallenge } from "../aliyun-waf";
import type { ChallengeDetector } from "../types";

/** Detects Alibaba Cloud WAF interactive captcha challenge pages. */
export const aliyunWafDetector: ChallengeDetector = {
  name: "aliyun-waf",
  detect(input) {
    if (
      !input.body.includes("requestInfo") ||
      !input.body.includes("aliyun_waf_")
    ) {
      return null;
    }
    const challenge = parseAliyunWafChallenge(input.body);
    return challenge?.kind === "captcha" ? "aliyun-waf" : null;
  },
};
