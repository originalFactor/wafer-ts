# wafer-ts

面向 Node.js（`>=18`）与 Bun 的反检测 HTTP 客户端。`wafer-ts` 明确受
[Python wafer](https://github.com/Averyy/wafer) 启发，采用 Apache-2.0
许可，但它是独立的 TypeScript 包，不是 Python 包。指纹能力保留在可插拔的
transport 中（默认懒加载可选依赖 `impit`，可选 `node-wreq`，或注入任意
fetch）；`wafer-ts` 自身提供带类型的挑战检测、solver 注册表、RFC 6265
cookie jar、重试，以及只重放一次的请求流水线。

## 安装

```bash
npm install wafer-ts impit
```

`impit` 是默认 transport，为可选 peer dependency。其他可选依赖：

```bash
npm install wafer-ts node-wreq    # 另一套原生指纹 transport
npm install wafer-ts patchright   # 可选浏览器 solver
npx patchright install chromium
```

`wafer-ts` 核心没有必需的本地依赖，支持 Node `>=18` 与 Bun。`impit`
0.14.x、`node-wreq` 4.x 与 `patchright` 目前要求 Node `>=20`；在 Node 18
上请通过 `createFetchTransport(fetch)` 注入 fetch，或提供自定义
`Transport`。可选依赖通过动态 `import()` 懒加载，缺包时抛出带类型的
`BackendUnavailableError` / `BrowserSolverUnavailableError`，不会拖累安装或
导入阶段。

## 快速开始

```js
import { createClient, createFetchTransport } from "wafer-ts";

let calls = 0;

const mockFetch = async (url, init) => {
  calls += 1;
  if (calls === 1) {
    return new Response(
      "<html><script>var arg1 = '0123456789abcdef0123456789abcdef01234567'; acw_sc__v2();</script></html>",
      {
        status: 403,
        headers: {
          "content-type": "text/html",
          "set-cookie": "acw_tc=demo; Path=/",
        },
      },
    );
  }
  const cookie = new Headers(init?.headers).get("cookie") ?? "";
  if (
    !cookie.includes("acw_tc=demo") ||
    !cookie.includes("acw_sc__v2=d2c7186598ab1a508a4f6064e4fa746323ab17c6")
  ) {
    throw new Error(`missing replay cookies for ${url}: ${cookie}`);
  }
  return new Response("solved", {
    status: 200,
    headers: { "content-type": "text/plain" },
  });
};

const client = createClient({
  transport: createFetchTransport(mockFetch),
});

const response = await client.fetch("https://example.com/");
const text = await response.text();
console.log(text, response.status, response.ok, calls);
```

预期输出：

```text
solved 200 true 2
```

同一示例位于 `examples/quickstart.mjs`，CI 会在 `npm run build` 后运行
`npm run example:quickstart`，并在 Bun 下运行
`bun examples/quickstart.mjs`。

## 客户端选项

```ts
const client = createClient({
  transport: undefined,
  browser: "chrome",
  proxy: undefined,
  timeout: 30_000,
  headers: { "user-agent": "my-app" },
  cookieJar: true,
  retries: 0,
  retryDelayMs: 200,
  solveChallenges: true,
  detectBytes: 131_072,
  detectors: [],
  solvers: [],
  browserSolver: undefined,
});
```

| 选项 | 默认值 | 行为 |
| --- | --- | --- |
| `transport` | 懒加载 `impit` | 带 `fetch` 的 `Transport` 对象；用 `createFetchTransport` 包装的 fetch 函数；省略时使用 `createImpitTransport({ browser, proxy })`。 |
| `browser` | `"chrome"` | Impit profile；只用于默认 transport。可用名包括 `"chrome"`、`"chrome155"`、`"firefox"`。 |
| `proxy` | 省略 | 代理 URL；只用于默认 transport。 |
| `timeout` | `30000` ms | 单次 transport 操作超时；必须为正的有限数。与调用方 `signal` 联动；自身计时器触发时抛 `WaferTimeoutError`。 |
| `headers` | 无 | 默认 header，按大小写不敏感合并到每个请求。请求 header 覆盖默认值；默认 header 排在前；Record/tuple 输入尽量保留大小写。 |
| `cookieJar` | `true` | `true`/省略时创建持久 jar，暴露为 `client.cookies`；传入 `CookieJar` 实例时复用并暴露；`false` 时 `client.cookies` 为 null，每次顶层 `fetch` 创建临时 jar，在该次调用的重试、solver 与重放间共享。 |
| `retries` | `0` | transport 抛错或状态码为 `408`、`429`、`500`、`502`、`503`、`504` 时的普通重试次数。决定重试前先执行挑战检测。 |
| `retryDelayMs` | `200` ms | 退避基数；每次普通重试等待 `min(retryDelayMs * 2^retryIndex, 2000)` ms，可被中止。 |
| `solveChallenges` | `true` | 为 `false` 时不读取响应体做检测，也不运行 solver 或重放；普通重试仍有效。 |
| `detectBytes` | `131072` | 从响应 clone 读取用于检测的最大字节数。 |
| `detectors` | `[]` | 自定义 detector 在内置 detector（`acw`、`baxia`、`cloudflare`）之前运行；首个非 null、非空 challenge 生效。 |
| `solvers` | `[]` | 自定义 solver 在内置 ACW、Baxia、Cloudflare solver 之后注册，按 challenge 覆盖映射。 |
| `browserSolver` | 懒加载 `patchright` | 自定义 `BrowserSolver`；`false` 禁用浏览器求解，Cloudflare 将以 `ERR_BROWSER_REQUIRED` 失败。 |

非法数值选项抛 `RangeError`；非法 transport 抛 `TypeError`；solver
注册时 `id` 为空或 `challenges` 为空会抛 `TypeError`。

客户端方法：`fetch`、`get`、`delete`、`head`、`options`、`post`、`put`、
`patch`、`close`。`post`/`put`/`patch` 接受可重放 body（`string`、
`URLSearchParams`、`Blob`、`FormData`、`ArrayBuffer`、`ArrayBufferView` 或
`null`）。重试与唯一一次重放会原样复用 body；不接受流式 body。`close()`
之后再请求会抛 code 为 `ERR_CLIENT_CLOSED` 的 `WaferError`；`close()` 只调用
一次 `transport.close()`。

## 响应与元数据

每次请求返回 `WaferResponse`：

- `status`、`statusText`、`ok`、`headers`、`body`（流或 null）、`url`
  （后端返回空 URL 时回退为实际请求 URL）。
- `text()`、`json<T>()`、`arrayBuffer()`、`bytes()`（后端支持时委托，否则
  包装 `arrayBuffer()`）以及 `clone()`。
- `wafer: WaferResponseMeta`：
  - `initialChallenge`：首次响应检测到的 challenge，或 `null`。
  - `challenge`：重放后的最终响应仍检测到的 challenge，或 `null`。仍被
    挑战的重放响应会正常返回而不抛出，且 `replayed: true`。
  - `solver`：处理首次 challenge 的 solver id，或 `null`。
  - `replayed`：是否在求解后重放过一次。
  - `retries`：实际使用的普通重试次数。

流水线从 `response.clone()` 读取有上限的 body 前缀，因此返回给调用方的
响应体仍可读取。无 body 的响应（`HEAD`、`204`、`304` 或没有 body 流）使用
空前缀。普通重试的状态判断不会覆盖已检测到的 challenge：可重试状态同时是
challenge 时进入 solver 分支。

## Cookie

`CookieJar` 是无依赖、内存中的 RFC 6265 子集实现：

- 优先通过 `headers.getSetCookie()` 逐条读取多个 `Set-Cookie`；否则仅在
  逗号后开始新 `name=` 对的位置拆分合并 header。格式错误的条目会被忽略。
- 每个返回响应的 cookie 都在检测/求解前写入，作用域使用
  `response.url || requestUrl`。
- 未提供 `Domain` 时为 host-only cookie；带 `Domain` 时接受精确主机或子域，
  拒绝无关域。`Path` 默认按 RFC 6265 default-path。`Secure` cookie 仅用于
  `https:`。
- `Max-Age`（整数秒）优先于 `Expires`；`Max-Age <= 0` 删除同键已有 cookie；
  无效 `Expires` 视为会话 cookie；已过期时不保存或删除已有 cookie，读取时
  惰性删除过期项。
- `getCookies(url)` 返回匹配 cookie 的副本，按路径最长优先、创建顺序排序；
  `getCookie(name, url)` 返回副本；`getCookieHeader(url)` 用 `"; "` 拼接
  `name=value`；`clear()` 清空 jar。

激活 jar 时，发出的请求头先包含该 URL 匹配的 jar cookie，再追加显式传入
`Cookie` 中名称未被 jar 覆盖的键值对（同名时 jar 优先）。重定向由
transport 自行处理，因此 jar 只能看到最终/返回响应上的 `Set-Cookie`，
中间重定向响应设置的 cookie 不会捕获。jar 仅存于内存，不跨进程共享，
也不持久化。

## 检测、求解与重试

内置 detector 顺序为 `acwDetector`、`baxiaDetector`、`cloudflareDetector`，
排在自定义 `detectors` 之后。检测输入包含状态码、headers、URL、body 前缀
与 `truncated` 标记。

| Challenge | 检测 | 内置 solver | 限制 |
| --- | --- | --- | --- |
| `acw` | 可执行内联 JavaScript 同时包含 `acw_sc__v2` 与合法的 40+ 位十六进制 `var arg1` 赋值；不限制状态码。 | `acw-sc-v2`：纯 JS shuffle + XOR，返回 `acw_sc__v2` cookie；重放一次。 | 正文、`pre` 或数据块中的引用不算。 |
| `baxia` | 状态 200/403/429/503 且包含 `RGV587`；或状态 200 且包含 TMD 标记（`/_____tmd_____/punish`、`_____tmd_____`、`x5sec`），并命中阿里系域名、`bxpunish: 1`，或具备结构性 punish 加载/导航目标。 | `baxia-warm`：向站点根路径 `/` 发一次原始 GET，让 `acw_tc`/`cna` 等首页 cookie 进入 jar，然后流水线重放原始请求。 | 未实现滑块、签名与验证码。已在 `/` 上或首页仍失败/被挑战时返回 `requiresBrowser: true`（`ERR_BROWSER_REQUIRED`），需自定义或浏览器 solver 处理后续步骤。 |
| `cloudflare` | 任意状态 `cf-mitigated` 含 `challenge`；或 403/429/503 且包含 `just a moment`、`cf-chl`、`window._cf_chl_opt`、`_cf_chl_ctx`、id 恰为 `challenge-form` 的元素、Turnstile 标记，或后面不紧跟 `/scripts/jsd/` 的 `challenge-platform`。 | `cloudflare-browser`：可选浏览器 solver（默认懒加载 `patchright`）返回 cookie（主要是 `cf_clearance`）；重放一次。 | 尽力而为的浏览器通过；不点击交互式验证码，不使用持久 profile。仅含 JSD 遥测 beacon、普通 200 页面上的 Turnstile、Error 1020/origin 拦截页不会误判。 |

Akamai、DataDome、Kasada、PerimeterX 等其他 WAF 未内置；需要时通过自定义
`ChallengeDetector` 与 `Solver` 扩展（见下文）。

检测到 challenge 且启用求解时：

1. 挑战响应的 `Set-Cookie` 已先写入 jar。
2. 已注册 solver 运行一次，拿到 `SolverContext`（`challenge`、`url`、
   `response: DetectionInput`、`cookies`、`signal`，以及 `request()` 辅助
   方法：用当前客户端 headers、jar 与 timeout 发一次原始 transport 请求，
   记录 cookie，但不检测、不重试）。
3. 求解返回的 cookie 按顺序写入（`CookieToSet.url` 为空时使用 `ctx.url`），
   然后用默认 headers、原始请求 headers 与更新后的 jar 重建 headers，
   对原始 method、URL、body **恰好重放一次**。重放使用新的超时，不做普通
   重试，也不再求解或重放。
4. `unsolved` 会抛 `ChallengeSolveError`：`requiresBrowser` 为 true 时 code
   为 `ERR_BROWSER_REQUIRED`，否则为 `ERR_SOLVER_FAILED`。没有 solver 时抛
   `ERR_NO_SOLVER`。solver 抛出的 `WaferError` 子类（例如
   `BrowserSolverUnavailableError`）原样透传；其他异常包装为带 `cause` 的
   `ERR_SOLVER_FAILED`。`ChallengeSolveError.response` 附带被挑战的响应。

普通重试使用 `min(retryDelayMs * 2^retryIndex, 2000)`，只覆盖初始
transport 尝试。transport 抛错会重试，除非调用方 signal 已中止；单次操作
超时视为可重试。重试耗尽后原样抛出错误（客户端自身计时器对应
`WaferTimeoutError`）。

## 编写 detector 与 solver

```ts
import {
  createClient,
  type ChallengeDetector,
  type DetectionInput,
  type Solver,
  type SolverContext,
  type SolverResult,
} from "wafer-ts";

const detector: ChallengeDetector = {
  name: "my-gate",
  detect(input: DetectionInput) {
    return input.status === 403 && input.body.includes("my-gate")
      ? "my-gate"
      : null;
  },
};

const solver: Solver = {
  id: "my-gate-cookie",
  challenges: ["my-gate"],
  async solve(context: SolverContext): Promise<SolverResult> {
    const value = /my_gate=([a-z0-9]+)/.exec(context.response.body)?.[1];
    if (!value) {
      return { status: "unsolved", reason: "marker not found" };
    }
    return {
      status: "solved",
      cookies: [
        { setCookie: `my_gate=${value}; Path=/`, url: context.url },
      ],
    };
  },
};

const client = createClient({
  detectors: [detector],
  solvers: [solver],
});
```

注册规则：

- `detectors` 按数组顺序先于内置 detector 运行；返回 `null`、`""` 或其他
  假值不会中止检测，首个非空字符串结果生效。
- solver 的 `challenges` 中每个 challenge 都映射到该 solver；后注册的映射
  按 challenge 覆盖之前的。内置 solver 按 ACW、Baxia、Cloudflare 顺序注册，
  随后注册 `options.solvers`，所以你的 solver 只覆盖其列出的 challenge。
- 也可直接使用 `SolverRegistry`：`register(solver)` 返回注册表，
  `get(challenge)` 返回当前 solver，`list()` 按注册顺序返回去重后的
  solver。`id` 为空或 `challenges` 为空会抛 `TypeError`。
- 若只想让 challenge 通过而不额外写 cookie（例如已通过
  `context.request()` 预热 jar），返回 `{ status: "solved" }`。
- 若需要浏览器，返回
  `{ status: "unsolved", requiresBrowser: true, reason: "..." }`，流水线会
  转为 code 为 `ERR_BROWSER_REQUIRED` 的 `ChallengeSolveError`。

## 浏览器 solver

`createPatchrightBrowserSolver(options?)` 返回用于 Cloudflare 的懒加载
`BrowserSolver`。构造时不导入模块、不启动浏览器；首次 `solve()` 才动态
导入 `patchright`。

```ts
import { createClient, createPatchrightBrowserSolver } from "wafer-ts";

const client = createClient({
  browserSolver: createPatchrightBrowserSolver({
    headless: false,
    channel: "chrome",
    timeoutMs: 60_000,
  }),
});
```

| 选项 | 默认值 | 行为 |
| --- | --- | --- |
| `headless` | `true` | 是否无头运行浏览器。 |
| `channel` | 省略 | Playwright channel，例如 `"chrome"`；省略时用自带 Chromium。真实站点建议 `{ headless: false, channel: "chrome" }`。 |
| `proxy` | 省略 | `http(s)` 或 `socks5` 代理 URL，解析为 Playwright `{ server, username?, password? }`。 |
| `timeoutMs` | `60000` | 总求解截止时间；每 250 ms 轮询，调用方 signal 中止时关闭浏览器。 |

调用 `solve()` 时：

- 用 `input.cookies` 播种 context：host-only cookie 用
  scheme/host/path 构造的 URL；域 cookie 使用 `.domain`；`expiresAt`
  转成秒级时间戳，会话 cookie 用 `-1`。
- 以 `waitUntil: "domcontentloaded"` 和剩余超时导航到 `input.url`。
- 轮询至截止时间：仅当该 URL 存在非空 `cf_clearance` cookie，且页面 HTML
  不再匹配 Cloudflare 挑战正文标记时视为成功。
- 返回该 URL 的全部 context cookie 作为 `CookieToSet[]`（`name=value;
  Path=...`，仅当 Playwright 返回以点开头的 domain 时带 `Domain`，`expires
  > 0` 时带 `Expires`，存在时带 `HttpOnly`、`Secure`、`SameSite`）。
- 在 `finally` 中始终关闭 context 与 browser。

安装说明：`npm install patchright` 与
`npx patchright install chromium`。若模块导入失败，求解会抛
`BrowserSolverUnavailableError`（`ERR_BROWSER_SOLVER_UNAVAILABLE`），消息
包含 `patchright`、安装命令以及自定义 `browserSolver` 备选方案。超时抛
code 为 `ERR_BROWSER_SOLVE_TIMEOUT` 的 `WaferError`；调用方中止时抛携带原因
的 `WaferError`（`ERR_BROWSER_SOLVE_ABORTED` 或原样重抛的 `WaferError`
原因）。该 solver 只做尽力而为的 Turnstile/Cloudflare clearance，不点击
交互式验证码，不使用持久 profile。设置 `browserSolver: false` 时，
Cloudflare 会以 `ERR_BROWSER_REQUIRED` 失败。

## Transport

```ts
import {
  createClient,
  createFetchTransport,
  createImpitTransport,
  createNodeWreqTransport,
} from "wafer-ts";

const impit = createImpitTransport({
  browser: "chrome",
  proxy: "http://user:pass@localhost:8080",
  followRedirects: true,
  maxRedirects: 5,
  ignoreTlsErrors: false,
});

const wreq = createNodeWreqTransport({ browser: "chrome_149" });
const fetchTransport = createFetchTransport(globalThis.fetch);
const client = createClient({ transport: impit });
```

- `createFetchTransport(fetchImpl?)`：使用运行时 `fetch` 或注入的 fetch
  函数；都不存在时抛 `BackendUnavailableError`。
- `createImpitTransport(options?)`：懒导入 `impit`，记忆化
  `new Impit({ browser, proxyUrl, followRedirects, maxRedirects,
  ignoreTlsErrors })`（undefined 字段省略），转发 `method`、有序 header
  tuple、`body`、`signal` 与 `redirect`。缺包或加载失败抛带
  `npm install impit` 提示的 `BackendUnavailableError`，并推荐
  `createFetchTransport(fetch)`。
- `createNodeWreqTransport(options?)`：懒导入 `node-wreq`，记忆化
  `createClient({ browser, proxy })`（undefined 字段省略）。其 profile 名
  形如 `"chrome_149"`，可用其 `getProfiles()` 查询。`close()` 调用
  `client.close()`。缺模块时抛包含 `npm install node-wreq` 的
  `BackendUnavailableError`。
- 不会向 transport 传 cookie jar；`wafer-ts` 通过请求 header 与响应
  `Set-Cookie` 解析自行管理 cookie。
- `TransportRequest.headers` 是有序 `[name, value][]`，保留调用方大小写。
  各 transport 直接映射（`fetch` 包装成 `Headers`；`impit`/`node-wreq`
  接收 tuple）。
- 重定向由 transport 管理；只捕获返回/最终响应的 cookie。`redirect` 在
  定义时转发。自定义 transport 实现 `{ name, fetch(request), close?() }`。

## 错误

| 类 | Code | 场景 |
| --- | --- | --- |
| `WaferError` | `ERR_WAFER` 或传入 code | 基类；也用于 `ERR_CLIENT_CLOSED`、`ERR_ABORTED`、`ERR_BACKEND_RESPONSE`、`ERR_BROWSER_SOLVE_FAILED`、`ERR_BROWSER_SOLVE_TIMEOUT`、`ERR_BROWSER_SOLVE_ABORTED`。 |
| `BackendUnavailableError` | `ERR_BACKEND_UNAVAILABLE` | 可选 transport 后端或全局 fetch 不可用。 |
| `BrowserSolverUnavailableError` | `ERR_BROWSER_SOLVER_UNAVAILABLE` | 可选 `patchright` 浏览器 solver 不可用。 |
| `WaferTimeoutError` | `ERR_TIMEOUT` | transport 操作超过 `timeout` 或浏览器求解超时。 |
| `ChallengeSolveError` | `ERR_NO_SOLVER` | 检测到 challenge 但没有注册 solver。 |
| `ChallengeSolveError` | `ERR_SOLVER_FAILED` | solver 返回无 `requiresBrowser` 的 `unsolved`，或抛出非 `WaferError`。 |
| `ChallengeSolveError` | `ERR_BROWSER_REQUIRED` | solver 返回带 `requiresBrowser: true` 的 `unsolved`（例如 Baxia 预热失败或 Cloudflare 禁用浏览器求解）。 |

所有 `WaferError` 都有 `code: string` 与可选 `cause`。
`ChallengeSolveError` 还包含 `challenge`、`url`、`solverId`、
`requiresBrowser`、`response`（`WaferResponse | null`）。

## 署名与免责声明

`wafer-ts` 采用 Apache-2.0 许可，派生自同样采用 Apache-2.0 的
[Python wafer](https://github.com/Averyy/wafer)。ACW SC v2 算法、
Baxia/Cloudflare 检测说明以及引用的测试夹具均在 `NOTICE`、源码注释和
`test/fixtures/README.md` 中署名。

请仅对自有或已获授权的系统使用 `wafer-ts`。它是尽力而为的反检测工具，
不保证绕过任意 WAF。欢迎通过 pull request 贡献 solver 与改进。
