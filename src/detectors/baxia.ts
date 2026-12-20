/*
 * Detection rules informed by Python wafer (https://github.com/Averyy/wafer),
 * wafer/_tmd.py (Baxia/TMD marker and structural notes) and
 * wafer/_challenge.py, licensed under Apache-2.0. See NOTICE.
 */

import { isJavaScriptType, scanHtml } from "../markup";
import type { ChallengeDetector, DetectionInput } from "../types";

const PUNISH_PATH = "/_____tmd_____/punish";
const TMD_MARK = "_____tmd_____";
const TMD_HOSTS = [
  "alibaba.com",
  "aliexpress.com",
  "aliexpress.us",
  "taobao.com",
  "tmall.com",
  "1688.com",
] as const;

const NAVIGATION_PUNISH_RE =
  /(?:window\s*\.\s*)?location(?:\s*\.\s*(?:href|replace|assign))?\s*(?:=|\()\s*['"`][^'"`]*\/_____tmd_____\/punish/;
const WINDOW_OPEN_PUNISH_RE =
  /(?:window\s*\.\s*)?open\s*\(\s*['"`][^'"`]*\/_____tmd_____\/punish/;

/** Whether a URL hostname is one of the Alibaba-family TMD hosts. */
function isTmdHost(url: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (hostname.endsWith(".")) hostname = hostname.slice(0, -1);
  return TMD_HOSTS.some(
    (base) => hostname === base || hostname.endsWith(`.${base}`),
  );
}

/** Whether a tag attribute target contains the punish path. */
function containsPunish(value: string | undefined): boolean {
  return typeof value === "string" && value.includes(PUNISH_PATH);
}

/** Whether the document has a structural load/navigation target to punish. */
function hasStructuralPunishTarget(input: DetectionInput): boolean {
  const scanned = scanHtml(input.body);

  for (const title of scanned.titles) {
    if (title.text.trim() === "Captcha Interception") return true;
  }

  for (const tag of scanned.tags) {
    if (tag.name === "meta") {
      const equiv = (tag.attrs.get("http-equiv") ?? "").trim().toLowerCase();
      if (equiv === "refresh" && containsPunish(tag.attrs.get("content"))) {
        return true;
      }
    } else if (tag.name === "iframe" || tag.name === "frame" || tag.name === "embed") {
      if (containsPunish(tag.attrs.get("src"))) return true;
    } else if (tag.name === "object") {
      if (containsPunish(tag.attrs.get("data"))) return true;
    } else if (tag.name === "script") {
      if (!isJavaScriptType(tag.attrs.get("type"))) continue;
      if (
        containsPunish(tag.attrs.get("src")) ||
        containsPunish(tag.attrs.get("data"))
      ) {
        return true;
      }
    }
  }

  for (const script of scanned.scripts) {
    if (script.attrs.has("src")) continue;
    if (!isJavaScriptType(script.attrs.get("type"))) continue;
    if (NAVIGATION_PUNISH_RE.test(script.code)) return true;
    if (WINDOW_OPEN_PUNISH_RE.test(script.code)) return true;
  }

  return false;
}

/** Detects Alibaba Baxia/TMD punishment pages and RGV587 rejection bodies. */
export const baxiaDetector: ChallengeDetector = {
  name: "baxia",
  detect(input) {
    if (
      (input.status === 200 ||
        input.status === 403 ||
        input.status === 429 ||
        input.status === 503) &&
      input.body.includes("RGV587")
    ) {
      return "baxia";
    }

    if (input.status !== 200) return null;

    const hasMarker =
      input.body.includes(PUNISH_PATH) ||
      input.body.includes(TMD_MARK) ||
      input.body.includes("x5sec");
    if (!hasMarker) return null;

    const bxpunish = input.headers.get("bxpunish")?.trim() === "1";
    if (isTmdHost(input.url) || bxpunish) return "baxia";
    return hasStructuralPunishTarget(input) ? "baxia" : null;
  },
};
