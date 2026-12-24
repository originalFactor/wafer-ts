import type {
  WafHttpRequest,
  WafHttpResponse,
} from "./aliyun-waf-http";
import { BackendUnavailableError } from "./errors";
import { isRecord } from "./guards";
import {
  createWafBrowserUserAgent,
  wafBrowserChromeMajor,
  wafBrowserChromeVersion,
} from "./waf-user-agent";

/** Options for the happy-dom backed Aliyun captcha environment. */
export interface WafDomOptions {
  /** Challenged page URL. */
  url: string;
  /** aliyun_waf_aa meta content. */
  metaAa: string;
  /** aliyun_waf_bb meta content. */
  metaBb: string;
  /** Hidden textarea content. */
  textarea: string;
  /** Captcha trace id used as the certify id fallback. */
  traceId: string;
  /** Browser user agent; omitted generates one. */
  userAgent?: string;
  /** Abort signal for the captcha solve. */
  signal?: AbortSignal;
  /** HTTP helper used by XMLHttpRequest calls. */
  request: WafHttpRequest;
  /** Fetch helper used for dynamic WAF and captcha SDK scripts. */
  fetchScript: (url: string) => Promise<string>;
  /** Called when the verification endpoint returns a valid result. */
  onVerify: (result: { certifyId: string; verifyCode?: string }) => void;
  /** Called when verification fails. */
  onVerifyError: (error: Error) => void;
  /** Called before the verification XHR is sent. */
  onVerifyRequest: () => void;
}

/** DOM emulation handle used by the captcha solver. */
export interface WafDom {
  /** Emulated browser window. */
  window: Window;
  /** Install the XMLHttpRequest replacement. */
  installXhr(): void;
  /** Whether a verification request has been observed. */
  hasVerifyRequest(): boolean;
  /** Release timers, listeners and the happy-dom window. */
  close(): Promise<void>;
}

interface HappyDomWindow extends Window {
  happyDOM?: { close?: () => unknown };
  Array?: typeof Array;
  MouseEvent?: typeof MouseEvent;
  PointerEvent?: typeof PointerEvent;
  HTMLOptionElement?: typeof HTMLOptionElement;
  HTMLCanvasElement?: typeof HTMLCanvasElement;
  Blob?: typeof Blob;
  OffscreenCanvas?: typeof OffscreenCanvas;
  HTMLElement?: typeof HTMLElement;
  Response?: typeof Response;
}

interface HappyDomModule {
  Window: new (options: Record<string, unknown>) => HappyDomWindow;
}

const HAPPY_DOM_UNAVAILABLE_MESSAGE =
  "happy-dom is not available. Run `npm install happy-dom`, or provide a " +
  "custom solver for the aliyun-waf challenge.";

async function loadHappyDom(): Promise<HappyDomModule> {
  const moduleName = "happy-dom";
  let loaded: unknown;
  try {
    loaded = await import(moduleName);
  } catch (error) {
    throw new BackendUnavailableError(
      HAPPY_DOM_UNAVAILABLE_MESSAGE,
      error !== undefined ? { cause: error } : undefined,
    );
  }
  const ctor = isRecord(loaded) ? loaded["Window"] : undefined;
  if (typeof ctor !== "function") {
    throw new BackendUnavailableError(HAPPY_DOM_UNAVAILABLE_MESSAGE);
  }
  return { Window: ctor as unknown as HappyDomModule["Window"] };
}

function setWindowValue(
  window: Window,
  name: string,
  value: unknown,
): void {
  try {
    Object.defineProperty(window, name, {
      configurable: true,
      writable: true,
      value,
    });
  } catch {
    // A non-configurable runtime property cannot be replaced.
  }
}

function getWindowValue(window: Window, name: string): unknown {
  return (window as unknown as Record<string, unknown>)[name];
}

function makePlugin(
  name: string,
  filename: string,
  description: string,
): Record<string | symbol, unknown> {
  const plugin: Record<string | symbol, unknown> = {
    name,
    filename,
    description,
    length: 1,
  };
  plugin["item"] = (index: number) => (index === 0 ? plugin : null);
  plugin["namedItem"] = (value: string) => (value === name ? plugin : null);
  Object.defineProperty(plugin, Symbol.toStringTag, { value: "Plugin" });
  return plugin;
}

function makeMimeType(
  type: string,
  suffixes: string,
  description: string,
  enabledPlugin: unknown,
): Record<string | symbol, unknown> {
  const mimeType: Record<string | symbol, unknown> = {
    type,
    suffixes,
    description,
    enabledPlugin,
  };
  Object.defineProperty(mimeType, Symbol.toStringTag, { value: "MimeType" });
  return mimeType;
}

