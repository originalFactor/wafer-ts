import { emptyPrefix, readBodyPrefix } from "./body";
import { acwDetector } from "./detectors/acw";
import { aliyunWafDetector } from "./detectors/aliyun-waf";
import { baxiaDetector } from "./detectors/baxia";
import { cloudflareDetector } from "./detectors/cloudflare";
import type {
  ChallengeDetector,
  ChallengeType,
  DetectionInput,
  FetchResponse,
  ResponseHeaders,
} from "./types";

/** Default maximum body bytes inspected during challenge detection. */
export const DEFAULT_DETECT_BYTES = 131_072;

/** Built-in detectors in detection priority order. */
export const builtinDetectors: readonly ChallengeDetector[] = [
  acwDetector,
  aliyunWafDetector,
  baxiaDetector,
  cloudflareDetector,
];

/** Run detectors in order and return the first non-empty challenge type. */
export function detectChallenge(
  input: DetectionInput,
  detectors: readonly ChallengeDetector[] = builtinDetectors,
): ChallengeType | null {
  for (const detector of detectors) {
    const challenge = detector.detect(input);
    if (typeof challenge === "string" && challenge.trim().length > 0) {
      return challenge;
    }
  }
  return null;
}

/** Minimal response surface needed to inspect a response clone. */
export interface InspectableResponse {
  /** HTTP status code. */
  readonly status: number;
  /** Response URL when the transport reports one. */
  readonly url: string;
  /** Response headers. */
  readonly headers: ResponseHeaders;
  /** Clone the response without consuming the original body. */
  clone(): FetchResponse;
}

/** Options controlling response inspection. */
export interface InspectResponseOptions {
  /** Maximum body bytes read from the clone; defaults to DEFAULT_DETECT_BYTES. */
  readonly detectBytes?: number;
  /** Detectors to run; defaults to builtinDetectors. */
  readonly detectors?: readonly ChallengeDetector[];
  /** Request method, used to skip reads for HEAD. */
  readonly method?: string;
}

/** Result of inspecting a response body prefix and running detectors. */
export interface ResponseInspection {
  /** Detection input built from the effective URL and body prefix. */
  readonly input: DetectionInput;
  /** First detected challenge type, or null. */
  readonly challenge: ChallengeType | null;
}

/** Read a response body prefix from a clone and run challenge detectors. */
export async function inspectResponse(
  response: InspectableResponse,
  requestUrl: string,
  options: InspectResponseOptions = {},
): Promise<ResponseInspection> {
  const effectiveUrl = response.url || requestUrl;
  const detectBytes = options.detectBytes ?? DEFAULT_DETECT_BYTES;
  const detectors = options.detectors ?? builtinDetectors;
  const method = (options.method ?? "GET").toUpperCase();
  const bodyless =
    method === "HEAD" || response.status === 204 || response.status === 304;
  const prefix = bodyless
    ? emptyPrefix()
    : await readBodyPrefix(response, detectBytes);
  const input: DetectionInput = {
    url: effectiveUrl,
    status: response.status,
    headers: response.headers,
    body: prefix.text,
    truncated: prefix.truncated,
  };
  return { input, challenge: detectChallenge(input, detectors) };
}
