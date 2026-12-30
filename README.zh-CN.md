<a id="readme-top"></a>

<!-- PROJECT SHIELDS -->
[![Contributors][contributors-shield]][contributors-url]
[![Forks][forks-shield]][forks-url]
[![Stargazers][stars-shield]][stars-url]
[![Issues][issues-shield]][issues-url]
[![License][license-shield]][license-url]
[![Node.js][node-shield]][node-url]
[![Bun][bun-shield]][bun-url]
[![TypeScript][typescript-shield]][typescript-url]

<!-- PROJECT LOGO -->
<br />
<div align="center">
  <a href="https://github.com/originalFactor/wafer-ts">
    <img src="icon-band.svg" alt="wafer-ts logo" width="360" height="96">
  </a>

  <p align="center">
    面向 Node.js（18+）与 Bun 的反检测 HTTP 客户端，提供带类型的挑战检测、
    solver 注册表、RFC 6265 cookie jar、重试以及只重放一次的请求流水线。
    <br />
    <a href="#使用"><strong>浏览文档 »</strong></a>
    <br />
    <br />
    <a href="https://github.com/originalFactor/wafer-ts">GitHub 仓库</a>
    &middot;
    <a href="https://github.com/originalFactor/wafer-ts/issues/new?labels=bug">报告 Bug</a>
    &middot;
    <a href="https://github.com/originalFactor/wafer-ts/issues/new?labels=enhancement">请求新功能</a>
    &middot;
    <a href="README.md">English</a>
  </p>
</div>

<!-- TABLE OF CONTENTS -->
<details>
  <summary>目录</summary>
  <ol>
    <li>
      <a href="#关于项目">关于项目</a>
      <ul>
        <li><a href="#技术栈">技术栈</a></li>
      </ul>
    </li>
    <li>
      <a href="#开始使用">开始使用</a>
      <ul>
        <li><a href="#前置要求">前置要求</a></li>
        <li><a href="#安装">安装</a></li>
      </ul>
    </li>
    <li>
      <a href="#使用">使用</a>
      <ul>
        <li><a href="#快速上手">快速上手</a></li>
        <li><a href="#客户端选项">客户端选项</a></li>
        <li><a href="#响应与元数据">响应与元数据</a></li>
        <li><a href="#cookie">Cookie</a></li>
        <li><a href="#检测求解与重试">检测、求解与重试</a></li>
        <li><a href="#编写-detector-与-solver">编写 detector 与 solver</a></li>
        <li><a href="#浏览器-solver">浏览器 solver</a></li>
        <li><a href="#transport">Transport</a></li>
        <li><a href="#错误">错误</a></li>
      </ul>
    </li>
    <li><a href="#路线图">路线图</a></li>
    <li><a href="#贡献">贡献</a></li>
    <li><a href="#许可证">许可证</a></li>
    <li><a href="#联系">联系</a></li>
    <li><a href="#免责声明">免责声明</a></li>
    <li><a href="#致谢">致谢</a></li>
  </ol>
</details>

<!-- ABOUT THE PROJECT -->
## 关于项目