function makeArrayLike(
  tag: "PluginArray" | "MimeTypeArray",
  items: readonly Record<string | symbol, unknown>[],
  key: "name" | "type",
): Record<string | symbol, unknown> {
  const array: Record<string | symbol, unknown> = { length: items.length };
  items.forEach((item, index) => {
    array[index] = item;
    array[String(item[key])] = item;
  });
  array["item"] = (index: number) => items[index] ?? null;
  array["namedItem"] = (value: string) =>
    items.find((item) => item[key] === value) ?? null;
  if (tag === "PluginArray") array["refresh"] = () => {};
  Object.defineProperty(array, Symbol.toStringTag, { value: tag });
  return array;
}

function makeCanvasContext(canvas: unknown, type: unknown): unknown {
  const noop = () => {};
  if (String(type).toLowerCase().includes("webgl")) {
    const debugInfo = {
      UNMASKED_VENDOR_WEBGL: 0x9245,
      UNMASKED_RENDERER_WEBGL: 0x9246,
    };
    const gl = {
      canvas,
      VENDOR: 0x1f00,
      RENDERER: 0x1f01,
      VERSION: 0x1f02,
      SHADING_LANGUAGE_VERSION: 0x8b8c,
      getExtension(name: unknown) {
        return String(name).includes("WEBGL_debug_renderer_info")
          ? debugInfo
          : null;
      },
      getSupportedExtensions() {
        return [
          "WEBGL_debug_renderer_info",
          "OES_texture_float",
          "WEBGL_lose_context",
        ];
      },
      getParameter(param: number) {
        switch (param) {
          case 0x1f00:
          case 0x9245:
            return "Google Inc. (Intel)";
          case 0x1f01:
          case 0x9246:
            return "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)";
          case 0x1f02:
            return "WebGL 1.0 (OpenGL ES 2.0 Chromium)";
          case 0x8b8c:
            return "WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 Chromium)";
          default:
            return 4096;
        }
      },
      getShaderPrecisionFormat() {
        return { rangeMin: 127, rangeMax: 127, precision: 23 };
      },
    };
    return new Proxy(gl, {
      get(target, property) {
        if (property in target) {
          return (target as Record<PropertyKey, unknown>)[property];
        }
        return noop;
      },
    });
  }
  const context = {
    canvas,
    measureText(text: unknown) {
      return { width: String(text ?? "").length * 7 };
    },
    getImageData(_x: number, _y: number, width: number, height: number) {
      return {
        data: new Uint8ClampedArray(Math.max(1, width * height * 4)),
        width,
        height,
      };
    },
    createLinearGradient() {
      return { addColorStop: noop };
    },
    createRadialGradient() {
      return { addColorStop: noop };
    },
    createPattern() {
      return {};
    },
    fillText: noop,
    strokeText: noop,
    fillRect: noop,
    clearRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    fill: noop,
    stroke: noop,
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    drawImage: noop,
  };
  return new Proxy(context, {
    get(target, property) {
      if (property in target) {
        return (target as Record<PropertyKey, unknown>)[property];
      }
      return noop;
    },
    set(target, property, value) {
      (target as Record<PropertyKey, unknown>)[property] = value;
      return true;
    },
  });
}

function rawHeaders(response: WafHttpResponse): string {
  let text = `HTTP/1.1 ${response.status} ${response.statusText || "OK"}\r\n`;
  for (const [name, value] of response.headers) {
    text += `${name}: ${value}\r\n`;
  }
  return `${text}\r\n`;
}

function addHeader(
  headers: Record<string, string>,
  name: string,
  value: string,
): void {
  const lowered = name.toLowerCase();
  if (
    !Object.keys(headers).some((key) => key.toLowerCase() === lowered)
  ) {
    headers[name] = value;
  }
}

function createMouseEvent(
  window: Window,
  type: string,
  x: number,
  y: number,
  movementX: number,
  movementY: number,
): MouseEvent {
  const EventConstructor = (window as HappyDomWindow).MouseEvent ?? MouseEvent;
  const event = new EventConstructor(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    detail: type === "mousedown" || type === "mouseup" ? 1 : 0,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    button: 0,
    buttons: type === "mouseup" ? 0 : 1,
  });
  for (const [key, value] of Object.entries({
    isTrusted: true,
    pageX: x,
    pageY: y,
    x,
    y,
    offsetX: x,
    offsetY: y,
    movementX,
    movementY,
    which: 1,
  })) {
    try {
      Object.defineProperty(event, key, { configurable: true, value });
    } catch {
      // Event fields may be non-configurable in some implementations.
    }
  }
  return event;
}

function createPointerEvent(
  window: Window,
  type: string,
  x: number,
  y: number,
  movementX: number,
  movementY: number,
): Event {
  const happyWindow = window as HappyDomWindow;
  const EventConstructor =
    happyWindow.PointerEvent ?? happyWindow.MouseEvent ?? MouseEvent;
  const event = new EventConstructor(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
  } as PointerEventInit);
  for (const [key, value] of Object.entries({
    isTrusted: true,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    width: 1,
    height: 1,
    pressure: type === "pointerup" ? 0 : 0.5,
    pageX: x,
    pageY: y,
    x,
    y,
    offsetX: x,
    offsetY: y,
    movementX,
    movementY,
    which: 1,
  })) {
    try {
      Object.defineProperty(event, key, { configurable: true, value });
    } catch {
      // Event fields may be non-configurable in some implementations.
    }
  }
  return event;
}

