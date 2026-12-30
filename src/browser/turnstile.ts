/**
 * The original-page and minimal-page workflows are inspired by
 * zfcsoftware/cf-clearance-scraper (MIT). See NOTICE for attribution.
 */
import type {
  PatchrightTurnstileSolverOptions,
  TurnstileSolveInput,
  TurnstileSolver,
} from "../types";
import {
  createTurnstileClicker,
  validateBrowserOptions,
  withBrowserSession,
} from "./patchrightRuntime";

function validateInput(input: TurnstileSolveInput): URL {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new TypeError("Turnstile url must be an absolute HTTP(S) URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new TypeError("Turnstile url must be an absolute HTTP(S) URL");
  }
  if (input.siteKey !== undefined &&
      (typeof input.siteKey !== "string" || input.siteKey.trim().length === 0)) {
    throw new TypeError("Turnstile siteKey must be a non-empty string");
  }
  for (const name of ["action", "cData", "chlPageData"] as const) {
    if (input[name] === undefined) continue;
    if (typeof input[name] !== "string") {
      throw new TypeError(`Turnstile ${name} must be a string`);
    }
    if (input.siteKey === undefined) {
      throw new TypeError(`Turnstile ${name} requires siteKey`);
    }
  }
  return url;
}

function minimalPage(input: TurnstileSolveInput): string {
  // Escape '<' so user-supplied widget parameters cannot close the script tag.
  const parameters = JSON.stringify({
    sitekey: input.siteKey,
    ...(input.action !== undefined ? { action: input.action } : {}),
    ...(input.cData !== undefined ? { cData: input.cData } : {}),
    ...(input.chlPageData !== undefined ? { chlPageData: input.chlPageData } : {}),
  }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Turnstile</title></head>
<body><div id="wafer-turnstile"></div>
<input type="hidden" name="cf-turnstile-response" id="wafer-turnstile-response">
<script>
window.__waferTurnstileOnload = function () {
  var field = document.getElementById("wafer-turnstile-response");
  var parameters = ${parameters};
  parameters.callback = function (token) { field.value = token; };
  parameters["expired-callback"] = function () { field.value = ""; };
  parameters["error-callback"] = function () { field.value = ""; };
  window.turnstile.render("#wafer-turnstile", parameters);
};
</script>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&amp;onload=__waferTurnstileOnload" async defer></script>
</body></html>`;
}

/**
 * Create a lazy patchright solver that returns a Turnstile response token.
 * Omit siteKey to load the original page, or supply it to render a minimal widget.
 * Automatic checkbox interaction is best effort and enabled by default.
 */
export function createPatchrightTurnstileSolver(
  options: PatchrightTurnstileSolverOptions = {},
): TurnstileSolver {
  validateBrowserOptions(options);
  const autoSolve = options.autoSolve ?? true;
  return {
    async solve(input) {
      const url = validateInput(input);
      const documentUrl = new URL(url);
      documentUrl.hash = "";
      return withBrowserSession(
        options,
        input,
        "Turnstile token solve",
        [
          "goto", "evaluate",
          ...(input.siteKey !== undefined ? ["route", "mainFrame"] : []),
          ...(autoSolve ? ["frames"] : []),
        ],
        async (session) => {
          const { page } = session;
          if (input.siteKey !== undefined) {
            const html = minimalPage(input);
            await page.route(
              (requestUrl) => requestUrl.href === documentUrl.href,
              async (route) => {
                const request = route.request();
                if (request.resourceType() === "document" &&
                    request.frame() === page.mainFrame()) {
                  await route.fulfill({
                    status: 200,
                    contentType: "text/html; charset=utf-8",
                    body: html,
                  });
                } else {
                  await route.continue();
                }
              },
            );
          }
          await page.goto(url.href, {
            waitUntil: "domcontentloaded",
            timeout: session.remaining(),
          });
          const click = createTurnstileClicker(session);
          for (;;) {
            session.remaining();
            let response: { token: string; userAgent: string } | null;
            try {
              // Patchright otherwise isolates page globals such as window.turnstile.
              response = await page.evaluate(() => {
                const api = (window as Window & {
                  turnstile?: { getResponse(): unknown };
                }).turnstile;
                let token: unknown;
                try {
                  token = api?.getResponse();
                } catch {
                  // The widget may not be initialized yet.
                }
                if (typeof token !== "string" || token.trim().length === 0) {
                  const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
                    'input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"], ' +
                    'input[name="cf-response"], textarea[name="cf-response"]',
                  );
                  token = Array.from(fields).find(
                    (field) => field.value.trim().length > 0,
                  )?.value;
                }
                return typeof token === "string" && token.trim().length > 0
                  ? { token, userAgent: navigator.userAgent } : null;
              }, undefined, { isolatedContext: false });
            } catch (error) {
              // Navigation briefly destroys the execution context; other failures propagate.
              if (!(error instanceof Error) ||
                  !/execution context was destroyed|cannot find context with specified id/i.test(error.message)) {
                throw error;
              }
              response = null;
            }
            if (response) return { ...response, cookies: await session.cookies() };
            if (autoSolve) await click();
            await session.wait();
          }
        },
      );
    },
  };
}