`wafer-ts` 是面向 Node.js（`>=18`）与 Bun 的反检测 HTTP 客户端。它是独立的
TypeScript 包，不是 Python 包，明确受
[Python wafer](https://github.com/Averyy/wafer) 启发并采用 Apache-2.0
许可。指纹能力保留在可插拔的 transport 中（默认懒加载可选依赖 `impit`，
可选 `node-wreq`，或注入任意 fetch）；`wafer-ts` 自身提供带类型的挑战检测、
solver 注册表、RFC 6265 cookie jar、重试，以及只重放一次的请求流水线。

为什么选择 `wafer-ts`：
* **指纹与流水线解耦。** 原生 TLS/HTTP 指纹封装在精简的 `Transport` 契约后，
  切换后端无需重写请求逻辑。
* **感知 challenge 的流水线。** 内置 ACW、Aliyun WAF、Baxia 与 Cloudflare
  detector，配合 solver 注册表；写入 cookie 并应用 solver 的重放覆盖后，
  对请求恰好重放一次。
* **关键细节可靠。** 有序且保留大小写的 header、务实的 RFC 6265 cookie
  语义、有上限的 body 前缀检测，以及带稳定 code 的类型化错误。
* **无必需本地依赖。** 可选依赖（`impit`、`node-wreq`、`happy-dom`、
  `patchright`）按需懒加载，缺包时抛出带类型且可操作的错误，因此在
  Node `>=18` 或 Bun 上均可安装和导入。
* **类型化扩展能力。** 自定义 detector、solver、transport 与可选浏览器
  solver 通过公开接口接入。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

### 技术栈

* [![TypeScript][typescript-shield]][typescript-url]
* [![Node.js][node-shield]][node-url]
* [![Bun][bun-shield]][bun-url]
* [![impit][impit-shield]][impit-url]
* [![node-wreq][node-wreq-shield]][node-wreq-url]
* [![patchright][patchright-shield]][patchright-url]

核心运行时没有必需依赖。`tsdown` 构建 ESM、CJS 与类型声明；Vitest 运行
确定性的离线测试套件；GitHub Actions 在 Node 22 上运行检查，在 Node 24 上
构建和发布 tag 版本。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<!-- GETTING STARTED -->
## 开始使用

### 前置要求

* Node.js `>=18` 或 Bun。
* 仓库开发使用 Node 22 与 `package.json` 中锁定版本的 pnpm。仓库提交了
  `pnpm-lock.yaml`，CI 使用 `pnpm install --frozen-lockfile`。
* 可选本地依赖 —— `impit` 0.14.x、`node-wreq` 4.x 与 `patchright` 目前要求
  Node `>=20`；`happy-dom` 用于内置 Aliyun WAF 验证码 solver。在 Node 18 上
  请通过 `createFetchTransport(fetch)` 注入 fetch，或提供自定义 `Transport`。

### 安装

```bash
npm install wafer-ts impit
```

`impit` 是默认 transport，为可选 peer dependency。其他可选依赖：

```bash
npm install wafer-ts node-wreq    # 另一套原生指纹 transport
npm install wafer-ts happy-dom    # Aliyun WAF 验证码 DOM solver
npm install wafer-ts patchright   # 可选浏览器 solver
npx patchright install chromium
```

`wafer-ts` 核心没有必需的本地依赖，支持 Node `>=18` 与 Bun。可选依赖通过
动态 `import()` 懒加载，缺包时抛出带类型的
`BackendUnavailableError` / `BrowserSolverUnavailableError`，不会在安装或
导入阶段失败。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<!-- USAGE EXAMPLES -->
## 使用

### 快速上手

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

同一示例位于
[`examples/quickstart.mjs`](https://github.com/originalFactor/wafer-ts/blob/main/examples/quickstart.mjs)，
CI 会在 `pnpm run build` 后运行 `pnpm run example:quickstart`。也可以在 Bun
下运行 `bun examples/quickstart.mjs`。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

### 客户端选项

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
| `detectors` | `[]` | 自定义 detector 在内置 detector（`acw`、`aliyun-waf`、`baxia`、`cloudflare`）之前运行；首个非 null、非空 challenge 生效。 |
| `solvers` | `[]` | 自定义 solver 在内置 ACW、Aliyun WAF、Baxia、Cloudflare solver 之后注册，按 challenge 覆盖映射。 |
| `browserSolver` | 懒加载 `patchright` | 自定义 `BrowserSolver`；`false` 禁用浏览器求解，Cloudflare 将以 `ERR_BROWSER_REQUIRED` 失败。 |

非法数值选项抛 `RangeError`；非法 transport 抛 `TypeError`；solver
注册时 `id` 为空或 `challenges` 为空会抛 `TypeError`。

客户端方法：`fetch`、`get`、`delete`、`head`、`options`、`post`、`put`、
`patch`、`close`。`post`/`put`/`patch` 接受可重放 body（`string`、
`URLSearchParams`、`Blob`、`FormData`、`ArrayBuffer`、`ArrayBufferView` 或
`null`）。重试与唯一一次重放会原样复用 body；不接受流式 body。`close()`
之后再请求会抛 code 为 `ERR_CLIENT_CLOSED` 的 `WaferError`；`close()` 只调用
一次 `transport.close()`。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

### 响应与元数据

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

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

### Cookie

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

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

### 检测、求解与重试

内置 detector 顺序为 `acwDetector`、`aliyunWafDetector`、`baxiaDetector`、
`cloudflareDetector`，排在自定义 `detectors` 之后。检测输入包含状态码、
headers、URL、body 前缀与 `truncated` 标记。

| Challenge | 检测 | 内置 solver | 限制 |
| --- | --- | --- | --- |
| `acw` | 可执行内联 JavaScript 同时包含 `acw_sc__v2` 与合法的 40+ 位十六进制 `var arg1` 赋值；不限制状态码。 | `acw-sc-v2`：纯 JS shuffle + XOR，返回 `acw_sc__v2` cookie；重放一次。 | 正文、`pre` 或数据块中的引用不算。 |
| `aliyun-waf` | 包含 `aliyun_waf_` 标记及 `requestInfo` 对象（含字符串 `sceneId`、`token`、`traceid` 字段）的验证码页面；不限制状态码。传统 ACW 页面仍由 `acw` 检测。 | `aliyun-waf`：纯 JS 计算 ACW cookie；验证码则使用有上限的 `happy-dom` 环境完成滑块验证，返回 WAF cookie、重放查询参数（`u_atoken`、`u_asig`、`u_aref`、`alichlgref`），并在存在时解码 POST 表单数据。 | 验证码求解需要可选依赖 `happy-dom`。挑战 HTML 上限 2 MiB，WAF 状态最多保留 128 个 origin、每个 origin 64 个 cookie，空闲 30 分钟过期，最多同时运行两个验证码求解。 |
| `baxia` | 状态 200/403/429/503 且包含 `RGV587`；或状态 200 且在任意站点上包含 TMD 标记（`/_____tmd_____/punish`、`_____tmd_____`、`x5sec`），并带有 `bxpunish: 1` 或结构性 punish 加载、导航、组件或配置目标。 | `baxia-warm`：向站点根路径 `/` 发一次原始 GET，让 `acw_tc`/`cna` 等首页 cookie 进入 jar，然后流水线重放原始请求。 | 未实现滑块、签名与验证码。已在 `/` 上或首页仍失败/被挑战时返回 `requiresBrowser: true`（`ERR_BROWSER_REQUIRED`），需自定义或浏览器 solver 处理后续步骤。 |
| `cloudflare` | 任意状态 `cf-mitigated` 含 `challenge`；或 403/429/503 且包含 `just a moment`、`cf-chl`、`window._cf_chl_opt`、`_cf_chl_ctx`、id 恰为 `challenge-form` 的元素、Turnstile 标记，或后面不紧跟 `/scripts/jsd/` 的 `challenge-platform`。 | `cloudflare-browser`：可选浏览器 solver（默认懒加载 `patchright`）返回 cookie（主要是 `cf_clearance`）；重放一次。 | 尽力而为的浏览器通过，可选点击 Turnstile 复选框；不支持图片/音频验证码或持久 profile。仅含 JSD 遥测 beacon、普通 200 页面上的 Turnstile、Error 1020/origin 拦截页不会误判。 |

Akamai、DataDome、Kasada、PerimeterX 等其他 WAF 未内置；需要时通过自定义
`ChallengeDetector` 与 `Solver` 扩展（见下文）。

直接集成 fetch 时，`withWaf(input, init?, options?)` 为兼容 fetch 的函数提供
与客户端相同的 detector 与 solver（ACW、Aliyun WAF、Baxia、Cloudflare）、
有界且按 origin 隔离的 WAF cookie 状态、求解与重放流程。`createWafState()`
用于创建独立状态容器；默认使用模块级状态，最多保留 128 个 origin，每个
origin 最多 64 个 cookie，容量已满时先移除空闲超过 30 分钟的 origin。该状态
只保存 WAF 相关 cookie（`acw_`、`ssxmod_`、`aliyungf_`、`_aliyunwaf_`、
`cf_clearance`、`__cf_bm`、`__cfruid`、`_cfuvid`、`cf_chl_`、`x5sec`、
`x5secdata`、`baxia`、`tmd`、`cna`），业务 cookie 不会进入共享状态。
`wafCookieHeader(url, state?)` 返回某个 URL 在状态中已缓存的 WAF `Cookie`
请求头，便于为不经过 `withWaf` 的请求附加 cookie。

`withWaf` 选项包括：`fetchImpl`（默认 `globalThis.fetch`）、`state`、自定义
`detectors`（先于内置 detector 运行）、自定义 `solvers`（在内置 solver 之后
注册）、`browserSolver`（默认懒加载 `patchright`；`false` 禁用浏览器求解）、
`maxAttempts`（每个请求的挑战轮数，默认 3）与 `detectBytes`（检测时读取的
HTML 字节数，默认 2 MiB）。请求体无法重放（例如流）时直接透传，不进行求解。

同时仍导出底层辅助函数：`withAliyunWaf`、`createAliyunWafFetch`、
`parseAliyunWafChallenge`、`solveAliyunWaf`、`createAliyunWafState`、
`computeAcwCookie`、`createWafBrowserUserAgent`、`requestWafHttp` 与
`createWafFetch`。

检测到 challenge 且启用求解时：

1. 挑战响应的 `Set-Cookie` 已先写入 jar。
2. 已注册 solver 运行一次，拿到 `SolverContext`（`challenge`、`url`、
   `response: DetectionInput`、`cookies`、`signal`，以及 `request()` 辅助
   方法：用当前客户端 headers、jar 与 timeout 发一次原始 transport 请求，
   记录 cookie，但不检测、不重试）。
3. 求解返回的 cookie 按顺序写入（`CookieToSet.url` 为空时使用 `ctx.url`）。
   求解结果还可以通过 `replay.url` 与 `replay.body` 覆盖重放目标；相对 URL
   按被挑战 URL 解析，`replay.body: null` 会清除 body。原始 method 与未覆盖
   的字段继续沿用，然后针对重放 URL 用默认 headers、原始请求 headers 与
   更新后的 jar 重建 headers，并**恰好重放一次**。重放使用新的超时，不做
   普通重试，也不再求解或重放。
4. `unsolved` 会抛 `ChallengeSolveError`：`requiresBrowser` 为 true 时 code
   为 `ERR_BROWSER_REQUIRED`，否则为 `ERR_SOLVER_FAILED`。没有 solver 时抛
   `ERR_NO_SOLVER`。solver 抛出的 `WaferError` 子类（例如
   `BrowserSolverUnavailableError`）原样透传；其他异常包装为带 `cause` 的
   `ERR_SOLVER_FAILED`。`ChallengeSolveError.response` 附带被挑战的响应。

普通重试使用 `min(retryDelayMs * 2^retryIndex, 2000)`，只覆盖初始
transport 尝试。transport 抛错会重试，除非调用方 signal 已中止；单次操作
超时视为可重试。重试耗尽后原样抛出错误（客户端自身计时器对应
`WaferTimeoutError`）。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

### 编写 detector 与 solver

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
  按 challenge 覆盖之前的。内置 solver 按 ACW、Aliyun WAF、Baxia、
  Cloudflare 顺序注册，随后注册 `options.solvers`，所以你的 solver 只覆盖
  其列出的 challenge。
- 也可直接使用 `SolverRegistry`：`register(solver)` 返回注册表，
  `get(challenge)` 返回当前 solver，`list()` 按注册顺序返回去重后的
  solver。`id` 为空或 `challenges` 为空会抛 `TypeError`。
- 若只想让 challenge 通过而不额外写 cookie（例如已通过
  `context.request()` 预热 jar），返回 `{ status: "solved" }`。
- 若要改变重放请求，在 solved 结果中加入
  `replay: { url?: string, body?: ReplayableBody | null }`。
- 若需要浏览器，返回
  `{ status: "unsolved", requiresBrowser: true, reason: "..." }`，流水线会
  转为 code 为 `ERR_BROWSER_REQUIRED` 的 `ChallengeSolveError`。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

### 浏览器 solver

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
    autoSolve: true,
  }),
});
```

| 选项 | 默认值 | 行为 |
| --- | --- | --- |
| `headless` | `true` | 是否无头运行浏览器。 |
| `channel` | 省略 | Playwright channel，例如 `"chrome"`；省略时用自带 Chromium。真实站点建议 `{ headless: false, channel: "chrome" }`。 |
| `proxy` | 省略 | `http(s)` 或 `socks5` 代理 URL，解析为 Playwright `{ server, username?, password? }`。 |
| `timeoutMs` | `60000` | 总求解截止时间；每 250 ms 轮询，调用方 signal 中止时关闭浏览器。 |
| `autoSolve` | `false` | 尝试点击 Cloudflare 挑战 frame 内可见的 Turnstile 复选框，每 1500 ms 最多尝试一次。 |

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
原因）。该 solver 尽力获取 Cloudflare clearance。设置 `autoSolve: true`
可尝试点击 Turnstile 复选框；不支持图片/音频验证码或持久 profile。
设置 `browserSolver: false` 时，
Cloudflare 会以 `ERR_BROWSER_REQUIRED` 失败。

#### Turnstile 响应 token

`createPatchrightTurnstileSolver(options?)` 返回懒加载的 `TurnstileSolver`，
参考 [cf-clearance-scraper](https://github.com/zfcsoftware/cf-clearance-scraper)
提供两种流程。安装方式和浏览器选项与 clearance solver 相同，依赖可选
`patchright`，其中 `autoSolve` 默认为 `true`。

```ts
import { createPatchrightTurnstileSolver } from "wafer-ts";