/** Export the event builders for the solver's drag simulation. */
export { createMouseEvent, createPointerEvent };

class FakeXhr {
  private readonly options: WafDomOptions;
  private readonly origin: string;
  private readonly browserUserAgent: string;
  private readonly chromeMajor: string;
  private readonly window: Window;
  private readonly verifyState: { requested: boolean };
  private readonly isClosed: () => boolean;
  method = "GET";
  url = "";
  headers: Record<string, string> = {};
  responseType = "";
  readyState = 0;
  status = 0;
  statusText = "";
  response: unknown = "";
  responseText = "";
  responseHeaders = "";
  responseHeadersObject: Headers | undefined;
  withCredentials = false;
  onreadystatechange: ((event?: unknown) => void) | null = null;
  onload: ((event?: unknown) => void) | null = null;
  onloadend: ((event?: unknown) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  ontimeout: ((event?: unknown) => void) | null = null;
  onprogress: ((event?: unknown) => void) | null = null;
  onabort: ((event?: unknown) => void) | null = null;
  onloadstart: ((event?: unknown) => void) | null = null;
  timeout = 0;
  listeners = new Map<string, Set<(event?: unknown) => void>>();

  addEventListener(type: string, listener: unknown): void {
    if (typeof listener !== "function") return;
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener as (event?: unknown) => void);
  }

  removeEventListener(type: string, listener: unknown): void {
    this.listeners.get(type)?.delete(listener as (event?: unknown) => void);
  }

  dispatchEvent(event: { type?: string } | string): boolean {
    const type = typeof event === "string" ? event : String(event?.type ?? "");
    for (const listener of this.listeners.get(type) ?? []) {
      try {
        listener.call(this, event);
      } catch {
        // Listener errors do not abort dispatch.
      }
    }
    return true;
  }

