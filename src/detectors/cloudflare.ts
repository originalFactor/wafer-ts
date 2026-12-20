/*
 * Detection rules informed by Python wafer (https://github.com/Averyy/wafer),
 * wafer/_challenge.py (Cloudflare marker and JSD beacon notes), licensed
 * under Apache-2.0. See NOTICE.
 */

import { scanHtml } from "../markup";
import type { ChallengeDetector } from "../types";

const CF_PLATFORM_RE = /challenge-platform(?!\/scripts\/jsd\/)/i;

/** Whether a body has an element whose id is exactly "challenge-form". */
function hasChallengeFormElement(body: string): boolean {
  const scanned = scanHtml(body);
  for (const tag of scanned.tags) {
    const id = tag.attrs.get("id");
    if (id !== undefined && id.trim().toLowerCase() === "challenge-form") {
      return true;
    }
  }
  return false;
}

/**
 * Whether HTML body markers identify a Cloudflare challenge. This helper does
 * not apply status or cf-mitigated gating and is reused by the browser solver.
 */
export function hasCloudflareChallengeBody(body: string): boolean {
  const lower = body.toLowerCase();
  if (lower.includes("just a moment")) return true;
  if (body.includes("cf-chl")) return true;
  if (body.includes("window._cf_chl_opt")) return true;
  if (body.includes("_cf_chl_ctx")) return true;
  if (hasChallengeFormElement(body)) return true;
  if (
    lower.includes("challenges.cloudflare.com/turnstile") ||
    lower.includes("cf-turnstile")
  ) {
    return true;
  }
  if (CF_PLATFORM_RE.test(body)) return true;
  return false;
}

/** Detects Cloudflare challenge headers and body markers. */
export const cloudflareDetector: ChallengeDetector = {
  name: "cloudflare",
  detect(input) {
    const mitigated = input.headers.get("cf-mitigated");
    if (mitigated && mitigated.toLowerCase().includes("challenge")) {
      return "cloudflare";
    }
    if (input.status !== 403 && input.status !== 429 && input.status !== 503) {
      return null;
    }
    return hasCloudflareChallengeBody(input.body) ? "cloudflare" : null;
  },
};
