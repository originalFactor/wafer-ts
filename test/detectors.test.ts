import { describe, expect, it } from "vitest";
import {
  baxiaDetector,
  builtinDetectors,
  cloudflareDetector,
  createClient,
  createFetchTransport,
  detectChallenge,
  type ChallengeDetector,
  type DetectionInput,
  type ResponseHeaders,
} from "../src/index";
import {
  captureError,
  createMockFetch,
  makeResponse,
  readFixture,
} from "./helpers";

function detectionInput(overrides: {
  url?: string;
  status?: number;
  body: string;
  headers?: Record<string, string>;
}): DetectionInput {
  const headers: ResponseHeaders = new Headers(overrides.headers ?? {});
  return {
    url: overrides.url ?? "https://www.example.com/",
    status: overrides.status ?? 200,
    headers,
    body: overrides.body,
    truncated: false,
  };
}

const OFF_HOST = "https://www.example.com/";
const ALIBABA_URL =
  "https://www.alibaba.com/trade/search?SearchText=phone+case";
const MARKER = "<p>_____tmd_____ /_____tmd_____/punish x5sec</p>";

describe("Baxia detector", () => {
  const alibabaBody = readFixture(
    "alibaba_tmd_search_punishment_2026-12-02.html",
  );
  const dialogBody = readFixture(
    "aliexpress_tmd_dialog_document_2026-12-02.html",
  );
  const rgvBody = readFixture("baxia-rgv587.html");

  it("detects the real Alibaba punishment on an Alibaba host", () => {
    const input = detectionInput({
      url: ALIBABA_URL,
      status: 200,
      body: alibabaBody,
    });
    expect(baxiaDetector.detect(input)).toBe("baxia");
    expect(detectChallenge(input)).toBe("baxia");
  });

  it("requires the bxpunish header for the real fixture off the host list", () => {
    const withoutHeader = detectionInput({
      url: OFF_HOST,
      status: 200,
      body: alibabaBody,
    });
    expect(detectChallenge(withoutHeader)).toBeNull();

    const withHeader = detectionInput({
      url: OFF_HOST,
      status: 200,
      body: alibabaBody,
      headers: { bxpunish: " 1 " },
    });
    expect(detectChallenge(withHeader)).toBe("baxia");

    for (const value of ["0", ""]) {
      expect(
        detectChallenge(
          detectionInput({
            url: OFF_HOST,
            status: 200,
            body: alibabaBody,
            headers: { bxpunish: value },
          }),
        ),
      ).toBeNull();
    }
    expect(
      detectChallenge(
        detectionInput({
          url: OFF_HOST,
          status: 403,
          body: alibabaBody,
          headers: { bxpunish: "1" },
        }),
      ),
    ).toBeNull();
  });

  it("detects the copied AliExpress dialog via its structural iframe target", () => {
    const input = detectionInput({
      url: OFF_HOST,
      status: 200,
      body: dialogBody,
    });
    expect(detectChallenge(input)).toBe("baxia");
    expect(
      detectChallenge(
        detectionInput({
          url: OFF_HOST,
          status: 200,
          body: dialogBody,
          headers: { bxpunish: "1" },
        }),
      ),
    ).toBe("baxia");
  });

  it("detects synthetic RGV587 bodies only at expected statuses", () => {
    for (const status of [200, 403, 429, 503]) {
      expect(
        detectChallenge(
          detectionInput({ url: OFF_HOST, status, body: rgvBody }),
        ),
      ).toBe("baxia");
    }
    for (const status of [404, 500]) {
      expect(
        detectChallenge(
          detectionInput({ url: OFF_HOST, status, body: rgvBody }),
        ),
      ).toBeNull();
    }
  });

  it("matches TMD markers on Alibaba-family hosts and subdomains", () => {
    const hosts = [
      "https://alibaba.com/",
      "https://www.alibaba.com/",
      "https://m.aliexpress.com/",
      "https://www.aliexpress.us/",
      "https://item.taobao.com/",
      "https://detail.tmall.com/",
      "https://www.1688.com/",
    ];
    for (const url of hosts) {
      expect(
        detectChallenge(detectionInput({ url, status: 200, body: MARKER })),
      ).toBe("baxia");
    }
    for (const url of [
      "https://notalibaba.com/",
      "https://alibaba.com.evil.test/",
      "https://example.com/?next=alibaba.com",
    ]) {
      expect(
        detectChallenge(detectionInput({ url, status: 200, body: MARKER })),
      ).toBeNull();
    }
  });

  it("ignores off-host pages that merely quote markers", () => {
    const quoted = `<html><body>${MARKER}</body></html>`;
    expect(
      detectChallenge(detectionInput({ url: OFF_HOST, status: 200, body: quoted })),
    ).toBeNull();

    const escaped =
      `<pre><code>&lt;iframe src="/_____tmd_____/punish"&gt;&lt;/iframe&gt;</code></pre>${MARKER}`;
    expect(
      detectChallenge(
        detectionInput({ url: OFF_HOST, status: 200, body: escaped }),
      ),
    ).toBeNull();

    const dataBlock =
      `<script type="application/json">{"html":"<iframe src='/_____tmd_____/punish'></iframe>"}</script>${MARKER}`;
    expect(
      detectChallenge(
        detectionInput({ url: OFF_HOST, status: 200, body: dataBlock }),
      ),
    ).toBeNull();

    const comment =
      `<!-- <iframe src="/_____tmd_____/punish"></iframe> -->${MARKER}`;
    expect(
      detectChallenge(
        detectionInput({ url: OFF_HOST, status: 200, body: comment }),
      ),
    ).toBeNull();

    const proseNavigation =
      `<p>location.href = "/_____tmd_____/punish"</p>${MARKER}`;
    expect(
      detectChallenge(
        detectionInput({ url: OFF_HOST, status: 200, body: proseNavigation }),
      ),
    ).toBeNull();
  });

  it("matches structural punish load and navigation targets off-list", () => {
    const shapes = [
      `<meta http-equiv="refresh" content="0;url=/_____tmd_____/punish?x=1">`,
      `<iframe src="//acs.aliexpress.com/_____tmd_____/punish?x=1"></iframe>`,
      `<frame src="/_____tmd_____/punish?x=1">`,
      `<embed src="/_____tmd_____/punish?x=1">`,
      `<object data="/_____tmd_____/punish?x=1"></object>`,
      `<script src="/_____tmd_____/punish.js"></script>`,
      `<script>location="/_____tmd_____/punish?x5secdata=x"</script>`,
      `<script>window.location.href = '/_____tmd_____/punish?x=1';</script>`,
      `<script>window.open("/_____tmd_____/punish?x=1");</script>`,
      `<title>Captcha Interception</title>`,
    ];
    for (const shape of shapes) {
      const body = `<html><head>${shape}</head><body>${MARKER}</body></html>`;
      expect(
        detectChallenge(detectionInput({ url: OFF_HOST, status: 200, body })),
      ).toBe("baxia");
    }

    for (const shape of [
      `<script type="application/json" src="/_____tmd_____/punish.js"></script>`,
      `<title>Captcha Interception on every request</title>`,
    ]) {
      const body = `<html><head>${shape}</head><body>${MARKER}</body></html>`;
      expect(
        detectChallenge(detectionInput({ url: OFF_HOST, status: 200, body })),
      ).toBeNull();
    }
  });
});

