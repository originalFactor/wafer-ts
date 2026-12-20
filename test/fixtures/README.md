# Test fixtures

## Copied from Python wafer

Copied verbatim from `tests/fixtures/` in Python wafer
(https://github.com/Averyy/wafer), Apache-2.0:

- `alibaba_tmd_search_punishment_2026-12-02.html` — Alibaba search TMD punishment capture.
- `aliexpress_tmd_dialog_document_2026-12-02.html` — AliExpress TMD dialog capture with punish iframe.
- `cloudflare_waf_block_jsd_2026-11-24.html` — Cloudflare WAF block carrying only the JSD beacon.
- `cloudflare_waf_block_1020.html` — Cloudflare Error 1020 block capture.
- `cloudflare_origin_403_2026-11-24.html` — origin 403 behind Cloudflare carrying only the JSD beacon.

## Synthetic fixtures

Authored for wafer-ts tests; none is a real site capture:

- `acw-challenge.html` — inline-script ACW challenge using the documented test vector.
- `cloudflare-challenge.html` — Cloudflare challenge markers and `challenge-form` element.
- `baxia-rgv587.html` — RGV587 rejection body.
