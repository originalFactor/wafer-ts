const WAF_CHROME_VERSIONS = [
  "120.0.6099.130",
  "121.0.6167.185",
  "122.0.6261.129",
  "123.0.6312.123",
  "124.0.6367.119",
  "125.0.6422.142",
  "126.0.6478.182",
  "127.0.6533.120",
  "128.0.6613.138",
  "129.0.6668.101",
  "130.0.6723.117",
  "131.0.6778.140",
  "132.0.6834.160",
  "133.0.6943.141",
  "134.0.6998.166",
  "135.0.7049.116",
  "136.0.7103.114",
  "137.0.7151.120",
  "138.0.7204.184",
  "139.0.7258.155",
  "140.0.7339.133",
  "141.0.7390.123",
  "142.0.7444.176",
] as const;

const DEFAULT_CHROME_VERSION = "142.0.0.0";

function windowsChromeUserAgent(version: string): string {
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;
}

/** A realistic Windows Chrome user agent used as the default WAF browser identity. */
export const WAF_BROWSER_UA = windowsChromeUserAgent(
  WAF_CHROME_VERSIONS[WAF_CHROME_VERSIONS.length - 1] ?? DEFAULT_CHROME_VERSION,
);

/** Return a Windows desktop Chrome user agent without loading a UA dataset. */
export function createWafBrowserUserAgent(): string {
  const index = Math.floor(Math.random() * WAF_CHROME_VERSIONS.length);
  return windowsChromeUserAgent(
    WAF_CHROME_VERSIONS[index] ?? DEFAULT_CHROME_VERSION,
  );
}

/** Extract the Chrome version from a user agent, or a stable default. */
export function wafBrowserChromeVersion(userAgent: string): string {
  return (
    /(?:Chrome|Chromium)\/(\d+(?:\.\d+){0,3})/.exec(userAgent)?.[1] ??
    DEFAULT_CHROME_VERSION
  );
}

/** Extract the Chrome major version from a user agent. */
export function wafBrowserChromeMajor(userAgent: string): string {
  return wafBrowserChromeVersion(userAgent).split(".")[0] ?? "142";
}