describe("Cloudflare detector", () => {
  const synthetic = readFixture("cloudflare-challenge.html");

  it("matches cf-mitigated containing challenge at any status", () => {
    for (const status of [200, 403, 429, 503]) {
      expect(
        detectChallenge(
          detectionInput({
            status,
            body: "",
            headers: { "cf-mitigated": "challenge" },
          }),
        ),
      ).toBe("cloudflare");
    }
    expect(
      detectChallenge(
        detectionInput({
          status: 403,
          body: "",
          headers: { "cf-mitigated": "Challenge" },
        }),
      ),
    ).toBe("cloudflare");
    expect(
      detectChallenge(
        detectionInput({
          status: 403,
          body: "",
          headers: { "cf-mitigated": "captcha" },
        }),
      ),
    ).toBeNull();
  });

  it("matches body markers only at 403/429/503 unless the header is present", () => {
    expect(
      detectChallenge(detectionInput({ status: 403, body: synthetic })),
    ).toBe("cloudflare");
    expect(
      detectChallenge(detectionInput({ status: 429, body: synthetic })),
    ).toBe("cloudflare");
    expect(
      detectChallenge(detectionInput({ status: 503, body: synthetic })),
    ).toBe("cloudflare");
    expect(
      detectChallenge(detectionInput({ status: 200, body: synthetic })),
    ).toBeNull();
    expect(
      detectChallenge(detectionInput({ status: 500, body: synthetic })),
    ).toBeNull();
  });

  it("accepts each documented marker at 403", () => {
    const markers = [
      "Just a moment...",
      "<div>just a moment</div>",
      "var x = 'cf-chl';",
      "<script>window._cf_chl_opt = {};</script>",
      "<script>var _cf_chl_ctx = [];</script>",
      '<div id="challenge-form"></div>',
      '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>',
      '<div class="cf-turnstile"></div>',
      '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>',
    ];
    for (const body of markers) {
      expect(
        cloudflareDetector.detect(
          detectionInput({ status: 403, body }),
        ),
      ).toBe("cloudflare");
    }
  });

  it("excludes jsd beacons, other ids, quoted markup and Turnstile on 200", () => {
    const rejected = [
      '<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>',
      '<div id="other-challenge-form"></div>',
      '<div id="challenge-form-extra"></div>',
      '<p>id="challenge-form"</p>',
      `<script>var html = '<div id="challenge-form"></div>';</script>`,
      "/* challenge-form */",
    ];
    for (const body of rejected) {
      expect(
        cloudflareDetector.detect(detectionInput({ status: 403, body })),
      ).toBeNull();
    }

    for (const body of [
      '<div class="cf-turnstile"></div>',
      '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>',
    ]) {
      expect(
        cloudflareDetector.detect(detectionInput({ status: 200, body })),
      ).toBeNull();
    }
  });

  it("does not match the three copied Cloudflare block fixtures at 403", () => {
    for (const name of [
      "cloudflare_waf_block_jsd_2026-11-24.html",
      "cloudflare_waf_block_1020.html",
      "cloudflare_origin_403_2026-11-24.html",
    ]) {
      const body = readFixture(name);
      expect(
        detectChallenge(detectionInput({ status: 403, body })),
      ).toBeNull();
    }
  });
});