  emit(type: string, event?: unknown): void {
    const handler = (this as unknown as Record<string, unknown>)[`on${type}`];
    if (typeof handler === "function") {
      try {
        (handler as (event?: unknown) => void).call(this, event);
      } catch {
        // Handler errors do not abort dispatch.
      }
    }
    for (const listener of this.listeners.get(type) ?? []) {
      try {
        listener.call(this, event);
      } catch {
        // Listener errors do not abort dispatch.
      }
    }
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
    this.headers = {};
    this.responseType = "";
    this.readyState = 1;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  getResponseHeader(name: string): string | null {
    return this.responseHeadersObject?.get(name) ?? null;
  }

  getAllResponseHeaders(): string {
    return this.responseHeaders;
  }

  send(body?: unknown): void {
    const entryBody = body == null ? "" : String(body);
    const target = new URL(this.url, this.options.url);
    const headers = { ...this.headers };
    if (target.origin !== this.origin) {
      addHeader(headers, "Origin", this.origin);
      addHeader(headers, "Referer", this.options.url);
      addHeader(headers, "Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
      addHeader(headers, "Sec-Fetch-Site", "cross-site");
      addHeader(headers, "Sec-Fetch-Mode", "cors");
      addHeader(headers, "Sec-Fetch-Dest", "empty");
      addHeader(headers, "Accept", "*/*");
      addHeader(
        headers,
        "sec-ch-ua",
        `"Not_A Brand";v="24", "Chromium";v="${this.chromeMajor}", "Google Chrome";v="${this.chromeMajor}"`,
      );
      addHeader(headers, "sec-ch-ua-mobile", "?0");
      addHeader(headers, "sec-ch-ua-platform", '"Windows"');
      addHeader(headers, "Priority", "u=1, i");
    } else {
      addHeader(headers, "Referer", this.options.url);
      const cookie = this.window.document.cookie;
      if (cookie) addHeader(headers, "Cookie", cookie);
    }
    addHeader(headers, "User-Agent", this.browserUserAgent);
    const isVerify = target.href.includes("-verify.");
    if (isVerify) {
      this.verifyRequested = true;
      this.options.onVerifyRequest();
    }
    queueMicrotask(async () => {
      if (this.isClosed()) return;
      try {
        let response: WafHttpResponse;
        if (target.href.includes("upload.captcha-open-southeast")) {
          response = {
            status: 200,
            statusText: "OK",
            headers: new Headers({ "content-type": "application/json" }),
            body: Buffer.from('{"Success":true}'),
            url: target.href,
          };
        } else {
          response = await this.options.request(target.href, {
            method: this.method,
            headers,
            body: entryBody,
            ...(this.options.signal === undefined
              ? {}
              : { signal: this.options.signal }),
          });
        }
        if (this.isClosed()) return;
        const text = response.body.toString("utf8");
        this.status = response.status;
        this.statusText = response.statusText || "OK";
        this.readyState = 4;
        this.responseHeadersObject = response.headers;
        this.responseHeaders = rawHeaders(response);
        this.responseText = text;
        this.response = text;
        this.emit("readystatechange");
        this.emit("load");
        this.emit("loadend");
        if (isVerify) {
          let payload: Record<string, unknown> | undefined;
          try {
            const parsed: unknown = JSON.parse(text);
            if (isRecord(parsed)) payload = parsed;
          } catch {
            // Invalid verification JSON is handled as a failed check below.
          }
          const result = isRecord(payload?.["Result"])
            ? payload["Result"]
            : undefined;
          if (
            result?.["VerifyResult"] === true &&
            (result["VerifyCode"] === undefined ||
              result["VerifyCode"] === "T001")
          ) {
            this.options.onVerify({
              certifyId: String(
                result["certifyId"] || this.options.traceId,
              ),
              verifyCode:
                typeof result["VerifyCode"] === "string"
                  ? result["VerifyCode"]
                  : "T001",
            });
          } else {
            const verifyCode =
              typeof result?.["VerifyCode"] === "string"
                ? result["VerifyCode"]
                : String(response.status);
            this.options.onVerifyError(
              new Error(`WAF verification failed (${verifyCode})`),
            );
          }
        }
      } catch (error) {
        if (this.isClosed()) return;
        this.status = 0;
        this.readyState = 4;
        this.emit("readystatechange");
        this.emit("error", error);
        this.emit("loadend");
        if (isVerify) {
          this.options.onVerifyError(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }
    });
  }

  constructor(
    options: WafDomOptions,
    origin: string,
    browserUserAgent: string,
    chromeMajor: string,
    window: Window,
    verifyState: { requested: boolean },
    isClosed: () => boolean,
  ) {
    this.options = options;
    this.origin = origin;
    this.browserUserAgent = browserUserAgent;
    this.chromeMajor = chromeMajor;
    this.window = window;
    this.verifyState = verifyState;
    this.isClosed = isClosed;
  }

  private get verifyRequested(): boolean {
    return this.verifyState.requested;
  }

  private set verifyRequested(value: boolean) {
    this.verifyState.requested = value;
  }
}

/** Create the happy-dom environment used to solve Aliyun captcha challenges. */
export async function createAliyunWafDom(
  options: WafDomOptions,
): Promise<WafDom> {
  const { Window } = await loadHappyDom();
  const window = new Window({
    url: options.url,
    settings: {
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
    },
  });
  const origin = new URL(options.url).origin;
  const browserUserAgent = options.userAgent ?? createWafBrowserUserAgent();
  const chromeVersion = wafBrowserChromeVersion(browserUserAgent);
  const chromeMajor = wafBrowserChromeMajor(browserUserAgent);
  const verifyState = { requested: false };
  let closed = false;
  let aborted = false;
  const isClosed = () => closed || aborted || options.signal?.aborted === true;

  const timeouts = new Set<number>();
  const intervals = new Set<number>();
  const animationFrames = new Map<number, number>();
  let animationSequence = 1;
  const originalSetTimeout = window.setTimeout.bind(window);
  const originalClearTimeout = window.clearTimeout.bind(window);
  const originalSetInterval = window.setInterval.bind(window);
  const originalClearInterval = window.clearInterval.bind(window);

  const defineWindowMethod = (name: string, value: unknown): void => {
    setWindowValue(window, name, value);
  };

  defineWindowMethod(
    "setTimeout",
    (handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      if (isClosed()) return 0;
      let id = 0;
      const wrapped =
        typeof handler === "function"
          ? (...values: unknown[]) => {
              timeouts.delete(id);
              (handler as (...input: unknown[]) => void)(...values);
            }
          : handler;
      id = originalSetTimeout(wrapped, timeout, ...args);
      timeouts.add(id);
      return id;
    },
  );
  defineWindowMethod("clearTimeout", (id?: number) => {
    if (id !== undefined) timeouts.delete(id);
    originalClearTimeout(id);
  });
  defineWindowMethod(
    "setInterval",
    (handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      if (isClosed()) return 0;
      const id = originalSetInterval(handler, timeout, ...args);
      intervals.add(id);
      return id;
    },
  );
  defineWindowMethod("clearInterval", (id?: number) => {
    if (id !== undefined) intervals.delete(id);
    originalClearInterval(id);
  });
  defineWindowMethod(
    "requestAnimationFrame",
    (callback: (time: number) => void) => {
      if (isClosed()) return 0;
      const id = animationSequence++;
      const timer = originalSetTimeout(() => {
        animationFrames.delete(id);
        if (!isClosed()) callback(window.performance.now());
      }, 16);
      animationFrames.set(id, timer);
      return id;
    },
  );
  defineWindowMethod("cancelAnimationFrame", (id: number) => {
    const timer = animationFrames.get(id);
    if (timer !== undefined) {
      originalClearTimeout(timer);
      animationFrames.delete(id);
    }
  });

  const clearScheduledWork = (): void => {
    for (const id of timeouts) originalClearTimeout(id);
    timeouts.clear();
    for (const id of intervals) originalClearInterval(id);
    intervals.clear();
    for (const timer of animationFrames.values()) originalClearTimeout(timer);
    animationFrames.clear();
  };

  const onAbort = (): void => {
    aborted = true;
    clearScheduledWork();
  };
  if (options.signal) {
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    let eventTargetPrototype: object | null = Object.getPrototypeOf(
      window.document.body,
    ) as object | null;
    while (
      eventTargetPrototype &&
      !Object.prototype.hasOwnProperty.call(
        eventTargetPrototype,
        "addEventListener",
      )
    ) {
      eventTargetPrototype = Object.getPrototypeOf(
        eventTargetPrototype,
      ) as object | null;
    }
    if (eventTargetPrototype) {
      const record = eventTargetPrototype as Record<string, unknown>;
      const originalAddEventListener = record["addEventListener"];
      if (typeof originalAddEventListener === "function") {
        record["addEventListener"] = function addEventListener(
          this: unknown,
          type: string,
          listener: unknown,
          eventOptions?: unknown,
        ) {
          if (listener == null) return;
          return (
            originalAddEventListener as (
              this: unknown,
              type: string,
              listener: unknown,
              eventOptions?: unknown,
            ) => unknown
          ).call(this, type, listener, eventOptions);
        };
      }
    }
  } catch {
    // Listener filtering is best-effort.
  }

  try {
    const WindowArray = (window as HappyDomWindow).Array;
    if (!WindowArray) throw new Error("Array constructor unavailable");
    const originalJoin = WindowArray.prototype.join;
    Object.defineProperty(WindowArray.prototype, "join", {
      configurable: true,
      writable: true,
      value: function join(this: unknown[], separator?: string) {
        try {
          if (
            this != null &&
            this.length === 155 &&
            typeof this[0] === "string" &&
            this[0].includes("W.10056")
          ) {
            this[20] = "102";
            this[22] = "32";
            this[88] =
              '"MCMwIzAjMCMwIzAjMCMwIzAjMCMwIzAjMCMwIzAjMCMwIzAjMCMwIzEjMSMxMTExMTExMDExMTExMTExMTExMTExMTExMQ=="';
            this[89] = "1";
            this[90] = "1";
            this[91] = "true";
            if (this[133] === '"nodedata"') this[133] = '""';
          }
        } catch {
          // Leave unexpected arrays unchanged.
        }
        return originalJoin.call(this, separator);
      },
    });
  } catch {
    // Array patching is best-effort.
  }

  for (const name of [
    "alert",
    "confirm",
    "prompt",
    "moveBy",
    "moveTo",
    "resizeBy",
    "resizeTo",
    "scroll",
    "scrollBy",
    "scrollTo",
    "close",
    "focus",
    "blur",
    "print",
  ]) {
    setWindowValue(
      window,
      name,
      name === "confirm"
        ? () => true
        : name === "prompt"
          ? () => null
          : () => {},
    );
  }
  setWindowValue(window, "open", () => null);
  if (!getWindowValue(window, "Option")) {
    const Option = function Option(
      this: unknown,
      text?: unknown,
      value?: unknown,
      defaultSelected?: unknown,
      selected?: unknown,
    ) {
      const option = window.document.createElement(
        "option",
      ) as HTMLOptionElement;
      if (text !== undefined) option.textContent = String(text);
      if (value !== undefined) option.value = String(value);
      option.defaultSelected = Boolean(defaultSelected);
      option.selected = Boolean(selected);
      return option;
    };
    Object.defineProperty(Option, "prototype", {
      value: (window as HappyDomWindow).HTMLOptionElement?.prototype,
    });
    setWindowValue(window, "Option", Option);
  }
  setWindowValue(
    window,
    "Worker",
    class Worker {
      onmessage: unknown = null;
      onerror: unknown = null;
      postMessage() {}
      terminate() {}
      addEventListener() {}
      removeEventListener() {}
    },
  );

  const navigatorValues: Record<string, unknown> = {
    language: "zh-CN",
    browserLanguage: "zh-CN",
    appName: "Netscape",
    appCodeName: "Mozilla",
    appVersion: browserUserAgent.replace(/^Mozilla\//, ""),
    platform: "Win32",
    vendor: "Google Inc.",
    vendorSub: "",
    product: "Gecko",
    productSub: "20030107",
    languages: ["zh-CN", "zh"],
    webdriver: false,
    hardwareConcurrency: 24,
    maxTouchPoints: 2,
    pdfViewerEnabled: true,
    cookieEnabled: true,
    onLine: true,
    doNotTrack: null,
    mediaDevices: {
      enumerateDevices: async () => [],
      getUserMedia: async () => null,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
    },
    getBattery: () =>
      Promise.resolve({
        charging: true,
        chargingTime: 0,
        dischargingTime: Infinity,
        level: 1,
        onchargingchange: null,
        onchargingtimechange: null,
        ondischargingtimechange: null,
        onlevelchange: null,
      }),
    javaEnabled: () => false,
    storage: {
      estimate: async () => ({ quota: 300000000000, usage: 0 }),
      persist: async () => false,
      persisted: async () => false,
    },
  };
  for (const [key, value] of Object.entries({
    ...navigatorValues,
    userAgent: browserUserAgent,
  })) {
    try {
      Object.defineProperty(window.navigator, key, {
        configurable: true,
        get: () => value,
      });
    } catch {
      // Navigator fields may be non-configurable.
    }
  }

  const plugins = [
    makePlugin("PDF Viewer", "internal-pdf-viewer", "Portable Document Format"),
    makePlugin(
      "Chrome PDF Viewer",
      "internal-pdf-viewer",
      "Portable Document Format",
    ),
    makePlugin(
      "Chromium PDF Viewer",
      "internal-pdf-viewer",
      "Portable Document Format",
    ),
    makePlugin(
      "Microsoft Edge PDF Viewer",
      "internal-pdf-viewer",
      "Portable Document Format",
    ),
    makePlugin(
      "WebKit built-in PDF",
      "internal-pdf-viewer",
      "Portable Document Format",
    ),
  ];
  const mimeTypes = [
    makeMimeType(
      "application/pdf",
      "pdf",
      "Portable Document Format",
      plugins[0],
    ),
    makeMimeType("text/pdf", "pdf", "Portable Document Format", plugins[0]),
  ];
  for (const [key, value] of Object.entries({
    plugins: makeArrayLike("PluginArray", plugins, "name"),
    mimeTypes: makeArrayLike("MimeTypeArray", mimeTypes, "type"),
  })) {
    try {
      Object.defineProperty(window.navigator, key, {
        configurable: true,
        get: () => value,
      });
    } catch {
      // Navigator fields may be non-configurable.
    }
  }
  try {
    Object.defineProperty(window.navigator, "connection", {
      configurable: true,
      get: () => ({
        rtt: 100,
        downlink: 1.5,
        effectiveType: "4g",
        saveData: false,
        onchange: null,
      }),
    });
  } catch {
    // Navigator fields may be non-configurable.
  }
  try {
    Object.defineProperty(window.navigator, "userAgentData", {
      configurable: true,
      get: () => ({
        brands: [
          { brand: "Not_A Brand", version: "24" },
          { brand: "Chromium", version: chromeMajor },
          { brand: "Google Chrome", version: chromeMajor },
        ],
        mobile: false,
        platform: "Windows",
        getHighEntropyValues: async () => ({
          architecture: "x86",
          bitness: "64",
          brands: [
            { brand: "Not_A Brand", version: "24" },
            { brand: "Chromium", version: chromeMajor },
            { brand: "Google Chrome", version: chromeMajor },
          ],
          fullVersionList: [
            { brand: "Not_A Brand", version: "24.0.0.0" },
            { brand: "Chromium", version: chromeVersion },
            { brand: "Google Chrome", version: chromeVersion },
          ],
          mobile: false,
          model: "",
          platform: "Windows",
          platformVersion: "10.0.0",
          uaFullVersion: chromeVersion,
          wow64: false,
        }),
      }),
    });
  } catch {
    // Navigator fields may be non-configurable.
  }

  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1284 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 755 });
  Object.defineProperty(window, "outerWidth", { configurable: true, value: 1300 });
  Object.defineProperty(window, "outerHeight", { configurable: true, value: 850 });
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
  setWindowValue(window, "chrome", {
    app: {
      isInstalled: false,
      InstallState: {
        DISABLED: "disabled",
        INSTALLED: "installed",
        NOT_INSTALLED: "not_installed",
      },
      RunningState: {
        CANNOT_RUN: "cannot_run",
        READY_TO_RUN: "ready_to_run",
        RUNNING: "running",
      },
    },
    runtime: {
      OnInstalledReason: {
        CHROME_UPDATE: "chrome_update",
        INSTALL: "install",
        SHARED_MODULE_UPDATE: "shared_module_update",
        UPDATE: "update",
      },
      OnRestartRequiredReason: {
        APP_UPDATE: "app_update",
        OS_UPDATE: "os_update",
        PERIODIC: "periodic",
      },
      PlatformArch: {
        ARM: "arm",
        ARM64: "arm64",
        MIPS: "mips",
        MIPS64: "mips64",
        X86_32: "x86-32",
        X86_64: "x86-64",
      },
      PlatformNaclArch: {
        ARM: "arm",
        MIPS: "mips",
        MIPS64: "mips64",
        X86_32: "x86-32",
        X86_64: "x86-64",
      },
      PlatformOs: {
        ANDROID: "android",
        CROS: "cros",
        LINUX: "linux",
        MAC: "mac",
        OPENBSD: "openbsd",
        WIN: "win",
      },
      RequestUpdateCheckStatus: {
        NO_UPDATE: "no_update",
        THROTTLED: "throttled",
        UPDATE_AVAILABLE: "update_available",
      },
    },
    csi: () => {},
    loadTimes: () => {},
  });
  Object.defineProperty(window, "screen", {
    configurable: true,
    value: {
      width: 1920,
      height: 1080,
      availWidth: 1920,
      availHeight: 1040,
      availLeft: 0,
      availTop: 0,
      colorDepth: 24,
      pixelDepth: 24,
    },
  });

  window.document.body.innerHTML =
    '<div id="capture-container"><div id="captcha-element"></div><button id="button"></button><div id="_umfp"></div></div>';
  for (const [name, content] of [
    ["aliyun_waf_aa", options.metaAa],
    ["aliyun_waf_bb", options.metaBb],
  ] as const) {
    if (!content) continue;
    const meta = window.document.createElement("meta");
    meta.setAttribute("name", name);
    meta.setAttribute("content", content);
    window.document.head.appendChild(meta);
  }
  if (options.textarea) {
    const textarea = window.document.createElement("textarea");
    textarea.id = "aliyun_waf_fa9faf9f45";
    textarea.style.display = "none";
    textarea.value = options.textarea;
    window.document.body.appendChild(textarea);
  }

  const happyWindow = window as HappyDomWindow;
  const canvasConstructor = happyWindow.HTMLCanvasElement;
  if (canvasConstructor) {
    Object.defineProperty(canvasConstructor.prototype, "getContext", {
      configurable: true,
      writable: true,
      value: function getContext(this: unknown, type: unknown) {
        return makeCanvasContext(this, type);
      },
    });
    Object.defineProperty(canvasConstructor.prototype, "toDataURL", {
      configurable: true,
      writable: true,
      value: function toDataURL() {
        return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      },
    });
    Object.defineProperty(canvasConstructor.prototype, "toBlob", {
      configurable: true,
      writable: true,
      value: function toBlob(
        this: unknown,
        callback: (blob: unknown) => void,
      ) {
        if (typeof callback === "function") {
          const BlobConstructor = happyWindow.Blob ?? Blob;
          callback(new BlobConstructor(["canvas"], { type: "image/png" }));
        }
      },
    });
  }
  try {
    if (happyWindow.OffscreenCanvas) {
      Object.defineProperty(
        happyWindow.OffscreenCanvas.prototype,
        "getContext",
        {
          configurable: true,
          writable: true,
          value: function getContext(this: unknown, type: unknown) {
            return makeCanvasContext(this, type);
          },
        },
      );
    }
  } catch {
    // OffscreenCanvas may be unavailable.
  }

  const elementPrototype =
    happyWindow.HTMLElement?.prototype ??
    (Object.getPrototypeOf(window.document.body) as object);
  for (const [property, fallback] of [
    ["offsetWidth", 300],
    ["clientWidth", 300],
    ["offsetHeight", 40],
    ["clientHeight", 40],
    ["scrollWidth", 300],
    ["scrollHeight", 40],
  ] as const) {
    try {
      Object.defineProperty(elementPrototype, property, {
        configurable: true,
        get(this: HTMLElement) {
          if (
            this === window.document.documentElement ||
            this === window.document.body
          ) {
            if (property.includes("Width")) return 1284;
            if (property.includes("Height")) return 755;
          }
          if (this.id === "aliyunCaptcha-sliding-slider") return 40;
          if (this.id === "aliyunCaptcha-sliding-body") {
            return property.includes("Width") ? 320 : 40;
          }
          return fallback;
        },
      });
    } catch {
      // Some element properties cannot be redefined.
    }
  }
  Object.defineProperty(elementPrototype, "getBoundingClientRect", {
    configurable: true,
    writable: true,
    value: function getBoundingClientRect(this: HTMLElement) {
      if (this.id === "aliyunCaptcha-sliding-slider") {
        return {
          x: 464,
          y: 270.46875,
          left: 464,
          top: 270.46875,
          width: 40,
          height: 40,
          right: 504,
          bottom: 310.46875,
          toJSON() {
            return this;
          },
        };
      }
      if (
        this.id === "aliyunCaptcha-sliding-body" ||
        this.id === "aliyunCaptcha-sliding-wrapper"
      ) {
        return {
          x: 464,
          y: 270.46875,
          left: 464,
          top: 270.46875,
          width: 320,
          height: 40,
          right: 784,
          bottom: 310.46875,
          toJSON() {
            return this;
          },
        };
      }
      return {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: 300,
        height: 40,
        right: 300,
        bottom: 40,
        toJSON() {
          return this;
        },
      };
    },
  });

  let scriptQueue: Promise<void> = Promise.resolve();
  let feilinWrapped = false;
  const wrapFeiLin = () => {
    const feilin = getWindowValue(window, "FEILIN");
    if (
      feilinWrapped ||
      !isRecord(feilin) ||
      typeof feilin["initFeiLin"] !== "function"
    ) {
      return;
    }
    feilinWrapped = true;
    const original = feilin["initFeiLin"] as (
      this: unknown,
      config: unknown,
      callback: unknown,
    ) => unknown;
    feilin["initFeiLin"] = function initFeiLin(
      this: unknown,
      config: unknown,
      callback: unknown,
    ) {
      const wrappedCallback = function wrappedFeiLinCallback(
        this: unknown,
        state: string,
        ...args: unknown[]
      ) {
        if (state === "success") {
          setWindowValue(window, "__feilinReady", true);
          setWindowValue(window, "__feilinReadyAt", Date.now());
        }
        return typeof callback === "function"
          ? (callback as (...input: unknown[]) => unknown).apply(this, [
              state,
              ...args,
            ])
          : undefined;
      };
      return original.call(this, config, wrappedCallback);
    };
  };
  const evalInWindow = (code: string): void => {
    const evaluator = getWindowValue(window, "eval");
    if (typeof evaluator === "function") {
      (evaluator as (this: unknown, source: string) => unknown).call(
        window,
        code,
      );
    }
  };
  const enqueueScript = (value: string, element: HTMLElement): void => {
    scriptQueue = scriptQueue.then(async () => {
      if (isClosed()) return;
      try {
        const scriptUrl = new URL(value, options.url).href;
        let code = await options.fetchScript(scriptUrl);
        if (isClosed()) return;
        if (value.includes("/FeiLin/")) {
          const marker =
            "tX=B[rb+[tb][0](10,12)]((~tb?tb:0)(9,16))";
          const replacement =
            "tX=(function(){var __k=rb+[tb][0](10,12);var __a=(~tb?tb:0)(9,16);if(__k==='hasOwnProperty')return Object.prototype.hasOwnProperty.call(B,__a);return B[__k](__a)})()";
          if (code.includes(marker)) code = code.replace(marker, replacement);
          evalInWindow(code);
          wrapFeiLin();
        } else {
          evalInWindow(code);
        }
      } catch (error) {
        try {
          (
            element as HTMLElement & {
              onerror?: ((error: unknown) => void) | null;
            }
          ).onerror?.(error);
        } catch {
          // Script error callbacks are best-effort.
        }
      } finally {
        try {
          (
            element as HTMLElement & { onload?: (() => void) | null }
          ).onload?.();
        } catch {
          // Script load callbacks are best-effort.
        }
      }
    });
  };
  const originalCreateElement = window.document.createElement.bind(
    window.document,
  );
  Object.defineProperty(window.document, "createElement", {
    configurable: true,
    writable: true,
    value: function createElement(tag: string, ...args: unknown[]) {
      const element = (
        originalCreateElement as (
          this: Document,
          name: string,
          ...rest: unknown[]
        ) => HTMLElement
      ).call(window.document, tag, ...args);
      if (String(tag).toLowerCase() === "script") {
        let source = "";
        Object.defineProperty(element, "src", {
          configurable: true,
          get() {
            return source;
          },
          set(value: string) {
            source = String(value ?? "");
            if (source) enqueueScript(source, element);
          },
        });
      }
      return element;
    },
  });

  const fakeXhrFactory = function FakeXhrFactory() {
    return new FakeXhr(
      options,
      origin,
      browserUserAgent,
      chromeMajor,
      window,
      verifyState,
      isClosed,
    );
  };

  setWindowValue(
    window,
    "fetch",
    async function fetchStub(input: unknown): Promise<Response> {
      const url =
        typeof input === "string"
          ? input
          : (input as { url?: string } | null)?.url;
      if (typeof url === "string" && url.startsWith("data:")) {
        const comma = url.indexOf(",");
        const metadata = comma < 0 ? "" : url.slice(5, comma);
        const payload = comma < 0 ? "" : url.slice(comma + 1);
        const mime = metadata.split(";")[0] || "application/octet-stream";
        const bytes = /;base64/i.test(metadata)
          ? Buffer.from(payload, "base64")
          : Buffer.from(decodeURIComponent(payload), "utf8");
        const ResponseCtor = (window as HappyDomWindow).Response ?? Response;
        return new ResponseCtor(new Uint8Array(bytes), {
          status: 200,
          headers: { "content-type": mime },
        });
      }
      throw new Error("External fetch is disabled in the WAF solver");
    },
  );
  setWindowValue(window, "__feilinReady", false);
  setWindowValue(window, "__feilinReadyAt", 0);

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    aborted = true;
    options.signal?.removeEventListener("abort", onAbort);
    clearScheduledWork();
    scriptQueue = Promise.resolve();
    const happyDom = (window as HappyDomWindow).happyDOM;
    try {
      await happyDom?.close?.();
    } catch {
      // The window may already be closed.
    }
  };

  return {
    window,
    installXhr() {
      setWindowValue(window, "XMLHttpRequest", fakeXhrFactory);
    },
    hasVerifyRequest: () => verifyState.requested,
    close,
  };
}
