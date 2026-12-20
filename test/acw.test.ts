import { describe, expect, it } from "vitest";
import {
  acwDetector,
  detectChallenge,
  extractArg1,
  isAcwChallenge,
  solveAcwChallenge,
  solveAcwScV2,
} from "../src/index";
import { readFixture } from "./helpers";

const ARG1 = "0123456789abcdef0123456789abcdef01234567";
const EXPECTED = "d2c7186598ab1a508a4f6064e4fa746323ab17c6";

function page(script: string): string {
  return `<html><head><title>ACW</title></head><body><script>${script}</script></body></html>`;
}

describe("ACW helpers", () => {
  it("solves the known arg1 vector to the expected cookie value", () => {
    expect(solveAcwScV2(ARG1)).toBe(EXPECTED);
    expect(solveAcwScV2(ARG1)).toMatch(/^[0-9a-f]{40}$/);
    expect(
      solveAcwScV2(page(`var arg1='${ARG1}'; acw_sc__v2();`)),
    ).toBe(EXPECTED);
    expect(solveAcwChallenge(page(`var arg1='${ARG1}'; acw_sc__v2();`))).toBe(
      EXPECTED,
    );
  });

  it("accepts spaces around = and optional quotes", () => {
    const arg1 = "aabbccddeeff00112233445566778899aabbccdd";
    const withSpaces = page(`var arg1 = '${arg1}'; acw_sc__v2();`);
    const result = solveAcwChallenge(withSpaces);
    expect(result).not.toBeNull();
    expect(result).toMatch(/^[0-9a-f]{40}$/);
    expect(result).toBe(solveAcwScV2(arg1));

    expect(extractArg1(`var arg1 = "${ARG1}";`)).toBe(ARG1);
    expect(extractArg1(`var arg1=${ARG1};`)).toBe(ARG1);
    expect(extractArg1(`var arg1 = '${ARG1}'`)).toBe(ARG1);
  });

  it("returns null for short or non-hex arg1 values", () => {
    expect(solveAcwScV2("aabb")).toBeNull();
    expect(solveAcwScV2("not_hex_at_all")).toBeNull();
    expect(solveAcwScV2("z".repeat(40))).toBeNull();
    expect(extractArg1(page("var arg1='aabb'; acw_sc__v2();"))).toBeNull();
    expect(extractArg1(page("var arg1='not_hex_at_all'; acw_sc__v2();"))).toBeNull();
    expect(solveAcwChallenge(page("var arg1='aabb'; acw_sc__v2();"))).toBeNull();
    expect(
      solveAcwChallenge(page("var arg1='not_hex_at_all'; acw_sc__v2();")),
    ).toBeNull();
  });

  it("requires both markers inside executable inline scripts", () => {
    expect(isAcwChallenge(page(`var arg1='${ARG1}'; acw_sc__v2();`))).toBe(true);
    expect(isAcwChallenge(page(`var arg1='${ARG1}';`))).toBe(false);
    expect(isAcwChallenge(page("acw_sc__v2();"))).toBe(false);
    expect(
      isAcwChallenge(
        `<html><body><pre>var arg1='${ARG1}'; acw_sc__v2();</pre></body></html>`,
      ),
    ).toBe(false);
    expect(
      isAcwChallenge(
        `<html><body><p>acw_sc__v2</p><script>var arg1='${ARG1}';</script></body></html>`,
      ),
    ).toBe(false);
    expect(
      isAcwChallenge(
        `<script type="application/json">{"raw":"var arg1='${ARG1}'; acw_sc__v2();"}</script>`,
      ),
    ).toBe(false);
    expect(
      isAcwChallenge(
        `<script src="/app.js">var arg1='${ARG1}'; acw_sc__v2();</script>`,
      ),
    ).toBe(false);
  });

  it("does not treat prose or preformatted markers as solvable", () => {
    const prose = `<html><body><pre><code>var arg1='${ARG1}'; acw_sc__v2();</code></pre></body></html>`;
    expect(isAcwChallenge(prose)).toBe(false);
    expect(solveAcwChallenge(prose)).toBeNull();
  });

  it("detects the synthetic fixture status-agnostically", () => {
    const body = readFixture("acw-challenge.html");
    expect(isAcwChallenge(body)).toBe(true);
    expect(solveAcwChallenge(body)).toBe(EXPECTED);
    const headers = new Headers();
    expect(
      acwDetector.detect({
        url: "https://example.com/",
        status: 500,
        headers,
        body,
        truncated: false,
      }),
    ).toBe("acw");
    expect(
      detectChallenge({
        url: "https://example.com/",
        status: 403,
        headers,
        body,
        truncated: false,
      }),
    ).toBe("acw");
  });
});