describe("detection pipeline", () => {
  it("runs detectors in order and ignores empty results", () => {
    const input = detectionInput({ body: "ACW" });
    const first: ChallengeDetector = {
      name: "empty",
      detect() {
        return "";
      },
    };
    const second: ChallengeDetector = {
      name: "custom",
      detect() {
        return "custom";
      },
    };
    expect(detectChallenge(input, [first, second, ...builtinDetectors])).toBe(
      "custom",
    );
    expect(detectChallenge(input, [first])).toBeNull();
  });

  it("runs custom client detectors before built-ins", async () => {
    const acwBody = readFixture("acw-challenge.html");
    const detector: ChallengeDetector = {
      name: "custom",
      detect(input) {
        return input.body.includes("acw_sc__v2") ? "custom-gate" : null;
      },
    };
    const mock = createMockFetch(() =>
      makeResponse({ status: 403, body: acwBody }),
    );
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      detectors: [detector],
      solvers: [],
    });
    const error = await captureError(client.fetch("https://example.com/"));
    expect(error).toBeInstanceOf(Error);
    if (!error || typeof error !== "object" || !("challenge" in error)) {
      throw new Error("expected ChallengeSolveError");
    }
    expect(error.challenge).toBe("custom-gate");
    if ("code" in error) expect(error.code).toBe("ERR_NO_SOLVER");
  });

  it("caps detection body prefixes and sets truncated accurately", async () => {
    const fullBody = "0123456789ABCDEF";
    let seen: DetectionInput | undefined;
    const capture: ChallengeDetector = {
      name: "capture",
      detect(input) {
        seen = input;
        return null;
      },
    };
    const mock = createMockFetch(() =>
      makeResponse({ status: 200, body: fullBody }),
    );
    const client = createClient({
      transport: createFetchTransport(mock.fetch),
      detectBytes: 8,
      detectors: [capture],
    });
    const response = await client.fetch("https://example.com/prefix");
    expect(seen?.body).toBe("01234567");
    expect(seen?.truncated).toBe(true);
    expect(await response.text()).toBe(fullBody);

    let exact: DetectionInput | undefined;
    const exactDetector: ChallengeDetector = {
      name: "exact",
      detect(input) {
        exact = input;
        return null;
      },
    };
    const exactMock = createMockFetch(() =>
      makeResponse({ status: 200, body: "01234567" }),
    );
    const exactClient = createClient({
      transport: createFetchTransport(exactMock.fetch),
      detectBytes: 8,
      detectors: [exactDetector],
    });
    await exactClient.fetch("https://example.com/exact");
    expect(exact?.body).toBe("01234567");
    expect(exact?.truncated).toBe(false);
  });
});