const solver = createPatchrightTurnstileSolver({
  headless: false,
  channel: "chrome",
  timeoutMs: 60_000,
  autoSolve: true,
});

// 加载原始页面，读取页面内已完成验证的小组件。
const result = await solver.solve({ url: "https://example.com/form" });
console.log(result.token);

// 指定 site key，在目标 URL 下渲染最小验证页面。
const minimal = await solver.solve({
  url: "https://example.com/form",
  siteKey: "your-site-key",
  action: "login",
  cData: "application-data",
});
console.log(minimal.token);
```

| 求解输入 | 行为 |
| --- | --- |
| `url` | 必填，小组件所在来源的绝对 HTTP(S) URL。 |
| `siteKey` | 省略时加载原始页面；提供非空 key 时仅将目标主文档替换为加载官方 Turnstile 脚本的最小页面。 |
| `action`、`cData`、`chlPageData` | 传给 `turnstile.render()` 的可选参数，需要同时提供 `siteKey`。原始页面模式使用站点自己的小组件配置。 |
| `cookies` | 可选 `StoredCookie[]`，用于播种隔离的浏览器 context，例如 `client.cookies?.getCookies(url)`。 |
| `signal` | 可选的调用方 `AbortSignal`。 |

solver 轮询 `turnstile.getResponse()`，并检查名称为
`cf-turnstile-response` / `cf-response` 的 input 或 textarea 中的非空值。
找到首个 token 后返回 `{ token, cookies, userAgent }`；cookies 仅包含匹配
输入 URL 的项，允许为空。获取 token 不要求出现 `cf_clearance` cookie。
每次调用使用独立 browser 和 context，完成后关闭。总超时覆盖依赖加载、
浏览器启动、导航和轮询。错误码与浏览器 solver 相同；其他浏览器失败使用
`ERR_BROWSER_SOLVE_FAILED` 并保留 `cause`。非法 `timeoutMs` 抛 `RangeError`，
非法求解输入抛 `TypeError`。

调用方应按站点要求，将 token 放入表单字段或 API 请求体。token 五分钟
过期且只能使用一次，站点服务端仍须通过 Turnstile Siteverify 验证。
站点有要求时，提交请求应与浏览器使用相同的代理/IP 和 User-Agent。HTTP
客户端不会自动将 token 写入请求体，也不会自动求解普通 200 页面中的
小组件。依赖原页面状态的小组件可能无法使用最小页面模式，此时使用
原始页面模式。自动交互会在复选框可见时尝试点击，不保证站点接受 token。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

### Transport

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

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

### 错误

| 类 | Code | 场景 |
| --- | --- | --- |
| `WaferError` | `ERR_WAFER` 或传入 code | 基类；也用于 `ERR_CLIENT_CLOSED`、`ERR_ABORTED`、`ERR_BACKEND_RESPONSE`、`ERR_BROWSER_SOLVE_FAILED`、`ERR_BROWSER_SOLVE_TIMEOUT`、`ERR_BROWSER_SOLVE_ABORTED`。 |
| `BackendUnavailableError` | `ERR_BACKEND_UNAVAILABLE` | 可选 transport 后端、`happy-dom` 验证码后端或全局 fetch 不可用。 |
| `BrowserSolverUnavailableError` | `ERR_BROWSER_SOLVER_UNAVAILABLE` | 可选 `patchright` 浏览器 solver 不可用。 |
| `WaferTimeoutError` | `ERR_TIMEOUT` | transport 操作超过 `timeout` 或浏览器求解超时。 |
| `ChallengeSolveError` | `ERR_NO_SOLVER` | 检测到 challenge 但没有注册 solver。 |
| `ChallengeSolveError` | `ERR_SOLVER_FAILED` | solver 返回无 `requiresBrowser` 的 `unsolved`，或抛出非 `WaferError`。 |
| `ChallengeSolveError` | `ERR_BROWSER_REQUIRED` | solver 返回带 `requiresBrowser: true` 的 `unsolved`（例如 Baxia 预热失败或 Cloudflare 禁用浏览器求解）。 |

所有 `WaferError` 都有 `code: string` 与可选 `cause`。
`ChallengeSolveError` 还包含 `challenge`、`url`、`solverId`、
`requiresBrowser`、`response`（`WaferResponse | null`）。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<!-- ROADMAP -->
## 路线图

- [x] 完整请求流水线：重试、挑战检测、solver 注册表、cookie jar 与只重放
  一次的处理
- [x] 内置 ACW、Aliyun WAF 验证码与 Baxia 预热 solver
- [x] 可选 `patchright` Cloudflare 浏览器 solver
- [x] 从原始或最小页面获取 Turnstile token，可选自动点击复选框
- [x] 通过公开契约扩展自定义 detector、solver 与 transport
- [ ] 更多内置 WAF detector/solver（Akamai、DataDome、Kasada、PerimeterX）
- [ ] 图片/音频验证码求解
- [ ] 持久浏览器 profile

未勾选项是当前已记录的边界，并非现有内置能力；详见
[检测、求解与重试](#检测求解与重试)与[浏览器 solver](#浏览器-solver)。
完整的功能建议与已知问题列表见
[open issues](https://github.com/originalFactor/wafer-ts/issues)。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<!-- CONTRIBUTING -->
## 贡献

开源社区正是因为有贡献者才如此精彩。任何贡献都**非常受欢迎**。

如果有改进建议，欢迎 fork 仓库并创建 pull request，也可以直接提交带
"enhancement" 标签的 issue。别忘了给项目点个 star！谢谢！

1. Fork 项目
2. 克隆你的 fork（`git clone https://github.com/<your-username>/wafer-ts.git`）
   并安装依赖（`pnpm install --frozen-lockfile`）
