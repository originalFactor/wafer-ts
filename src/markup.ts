/** Parsed start tag with lowercase name and first-win attributes. */
export interface ScannedTag {
  /** Lowercase tag name. */
  readonly name: string;
  /** Lowercase attribute names mapped to their raw values. */
  readonly attrs: Map<string, string>;
}

/** Parsed script element including its raw text content. */
export interface ScannedScript extends ScannedTag {
  /** Raw content between the start and end tags. */
  readonly code: string;
}

/** Parsed title element and its raw text content. */
export interface ScannedTitle {
  /** Lowercase attribute names mapped to their raw values. */
  readonly attrs: Map<string, string>;
  /** Raw text content between the start and end tags. */
  readonly text: string;
}

/** Lightweight result of scanning HTML outside comments and raw-text bodies. */
export interface ScannedHtml {
  /** All start tags in document order, including script tags. */
  readonly tags: ScannedTag[];
  /** All script elements in document order. */
  readonly scripts: ScannedScript[];
  /** All title elements in document order. */
  readonly titles: ScannedTitle[];
}

const RAW_TEXT_TAGS = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "noembed",
  "noframes",
]);

const JS_TYPES: Record<string, true> = {
  "application/ecmascript": true,
  "application/javascript": true,
  "application/x-ecmascript": true,
  "application/x-javascript": true,
  "text/ecmascript": true,
  "text/javascript": true,
  "text/jscript": true,
  "text/livescript": true,
  "text/x-ecmascript": true,
  "text/x-javascript": true,
  module: true,
};

/** Whether a script type attribute denotes executable JavaScript. */
export function isJavaScriptType(type: string | undefined): boolean {
  if (type === undefined) return true;
  const normalized = type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!normalized) return true;
  if (JS_TYPES[normalized] === true) return true;
  return /^text\/javascript1\.[0-5]$/.test(normalized);
}

/** Parse a start tag's attribute source into a lowercase map. */
function parseTagAttributes(source: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const length = source.length;
  let i = 0;
  while (i < length) {
    while (i < length && /[\s/]/.test(source.charAt(i))) i += 1;
    if (i >= length) break;
    const nameStart = i;
    while (i < length && !/[\s=/>]/.test(source.charAt(i))) i += 1;
    const name = source.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }
    while (i < length && /\s/.test(source.charAt(i))) i += 1;
    let value = "";
    if (source.charAt(i) === "=") {
      i += 1;
      while (i < length && /\s/.test(source.charAt(i))) i += 1;
      const quote = source.charAt(i);
      if (quote === '"' || quote === "'") {
        i += 1;
        const valueStart = i;
        while (i < length && source.charAt(i) !== quote) i += 1;
        value = source.slice(valueStart, i);
        if (i < length) i += 1;
      } else {
        const valueStart = i;
        while (i < length && !/[\s>]/.test(source.charAt(i))) i += 1;
        value = source.slice(valueStart, i);
      }
    }
    if (!attrs.has(name)) attrs.set(name, value);
  }
  return attrs;
}

/** Find the closing tag for a raw-text element starting at or after `from`. */
function findClosingTag(
  body: string,
  name: string,
  from: number,
): { start: number; end: number } | null {
  const pattern = new RegExp(`</${name}\\s*>`, "ig");
  pattern.lastIndex = from;
  const match = pattern.exec(body);
  if (!match) return null;
  return { start: match.index, end: match.index + match[0].length };
}

/**
 * Scan HTML start tags, script bodies and title text while skipping comments
 * and raw-text bodies such as style/textarea/script JSON.
 */
export function scanHtml(body: string): ScannedHtml {
  const tags: ScannedTag[] = [];
  const scripts: ScannedScript[] = [];
  const titles: ScannedTitle[] = [];
  const length = body.length;
  let i = 0;

  while (i < length) {
    const lt = body.indexOf("<", i);
    if (lt < 0) break;

    if (body.startsWith("<!--", lt)) {
      const commentEnd = body.indexOf("-->", lt + 4);
      i = commentEnd < 0 ? length : commentEnd + 3;
      continue;
    }

    const next = body.charAt(lt + 1);
    if (next === "!" || next === "?") {
      const declEnd = body.indexOf(">", lt + 2);
      i = declEnd < 0 ? length : declEnd + 1;
      continue;
    }
    if (next === "/") {
      const endTagEnd = body.indexOf(">", lt + 2);
      i = endTagEnd < 0 ? length : endTagEnd + 1;
      continue;
    }
    if (!/[A-Za-z]/.test(next)) {
      i = lt + 1;
      continue;
    }

    let j = lt + 1;
    while (j < length && !/[\s/>]/.test(body.charAt(j))) j += 1;
    const name = body.slice(lt + 1, j).toLowerCase();

    let quote = "";
    let end = j;
    for (; end < length; end += 1) {
      const ch = body.charAt(end);
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
    }

    const attrs = parseTagAttributes(body.slice(j, end));
    const tag: ScannedTag = { name, attrs };
    tags.push(tag);
    const tagEnd = end < length ? end + 1 : length;

    if (RAW_TEXT_TAGS.has(name)) {
      const closing = findClosingTag(body, name, tagEnd);
      const contentEnd = closing ? closing.start : length;
      const content = body.slice(tagEnd, contentEnd);
      if (name === "script") {
        scripts.push({ name, attrs, code: content });
      } else if (name === "title") {
        titles.push({ attrs, text: content });
      }
      i = closing ? closing.end : length;
    } else {
      i = tagEnd;
    }
  }

  return { tags, scripts, titles };
}

/** Combined raw code of executable inline scripts without a src attribute. */
export function inlineJavaScript(scanned: ScannedHtml): string {
  const parts: string[] = [];
  for (const script of scanned.scripts) {
    if (script.attrs.has("src")) continue;
    if (!isJavaScriptType(script.attrs.get("type"))) continue;
    parts.push(script.code);
  }
  return parts.join("\n");
}