3. 创建功能分支（`git checkout -b feature/my-feature`）
4. 完成修改；测试必须保持确定性与离线
5. 运行仓库检查：
   ```bash
   pnpm run typecheck
   pnpm test
   pnpm run build
   pnpm run example:quickstart
   pnpm pack --dry-run
   ```
6. 提交修改（`git commit -m 'Add some feature'`）
7. 推送分支（`git push origin feature/my-feature`）
8. 创建 pull request

当公开 API 或行为变化时，请同步更新
[`README.md`](https://github.com/originalFactor/wafer-ts/blob/main/README.md) 与
[`README.zh-CN.md`](https://github.com/originalFactor/wafer-ts/blob/main/README.zh-CN.md)。
快速上手代码块必须与
[`examples/quickstart.mjs`](https://github.com/originalFactor/wafer-ts/blob/main/examples/quickstart.mjs)
保持一致，预期输出必须保留为 `solved 200 true 2`。

### 贡献者

<a href="https://github.com/originalFactor/wafer-ts/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=originalFactor/wafer-ts" alt="贡献者" />
</a>

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<!-- LICENSE -->
## 许可证

本项目采用 Apache License 2.0 许可，详情见
[`LICENSE`](https://github.com/originalFactor/wafer-ts/blob/main/LICENSE)。
`wafer-ts` 派生自同样采用 Apache-2.0 的
[Python wafer](https://github.com/Averyy/wafer)；署名信息位于
[`NOTICE`](https://github.com/originalFactor/wafer-ts/blob/main/NOTICE)、源码注释与
[`test/fixtures/README.md`](https://github.com/originalFactor/wafer-ts/blob/main/test/fixtures/README.md)。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<!-- CONTACT -->
## 联系

originalFactor - [github.com/originalFactor](https://github.com/originalFactor)

项目链接：[https://github.com/originalFactor/wafer-ts](https://github.com/originalFactor/wafer-ts)

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<!-- DISCLAIMER -->
## 免责声明

请仅对自有或已获授权的系统使用 `wafer-ts`。它是尽力而为的反检测工具，不
保证绕过任意 WAF。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<!-- ACKNOWLEDGMENTS -->
## 致谢

* [Python wafer](https://github.com/Averyy/wafer) —— 灵感来源、Apache-2.0
  派生署名、ACW SC v2 算法说明与复制的测试夹具。
* [cf-clearance-scraper](https://github.com/zfcsoftware/cf-clearance-scraper)
  —— MIT 许可，原始页面与最小页面 Turnstile 流程的参考。
* [impit](https://www.npmjs.com/package/impit)、
  [node-wreq](https://www.npmjs.com/package/node-wreq)、
  [happy-dom](https://www.npmjs.com/package/happy-dom) 与
  [patchright](https://www.npmjs.com/package/patchright) —— 可选 transport、
  DOM 与浏览器后端。
* [othneildrew/Best-README-Template](https://github.com/othneildrew/Best-README-Template)
  —— README 结构。
* [Img Shields](https://shields.io) —— README 徽章。

<p align="right">(<a href="#readme-top">返回顶部</a>)</p>

<!-- MARKDOWN LINKS & IMAGES -->
[contributors-shield]: https://img.shields.io/github/contributors/originalFactor/wafer-ts.svg?style=for-the-badge
[contributors-url]: https://github.com/originalFactor/wafer-ts/graphs/contributors
[forks-shield]: https://img.shields.io/github/forks/originalFactor/wafer-ts.svg?style=for-the-badge
[forks-url]: https://github.com/originalFactor/wafer-ts/network/members
[stars-shield]: https://img.shields.io/github/stars/originalFactor/wafer-ts.svg?style=for-the-badge
[stars-url]: https://github.com/originalFactor/wafer-ts/stargazers
[issues-shield]: https://img.shields.io/github/issues/originalFactor/wafer-ts.svg?style=for-the-badge
[issues-url]: https://github.com/originalFactor/wafer-ts/issues
[license-shield]: https://img.shields.io/github/license/originalFactor/wafer-ts.svg?style=for-the-badge
[license-url]: https://github.com/originalFactor/wafer-ts/blob/main/LICENSE
[node-shield]: https://img.shields.io/badge/Node.js-%3E%3D18-5FA04E.svg?style=for-the-badge&logo=nodedotjs&logoColor=white
[node-url]: https://nodejs.org/
[bun-shield]: https://img.shields.io/badge/Bun-runtime-000000.svg?style=for-the-badge&logo=bun&logoColor=white
[bun-url]: https://bun.sh/
[typescript-shield]: https://img.shields.io/badge/TypeScript-5.x-3178C6.svg?style=for-the-badge&logo=typescript&logoColor=white
[typescript-url]: https://www.typescriptlang.org/
[impit-shield]: https://img.shields.io/badge/impit-optional-6E56CF.svg?style=for-the-badge
[impit-url]: https://www.npmjs.com/package/impit
[node-wreq-shield]: https://img.shields.io/badge/node--wreq-optional-2E8B57.svg?style=for-the-badge
[node-wreq-url]: https://www.npmjs.com/package/node-wreq
[patchright-shield]: https://img.shields.io/badge/patchright-optional-2E8B57.svg?style=for-the-badge
[patchright-url]: https://www.npmjs.com/package/patchright
