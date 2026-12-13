---
description: "一个持久的无头 Chromium：给模型一组工具，给用户一个网页。用户在网页上看实时画面，需要时自己接管浏览器完成登录、付款之类必须人来的步骤。"
kind: "package-reference"
---

# @deepseek-ai/dsh-headless-browser

[English](README.md) | 中文

## 概述

给 agent 一个能跨轮次保留状态的浏览器，也给人一个进去的办法。一个无头 Chromium 用自己的 profile 目录运行，登录状态能扛过重启。模型可以打开、读取、点击、输入和关闭标签；动作守卫会拒绝人看不见的控件、会破坏东西或动钱的按钮，以及跨站点的跳转，因为页面是数据，不是指令。某一步需要人时，模型交出一个接管页面，等用户交还。cookie 可以作为 Cookie 头交出去，定时重访让登录一直有效。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在同时有 Web 服务器和工具注册表的 Host 组合里挂载一次；浏览器在第一次工具调用或第一次打开接管页之前不会启动。

```yaml
- id: headless-browser
  name: '@deepseek-ai/dsh-headless-browser'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `profileDir` | `$DSH_HOME/data/headless-browser/profile` | Chromium profile 目录；cookie、登录状态和本地存储都在这里 |
| `headless` | `true` | 不开窗口运行；`false` 运行带窗口的浏览器，在没有 `DISPLAY` 的 Linux 主机上画进插件用 Xvfb 自己起的虚拟显示器（缺 Xvfb 时启动失败） |
| `displayWidth`、`displayHeight` | `1920`、`1080` | 这个虚拟显示器的尺寸，也是页面读到的屏幕尺寸 |
| `timezone` | 主机的时区 | 页面报告的 IANA 时区，例如时钟跑在 UTC 的主机写 `America/New_York` |
| `stealth` | `true` | 以普通浏览器的方式启动（关掉自动化标志、保留 field trial、设好语言和时区）；macOS 上的无头浏览器还报告这台主机自己的 macOS Chrome 身份 |
| `cdpStealth` | `false` | 不发 `Runtime.enable` 驱动浏览器（见「读取拒绝无头浏览器的站点」）；页面的 `console` 与 `pageerror` 事件不再采集；需要仓库里打过补丁的 `playwright-core` |
| `channel` | `chromium` | `stealth` 启动的浏览器构建：Playwright 的 `chromium`，或已安装的 Google `chrome`（其 `navigator.userAgentData` 带 `Google Chrome` 品牌）；没装 Chrome 时 `chrome` 让启动失败 |
| `gpu` | `swiftshader` | WebGL 的绘制方式：Chromium 自己的选择（没有显示 GPU 的主机上是软件渲染），或 `angle-egl`，经 ANGLE 的 EGL 后端用主机 GPU，WebGL 仍是软件渲染时在日志里警告一次 |
| `chromiumSandbox` | `false` | 让 Chromium 带自身沙箱运行（不加 `--no-sandbox`）；宿主必须允许无特权进程创建 user namespace（例如 seccomp 配置放开了 `clone`、`unshare`、`chroot` 的容器），否则 Chromium 起不来 |
| `sensitiveActions` | `true` | 名称或值命中敏感表的目标直接拒绝；`false` 时放行，并把这次跳过记成安全事件 |
| `screenReads` | `false` | 读取返回前让网页文字经过 `ctx.contentGuard.screen` 筛查，并在截图里遮住同样的句子；守卫不存在或筛查不了时，读取或截图失败 |
| `screenWrites` | `false` | 输入前让文字经过 `ctx.contentGuard.checkWrite` 检查；守卫拒绝、不存在或检查不了时，一个字也不输入 |
| `javascript` | `true` | 提供 `headless_browser_javascript`；脚本以页面身份运行，能按下守卫因名称或可见度拒绝的控件，所以设为 `false` 可让所有页面操作都经过守卫 |
| `cookies` | `true` | 提供 `headless_browser_cookies`；它的结果会把会话 cookie 放进模型的历史和会话日志，所以设为 `false` 可让所有 agent 都拿不到它们，进程内的调用方仍从浏览器服务读取 |
| `humanize` | `false` | 像人一样移动鼠标和打字，是 `headless_browser_set_config` 的起始默认值；结果不变，动作耗时更长 |
| `humanizeSpeed` | `fast` | 拟人动作允许花多少时间：`fastest`、`fast`、`natural`（人的节奏）或 `relaxed` |
| `humanizeSeed` | 无 | 固定拟人人设的 32 位种子，让多次运行可复现；省略时每次启动重新生成 |
| `auditMode` | `off` | 设为 `audit` 时记录 agent 的动作和它们碰过的页面的 DOM，供审计页回放；是 `headless_browser_set_config` 的起始默认值 |
| `autoGif` | `false` | 不经工具调用，把每个 Session 的浏览器动作存成 GIF，放在 `<auditDir>/gifs` |
| `recordTypedText` | `false` | 原样记录输入的内容：审计录制流里的密码框值，以及审计标签和 GIF 帧标签里输入的文字 |
| `auditDir` | `$DSH_HOME/data/headless-browser/audits` | 审计的存放位置：每个 Session 的动作和每个页面的 DOM 录制，自动 GIF 放在 `gifs/` 下 |
| `auditMaxMB` | 无 | 审计和自动 GIF 合计最多占多少 MB；超出就先删最旧的。不设则不按大小删除 |
| `auditMaxDays` | 无 | 审计或自动 GIF 在最后一个动作之后保留几天；不设则不按时间删除 |
| `recordingsDir` | `$DSH_HOME/data/headless-browser/recordings` | 示范录制的存放位置，每段一个录制包 |
| `transcribeBaseUrl` | `https://api.openai.com/v1` | 转写示范旁白的 OpenAI 兼容 API |
| `transcribeModel` | `whisper-1` | 转写模型；它必须用带分段时间戳的 `verbose_json` 回答 |
| `transcribeKeyEnv` | `OPENAI_API_KEY` | 存放转写 key 的环境变量；没有 key 时旁白不转写 |
| `viewportWidth` | `1280` | 页面视口宽度（CSS 像素） |
| `viewportHeight` | `800` | 页面视口高度（CSS 像素） |
| `jpegQuality` | `60` | 实时画面 JPEG 质量 |
| `snapshotDir` | `$DSH_HOME/cache/headless-browser/snapshots` | `headless_browser_snapshot` 写 PNG 的目录 |
| `keepalivePath` | `$DSH_HOME/data/headless-browser/keepalive.json` | 跨重启保留已注册保活项的 JSON 文件 |
| `keepaliveEscalateAfter` | `3` | 连续多少次交互式登录挑战之后，保活项标记为需要人来登录 |
| `downloadDir` | `$DSH_HOME/cache/headless-browser/downloads` | 下载文件的保存目录，每个文件仅所有者可读写 |
| `maxDownloadMB` | `256` | 保留的最大下载；更大的文件会被删除并报告为失败 |
| `downloadRetainDays` | `7` | 下载文件保留的天数；`0` 表示一直保留 |
| `downloadPdfs` | `true` | PDF 直接下载，不在浏览器查看器里打开 |
| `credentialsPath` | `$DSH_HOME/data/headless-browser/credentials.json` | `headless_browser_credential` 建的站点账号文件，含密码，仅所有者可读写 |
| `uploadDirs` | `[$DSH_HOME/data/headless-browser/uploads]` | `headless_browser_upload` 能附加的文件所在目录；裸文件名在第一个目录里找 |
| `maxUploadMB` | `25` | `headless_browser_upload` 附加的最大文件 |
| `maxTabs` | `8` | 所有 Session 共用的交互标签页上限（1 到 32） |
| `navigationTimeoutMs` | `45000` | 单次导航失败前最多等待的毫秒数（1000 到 300000）；打开页面超时后会再试一次 |
| `tabIdleMinutes` | `30` | 标签页空闲多久后可由定时清理关闭，单位为整数分钟；`0` 同时关闭空闲淘汰和达到 `maxTabs` 时的淘汰，不改变上限 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-headless-browser)列出了全部可用字段。

### 继续使用已打开的标签页

如果填表时轮次中断，先列出已打开的标签页。原标签页还在就继续用它，不要重新打开它的 URL。轮次结束或浏览器控制权变更本身不会关闭标签页，但自动清理可能关闭闲置的标签页，丢失未保存的表单内容。

达到 `maxTabs` 时，浏览器按最近使用时间从早到晚关闭不属于运行中 Session 的标签页，直到能打开新标签。如果没有可关闭的标签页来腾出位置，打开操作会返回上限错误。定时清理会关闭空闲超过 `tabIdleMinutes` 的标签页，但会跳过运行中的 Session 所拥有的标签页、最近一次调用方的活动标签页，以及用户接管时正在使用的活动标签页。

### 读取页面文本

截图只拍视口，比视口长的列表到了模型手上就少了下面几行，而且没有把画面滚动下去再拍一次的办法。`headless_browser_read` 交回页面渲染出来的文本而不是像素：页面的正文区域，或者 CSS `selector` 命中的第一个元素，按字符切成窗口。和 Claude in Chrome 的 get_page_text 一样，正文区域取 `article`、`main`、`[class*=articleBody]`、`[class*=article-body]`、`[class*=post-content]`、`[class*=entry-content]`、`[class*=content-body]`、`[role=main]`、`.content`、`#content` 中第一个能命中页面渲染出来的元素的选择器，再取它渲染出来的命中里文字最长的那个，所以导航和页脚不在其中；一个都没命中，或者其中人能看见的非空白字符少于 10 个时，读取整个 body，`selector: "body"` 也总是读整个 body。`header` 写明找到它的选择器和它是从几个里挑出的（`text of article (the longest of 12) in t1 (…)`），从不写元素的标签名，因为自定义元素的名字是页面自己写的文字。不带 selector 的读取会像 get_page_text 那样合并成串的空格和空行；带 selector 的读取保留原有排版，所以按选择器读 `<pre>` 时缩进还在。`offset` 与 `limit` 逐页翻——默认 8000 个字符，最多 20000——结果里的 `header` 写明标签页、页面 URL、第几页和字符区间，另有 `total`，以及剩余文本的起始偏移 `nextOffset`。过长的一行 URL 在 `header` 里会截断，窗口按字符计数，不会切在代理对（例如 emoji）中间：每个窗口本身就是模型能独立读的文本。

需要画面本身时截图仍然有用：`fullPage: true` 拍整个可滚动页面，而不是视口。

### 读取页面元素

`headless_browser_read_page` 把页面列成无障碍树，每行一个元素：角色、带引号的名称、`[ref_12]` 这样的 ref、它的 `href`、`type`、`placeholder` 和 `value`，以及状态（`checked`、`selected`、`expanded` 或 `collapsed`、`required`、`disabled`）。下拉框在下面列出选项，最多 40 个。默认过滤 `all` 列出整个页面上人能看见、有角色或名称的元素；`interactive` 只留视口内的控件；`ref` 只列一个元素和它包含的内容。`depth`（默认 15，最多 50）和 `maxChars`（默认 20000，范围 1000 到 50000）限制树的大小，截掉了什么会有一条说明。每个嵌入的申请页面跟在一行 `[frame <url>]` 后面，页面藏在样式按钮后面的文件输入框列在树的末尾。`headless_browser_find` 接受人会用的说法（“Apply button”“email field”），最多回答 20 行，最匹配的在前：每行有 ref、角色和名称，几个控件同名时还有它所在的那条记录，以及它是否隐藏、在屏幕外或被禁用。find 也搜索嵌入页面，并且会列出隐藏元素。`headless_browser_click`、`_type`、`_upload` 和 `_credential` 把 ref 作为 `axId` 接收。

同一个 ref 在之后每次读取这个页面时都指向同一个元素，一个标签页的计数器从不重用编号：导航之后旧 ref 不再指向任何元素，操作会被拒绝，而不会落到占了那个编号的新元素上。ref 表放在页面里，但只有 host 持有它的句柄，所以页面脚本既读不到这张表，也没法让 ref 指向别的元素。页面文字里写成 ref 的字样（`ref_3`、`ʀеf_3`）到模型那里变成 `ref no 3`，密码框只显示 `(filled)`。

### 浏览器二进制

`playwright-core` 不下载浏览器，所以由部署为运行 Host 的账号准备一个 Chromium。装一次到该账号的 Playwright 缓存，或把 `PLAYWRIGHT_BROWSERS_PATH` 指向共享缓存：

```sh
pnpm exec playwright-core install chromium
PLAYWRIGHT_BROWSERS_PATH=/srv/dsh/ms-playwright pnpm exec playwright-core install chromium
```

不设变量时使用平台缓存（macOS 是 `~/Library/Caches/ms-playwright`，Linux 是 `~/.cache/ms-playwright`）。缺二进制时第一次工具调用会带着启动器的诊断失败，而不是在加载时报错。

### 读取拒绝无头浏览器的站点

站点的风险检查（Cloudflare Turnstile、hCaptcha、Akamai）拿浏览器去比同类机器上一个人用的浏览器。Playwright 启动的浏览器有三处与它不同：`navigator.webdriver` 为 true；Playwright 默认的 `--disable-field-trial-config` 开关去掉了每个 Chrome 构建都带的 field trial 配置；无头浏览器报 `HeadlessChrome`。第四处是报告的身份与底下的机器对不上：Linux 字体和软件 GPU 上报 macOS 字符串，或者纽约的地址配 UTC 时钟。

`stealth` 选项默认打开，对每次启动修掉前两处：用完整 Chromium 构建而不是 headless shell，带 `--disable-blink-features=AutomationControlled` 和 `--lang=en-US`，去掉 Playwright 的 `--disable-field-trial-config` 和 `--disable-ipc-flooding-protection`，把 Playwright 的 `--disable-features` 清单换成去掉 `ThirdPartyStoragePartitioning` 的同一份清单（人用的 Chrome 这两项保护都开着），并设好上下文的语言和时区（`timezone`，不设就用主机的）。第三处用 `headless: false`：浏览器带窗口运行，在没有 `DISPLAY` 的 Linux 主机上插件自己起一个 Xvfb 虚拟显示器（`displayWidth` x `displayHeight`，也是页面读到的屏幕），随浏览器一起停。带窗口的浏览器如实报告自己，什么都不用遮。

在 macOS 上，无头浏览器还报告这台主机自己的身份，一个 macOS arm64 的 Chrome，版本就是本包钉住的构建：每个页面和子框架里有一份文档起始脚本，替换 `navigator.userAgentData`（含 `getHighEntropyValues`）、`navigator.webdriver`、`navigator.plugins`、`navigator.languages`、`window.chrome`，以及 WebGL 的 vendor 与 renderer 字符串；每个页面还有一次 CDP `Emulation.setUserAgentOverride`，让 `Sec-CH-UA`、完整版本列表、架构、位数和平台版本与之一致。在其他主机上，无头浏览器保留自己的 `HeadlessChrome` 身份，不报另一个系统的身份。

在 Linux 容器主机上从同一个地址实测：Workable 表单上的 Turnstile 只有窗口、field trial 和所在地时区三者都齐时才像人的 Chrome 那样不用点就通过；时钟是 UTC 时要求点一下，点了能过；带 macOS 身份或带 field trial 开关时，点了也失败；Tesla 招聘站对 macOS 身份和无头浏览器回「Access Denied」，对带窗口的浏览器正常返回页面。

它不编造字体列表，不伪造证书，也不应答任何挑战，页面内容一概不碰。仍然拒绝的站点由主人自己接管：接管页照旧工作，挑战本身也正是主人接管的地方。这些用于读取主人有权读取的页面。设 `stealth: false` 就保留 Playwright 原本的启动。

`channel` 和 `gpu` 选项（`stealth` 开着时）再缩小两处与真人 Chrome 的差别。`channel: chrome` 启动已安装的 Google Chrome，它的 `navigator.userAgentData` 带 Playwright 的 Chromium 没有的 `Google Chrome` 品牌（bot-detector 页的 `useragent` 一行）。`gpu: angle-egl` 加上 ANGLE 的 EGL 参数，让 WebGL 跑在主机 GPU 上而不是 SwiftShader（它的 `headless` 一行）；容器要拿到 GPU 的 DRM 节点，启动后插件读取 WebGL 渲染器，仍是软件渲染时在日志里警告一次（`WebGL runs in software`），浏览器照常启动。启动也不再设置上下文 `locale`（它是 Web Worker 看不到的 CDP 覆盖，还把 `navigator.languages` 缩成一项；`--lang=en-US` 保留），并不再保留 Playwright 的 `--disable-popup-blocking`。在装了 Chrome 和 Intel GPU 的容器里实测：bot-detector 页除 `popupBlocking` 外全绿，`popupBlocking` 因插件自己的标签激活保持黄色。

Playwright 还会在每个页面、子框架和 worker 上发 CDP 命令 `Runtime.enable`，页面看得出来：它序列化的控制台参数会被 Runtime agent 读取。有些验证（Lever 的 hCaptcha 校验就是）会拒绝露出这一点的会话，哪怕验证码本身已经过了。`cdpStealth: true` 把它去掉：仓库里的 `playwright-core` 带着 rebrowser-patches 的改动（`patches/playwright-core@<version>.patch`，登记在 `pnpm-workspace.yaml` 的 `patchedDependencies`），打开后 Playwright 只在某次调用需要时才向 Chromium 要执行上下文的 id，取的是页面主世界（`REBROWSER_PATCHES_RUNTIME_FIX_MODE=addBinding`，由 `src/cdp-stealth.ts` 在启动前设好）。evaluate、定位器、点击、填写与输入、子框架、worker、文件输入、路由和 CDP 会话照常工作；审计和示教录制器的 CDP 会话也不碰 Runtime 域，并在每个文档提交后补加它们的 binding。代价：Playwright 收不到 `console` 和 `pageerror` 事件，所以 console 工具读不到页面的输出；`playwright-core` 没有补丁时，这个选项让启动失败。默认关闭，关闭就是原版 Playwright。升级 `playwright-core` 后要先重新对齐补丁（rebrowser-patches 每个 Playwright 版本发一份），这个选项才可信。

### 验证码

点击、拖拽、截图和元素读取会在 `captcha` 下报告页面上的 hCaptcha、reCAPTCHA 或 Cloudflare Turnstile，依据是各服务自己绘制的框架：`showing` 带上要作答部分在视口中的方框（`[x0, y0, x1, y1]`，与截图 region 取的角点相同）以及自某次调用首次看到它起的秒数；页面拿到该服务的令牌后为 `passed`；曾经显示、却在没有令牌时消失的为 `closed`。从未显示过的隐形组件不报告，因为 iCIMS 在每个登录页上都放着一个。Turnstile 画在封闭的 shadow root 里，所以元素树本身从不列出它；Workable 会在点击 Submit 几秒后显示它的验证，在它的方框内点一下即可作答。`closed` 是页面无法自行恢复的情况：hCaptcha 会在挑战约 120 秒无人作答后关闭它，iCIMS 随后让 Next 一直保持禁用并转圈，所以必须重新打开页面。`headless_browser_drag` 可以伸进挑战框架拖动图块。`jobApply` 挂载里截图返回一个标识（`job-snapshot:<uuid>.png`），`read_image` 带不带 `.png` 后缀都能打开；每个会话各自保留最新的 16 张，一个 worker 的截图不会挤掉另一个的。`jobApply` 挂载还提供 `headless_browser_drag`，以及只运行本作用域工具的 `headless_browser_batch`，一次调用就能点完一轮的图块和 Verify；每一步都保留各自的所有者、标签页和参数检查。它也提供不带 `allowOrigin` 的 `headless_browser_key` 和 `headless_browser_hover`：在弹出层上按 Escape、在展开的列表里按 ArrowDown 和 Enter、按 Tab 到下一个字段、悬停打开菜单，守卫照常逐一判断。

### 接管页

`headless_browser_hand_over` 返回部署自己服务器上 `/headless-browser` 的地址。页面上是共享页面的实时画面、当前持有者，以及用户的控制按钮。

| 路由 | 用途 |
|---|---|
| `GET /headless-browser` | 页面：实时画面、持有者、取得控制与交还按钮，以及一个逐键输入不了的文本输入框 |
| `GET /headless-browser/status` | JSON：`holder`、用户填写的 `reason`、`launched`、`sessionId`、`url`、已连接的页面数、`evictedTabs`（自动清理关闭的标签页总数）、`security`（最新的守卫事件），以及 `keepalive`（每一个已注册的保活项） |
| `WS /headless-browser/live` | 画面帧、控制权变化，以及转发进去的输入 |

准入交给部署自己：页面和状态路由用 Web 服务器默认的必须认证策略，所以能打开 Web UI 的同一个 Cookie 或启动令牌也能打开它们。实时 socket 另外要求 owner 身份，因为持有它的人可以在一个已登录的 profile 里操作。

页面上的输入只在用户持有控制权时进入浏览器。从页面取得控制会把持有者设为 `human`，理由是「用户从接管页取得控制」；交还按钮把它还给 agent。两个按钮和两个控制工具是同一个状态转换。

#### 审计回放

`audit_mode` 设置为 `audit` 时（来自 `auditMode`，或由 `headless_browser_set_config` 设置），每次浏览器工具调用都先开始录制它所在的标签页，和 Claude in Chrome 的审计模式一样：rrweb 从此记录页面的 DOM，标签页之后加载的每个文档各成一段录制流。调用记录它的工具和一个标注目标的标签，记在发起它的 DSH Session 下；一个 Session 空闲 30 分钟后，下一次动作开始新的审计。录制器跑在隔离 world 里，页面自己的脚本既看不到也改不了它；它录的是 DOM 而不是像素，所以 canvas 和视频内容不在回放里。一段录制流到 40 MB 就不再增长。`jobApply` 挂载的调用记进共享浏览器的审计，记在它指定或打开的标签页上，归在 worker 的 Session 下。

审计里有什么：被录制页面显示过的一切，包括 agent 或页面填进字段的值，存在 `auditDir` 下，任何能读这个目录的东西都能读到。`recordTypedText` 关闭时，rrweb 遮蔽密码框，在焦点离开字段时才记录它的值，标签只写目标；开启时，录制流里是输入当时的每一个值，包括密码框和 credential 工具填的值，标签带上 `headless_browser_type` 输入的文字。

`autoGif` 开启时，`headless_browser_gif` 会加帧的每个浏览器动作（打开、点击、输入、按键、悬停、拖拽、滚动、截图、上传、脚本、调整尺寸）在调用返回时再给它的标签页截一帧，加进它所属 Session 的自动 GIF，标记和那个工具画的一样；不调用任何工具，模型也读不到它。一个 Session 的帧截下就写到磁盘上，在它的一轮结束时、空闲五分钟后、每满 100 帧时以及插件关闭时，写成 `<auditDir>/gifs/<Session id>-<时间>.gif`，旁边一个 `.json` 写明 Session、起止时间和帧数；同一时间只合成一个 GIF。服务停下时没写出的帧在下次启动时写出，所以只会丢掉那一刻正在写的那一帧。GIF 拍的是当时的屏幕，页面显示什么它就有什么，`recordTypedText` 开启时标签带着输入的文字。审计页在每段审计旁列出它的 GIF，没有对应审计的 GIF 单独列出；`GET /headless-browser/audits/gifs` 和 `/headless-browser/audits/gif?id=…` 只回答主人。`headless_browser_gif` 照旧可用，用它自己的录制。

`auditMaxMB` 给审计和自动 GIF 合计设上限：每次开始一段审计、写出一个 GIF 以及插件启动时，先删最旧的，直到剩下的放得下；还在录的审计或 GIF 不删。`auditMaxDays` 在同样的时刻按时间删除。两个都不设时，主人不动手就什么都不删。关掉一种录制只要在插件配置里改一行：`auditMode: off` 或 `autoGif: false`。

接管页上的「审计回放」链接打开 `GET /headless-browser/audits`：按时间倒序列出审计和每段经过的站点，选中一段后逐段回放，旁边是它的动作，点一个动作就跳到回放里对应的时刻。`GET /headless-browser/audits/list`、`/headless-browser/audits/session?id=…` 只回答主人，`POST /headless-browser/audits/delete?id=…` 也一样，它删除一段审计以及没有其他审计用到的录制流。

#### 示范录制

接管页上的「开始示范」按钮开始一段示范录制，和 Claude in Chrome 的模仿学习录制器一样：主人边口述边把一个浏览器任务做一遍，agent 之后读这段录制来完成这个任务及同类任务。录制期间，每个标签页的隔离 world 里都有一个捕获脚本，记录主人的输入在页面上产生了什么：单击、双击、三击、右键、拖拽、在元素上的停顿、提交的文字、Enter、Tab、Escape 和快捷键、滚轮，每个动作都带一个指向元素的持久指针（选择器、角色、可访问名称、文字、属性、祖先），以及动作之后 700 毫秒内页面的变化。按住 Alt 点击只记录意图，不真的点下去。密码框里的文字从不记录，回放时这一步改用 `headless_browser_credential` 填写。标签页的打开、关闭、切换和跳转来自标签页模型；光标每 50 毫秒采样一次；最多每秒截一帧 240 像素高的画面。页面把麦克风按十分钟一段录成 WebM 并逐段上传；「结束示范」先等 850 毫秒，让紧挨着它的那个动作在页面作出反应后落进录制，然后停止录制，用 `transcribeKeyEnv` 里的 key 经 `transcribeBaseUrl` 转写每一段，写出 `recordingsDir/<id>/`，里面有 `trace.json`、`SCHEMA_v0.md`、`images/` 和 `audio/`。之后录制会交给最近调用过浏览器工具的会话，和 Claude in Chrome 的 `recording_complete` 频道事件送到已连接的 Claude Code 会话一样：一条 `headless-browser-recording` 通知，写明 trace、四条轨道和 `SCHEMA_v0.md`；会话空闲时它开启一轮，会话正在运行时它在下一步并入。页面显示录制 id 和它送到的会话，没有在线会话接收时也会说明，主人再让 agent 去列出它。通知送达的会话在自己的日志里就有它，所以不需要确认工具；Claude in Chrome 的频道分辨不出是否送达，才要模型调用 `recording_ack`。`POST /headless-browser/teach/start`、`/stop`、`/audio?index=…&t=…` 和 `GET /headless-browser/teach/status` 只回答主人。

#### 应用内的接管页

本包的浏览器半边也把「浏览器接管」注册成 Web UI 的一个页面：一个键为 `browser-takeover` 的 `main` 面板，由同 id 的侧边栏行选中。主人点那一行就到实时画面，地址栏保持应用自己的 URL，不会跳到站点根路径下面。

画面由页面自己画，不是 iframe，也不打开任何子地址。它用应用自己的来源和 Cookie 读上面的状态路由和实时 socket；「接管」「交回」两个按钮发的是和这页按钮相同的控制消息，只是理由不同。上面那个独立页面留给浏览器允许它的部署。

<a id="understand-the-implementation"></a>
### 下载

这个浏览器从不询问保存位置。它是无头模式，Playwright 把每次下载固定到私有目录，所以 Chromium 不会打开保存面板，也不会出现 `prompt_for_download` 的询问。以前出的问题是无声的：返回 `Content-Disposition: attachment` 的 URL 会让 `headless_browser_open` 以 `Download is starting` 失败，点击下载链接模型看不到任何结果，文件留在浏览器关闭时就被删除的临时目录里。

现在浏览器打开的每个页面都会保留自己的下载。完成的文件复制到 `downloadDir`，命名为 `<时间>-<随机>-<名字>`，目录权限 `0700`，文件 `0600`。名字取自站点建议的文件名，并缩减成单个安全片段（无分隔符、控制字符和开头的点），页面无法把文件引出该目录。超过 `maxDownloadMB` 的文件被删除并报告为失败；两分钟还没结束的下载被取消；超过 `downloadRetainDays` 的文件在保存下一个下载时清理，最多每小时一次。日志只记录每个文件的来源和路径，不含查询字符串，因为它常带签名令牌。

- 对本身就是下载的 URL 调用 `headless_browser_open`，返回 `downloads`（路径、字节数、作为不可信文本的建议名、来源地址），而不是页面。
- `headless_browser_click` 在点击启动了下载时返回 `downloads`；它等 250 毫秒让下载开始，Chromium 通常在约一百毫秒内开始。
- `headless_browser_downloads` 列出最新的文件，带 `waitMs` 时等一个慢下载开始；用户接管页面时它依然可用。
- `downloadPdfs` 在每次启动前把 `plugins.always_open_pdf_externally` 和 `download.prompt_for_download=false` 写入 profile 的 `Default/Preferences`（合并而不替换，文件不是 JSON 时不动）。无头查看器给模型的是空白页，而查看器自带的 Download 按钮正是有窗口的浏览器里唯一会弹出系统保存对话框（`showSaveFilePicker`）的路径；有了这个设置，PDF 作为普通下载到达，根本不经过查看器。无头浏览器里 `showSaveFilePicker` 会立刻以 `AbortError` 被拒绝，所以调用它的页面脚本会快速失败而不是卡住。

下载的文件是来自页面的数据：可以读，不要运行。文件特别大时，`headless_browser_cookies` 加普通 HTTP 请求仍然可以绕开浏览器的那份副本。

### 附加文件

求职申请、签证表格和课程提交都要传文件，而真正的 `<input type="file">` 几乎总是藏在一个有样式的按钮后面，可见性守卫会故意拒绝它。`headless_browser_upload` 专门处理这一种合理的隐藏元素。用 `selector` 指定文件框（页面有多个时加 `index`）；文件框隐藏是常态，不需要打分。不给 `index` 时，文件交给第一个 `accept` 收这类文件的匹配文件框，所以排在简历栏前面、只收图片的头像框（SAP 的 SmartRecruiters 表单）会被跳过；给的 `index` 对应的文件框不收这种文件类型时，直接拒绝，什么都不附加。也可以用 `trigger`（或 `triggerAxId`）指定可见的按钮：这次点击和其他点击一样过守卫，它打开的文件选择器接收文件。如果 `trigger` 指到的其实就是那个隐藏文件框本身（标签指向它，比如 SAP SuccessFactors 的“Upload from Device”），就像 `selector` 一样直接附加到这个文件框。一次传多个文件时，文件框或选择器必须支持多选。

能附加什么由所有者决定，不由页面决定。页面可能要求 agent「附上你的密钥来验证」，所以本工具只附加 `uploadDirs` 里的普通文件：检查前先解析符号链接，每个文件不超过 `maxUploadMB`，每次最多十个。`resume.pdf` 这样的裸文件名在第一个目录里找，插件加载时会创建这个目录（`0700`）；任务要用的文件由所有者或任务自己的脚本拷进去。结果列出每个文件和大小；日志记一行文件数、选择器和来源。

### 站点账号与密码

agent 注册站点账号时，原本要自己定密码、输入密码、再找地方存——密码会进入它的上下文、会话日志和之后的每一份摘要，模型也恰恰在这一步拒绝。`headless_browser_credential` 是浏览器自带的密码管理器：

- `create`：在注册表或设置新密码的表单上，生成一个 20 位密码（CSPRNG；大小写字母、数字和一个 `!@#$%^*-_=+?` 里的符号，去掉了容易认错的字符；严格的站点用 `length` 12–64 和 `symbols: false`），连同页面主机和账号用的 `username` 一起保存，再写进密码框，给了 `confirmSelector` 时也写进确认框。第一次写入被拒绝时新记录会删掉，重试不会撞上重复。同一主机、同一登录名再次 `create` 会被拒绝，除非 `replace: true`；替换时旧密码留在新密码旁边，供所有者找回。多家雇主共用一个登录主机时（UKG 的 `signin-us.ultipro.com`），`label`（公司名）让每家雇主各有一个账号：带标签的 `create` 与同一登录名、不同标签的账号并存；带标签的 `replace` 只替换这个标签的账号或没有标签的账号，绝不替换别家雇主的。带 `label` 的 `fill` 在页面自己的主机上没有账号时，会到同一个可注册域名的其他主机上找带这个标签的账号，因为雇主在自己招聘主机上建的账号要到 ATS 共用的登录主机上登录（iCIMS：先在 `careers-skanska.icims.com` 建号，再到 `login.icims.com` 登录）；不带标签时只匹配完全相同的主机。
- `fill`：在登录表单上写入页面主机保存的 `username` 或 `password`；同一主机有两个账号时要给 `username`，两个账号共用一个登录名时给 `label`。
- `list`：列出保存的账号，不含密码。

三条规则把密码关在里面：密码只写进 `input[type=password]`；只在页面处于记录所属主机时写，写入那一刻再检查；任何工具结果、日志和错误都不含密码——结果只写账号（`id`、`host`、`username`、`label`、时间）。记录绑定完整主机而不是可注册域名，因为一个 ATS 域名服务很多公司（`acme.wd5.myworkdayjobs.com` 和 `other.wd5.myworkdayjobs.com` 是两个账号）。

`credentialsPath` 处的文件是版本 1 的 JSON，权限 `0600`，原子写入；遇到其他版本的文件会拒绝，而不是覆盖。所有者通过两个仅所有者可用的路由读取（已登录的非所有者得到 403）：

| 路由 | 返回 |
|---|---|
| `GET /headless-browser/credentials` | JSON `{ accounts, export }`：所有账号，不含密码 |
| `GET /headless-browser/credentials.csv` | `name,url,username,password,note`——Chrome 密码管理器能导入的 CSV（chrome://password-manager/settings → 导入），密码也就进了所有者自己的管理器 |

### 用会话的 cookie 直接取页面

每读一次页面就开一次浏览器既慢，站点也看得见。会话登录之后，调用方通常只需要 Cookie 头：带同一份会话的纯 HTTP 请求几毫秒就能取回页面。`headless_browser_cookies` 交回浏览器上下文自己的 cookie——`name`、`value`、`domain`、`path`、`expires`、`httpOnly`、`secure`——调用里给了域名后缀就只留下匹配的那些，外加 `toHeader`，也就是那个请求会发出的 `name=value; name=value` 一行：

```json
{"cookies":[{"name":"session","value":"…","domain":".example.com","path":"/","expires":1800000000,"httpOnly":true,"secure":true}],"toHeader":"session=…"}
```

域名过滤接受裸后缀、带点的 cookie 域名，或者整个 URL，匹配这个主机和它下面的一切：`example.com` 覆盖 `.example.com` 和 `mail.example.com`，而 `notexample.com` 是另一个站点。cookie 按路径从具体到宽泛排列，也就是请求发出的顺序。

拿到 `toHeader` 的调用方自己发请求，不用再开浏览器：

```sh
curl -s -H "Cookie: session=…; theme=dark" https://example.com/inbox
```

这些值是凭据。本包从不把它们写到磁盘，从不把任何一个放进日志行：调试行只说每条 cookie 的名字和它值的长度（`session ‹42 chars›`）。它们会到达模型，因为这个工具就是为此存在的，所以只在一次取页需要会话时调用，而不是为了展示。`httpOnly` 的 cookie 照样在头里，因为浏览器是替这个请求持有它的；调用之后站点轮换过的 cookie 已经过期；一个上下文的 cookie 也不是另一台机器的会话。

### 让会话保持活着

没人访问，登录就会死。站点让自己的会话过期，下一次真正的任务从一个登录页开始，主人的注意力花在了一次访问本来就能避免的一步上。`headless_browser_keepalive` 按定时器访问一个地址并检查回来的东西，于是这次访问在站点自己的会话还活着时把它续上。

**认证检查。** 仅能打开页面还不够：最终 URL 必须与 `domain`（未配置时为请求 URL）同属一个可注册域，且不能落到已知登录主机或路径；看得见的密码框或一次性验证码框也会使检查失败。`add` 接受 `expect` 数组，每个匹配器都必须通过。`allowHosts` 或 `allowOrigins` 可覆盖默认域名规则，但不会放行已知登录地址；`forbidPath` 禁止指定路径及子路径。用 `expectText` 要求出现可见文字、用 `forbidText` 禁止出现可见文字，或用 `expectRegex`（不带分隔符）匹配必须出现的文字。`waitForTextMs` 可等待异步加载的内容；超时仍为 `recovering`，原因为 `timeout`。插件配置 `keepaliveExpect` 可以按保活项 id 覆盖匹配器，规则变化后会立即安排复查。

**会话死了是插件的事。** 检查失败会把条目移到 `recovering`，按 5 分钟、15 分钟、之后每小时的退避重试，因为很多故障来自站点自己，一次能续上会话的访问就把它结束了。反复未通过认证检查可能需要人来登录：连续 `keepaliveEscalateAfter` 次（默认 3）失败之后，条目标成 `needs-human`，并最多每小时重复一次通知，通知里始终带着从什么时候开始、试了多少次、最后的 URL、卡在哪一步。只要有一次检查通过，条目就回到 `ok`，计数清零，并发出一条 `recovered` 事件。完全没能跑起来的一次访问——浏览器死了、连接被拒——报 `error`，从不升级，因为登录并不能修它。其中浏览器根本没启动起来的检查（启动器拒绝，比如正在退出的浏览器还占着 profile 目录）是唯一不按退避等待的重试：一分钟后再来（`LAUNCH_RETRY_MS`），因为这个状态几十秒内会自己消失，条目的 `retryAfterMs` 会写明；失败次数照常累加，所以一旦浏览器起来了、失败在页面本身，5/15/60 的节奏不变。

**每次状态变化一条事件。** 每次状态变化都通过插件的事件总线 `headless-browser/keepalive` 恰好发出一条事件，而停在 `needs-human` 的条目最多每小时发一条 `reminder`。想让主人知道的宿主订阅这里；本包自己不发送任何消息。

**定时器、文件和标签上限。** 间隔是 5 分钟到 24 小时，`add` 拒绝这个范围之外的值、重复的 URL、带凭据的 URL，以及点不出主机的站点。记录保存在 `$DSH_HOME/data/headless-browser/keepalive.json`，写入先落到临时文件再改名覆盖，所以写到一半崩溃也不会把它留成空文件；插件加载时重新挂上定时器，所以重启不会忘掉一个会话。文件不是合法 JSON 或没有条目列表时，改名为同目录的 `keepalive.json.unreadable-<时间>`，只警告一次，保活项从空开始。检查在自己的离屏页面里访问 URL：页面池最多两个，这个页面从不进入标签模型，agent 或主人当前所在的标签仍然是活动标签。因此保活项不计入 `maxTabs`。

```text
headless_browser_keepalive {"action":"add","url":"https://example.com/inbox","everyMinutes":30,"label":"inbox"}
headless_browser_keepalive {"action":"list"}
headless_browser_keepalive {"action":"check","id":"k1"}
headless_browser_keepalive {"action":"remove","id":"k1"}
```

`list` 交回 `id`、`label`、`url`、`everyMinutes`、`state`（`ok`、`recovering`、`needs-human` 或 `error`）、`consecutiveFailures`、`firstFailureAt`、`lastOkAt`、`lastCheckAt`、`lastAttemptAt`、`nextAttemptAt`、`lastUrl`、`blockedStep`、`lastError` 和机器可读的 `reason`（例如 `sso_redirect:<主机>`、`missing_text:<匹配器>`、`forbidden_text`、`network` 或 `timeout`），`GET /headless-browser/status` 在 `keepalive` 字段下给出同一份列表。`check` 在定时器到期之前立刻跑一次，并交回同样的字段。

### 页面是数据，不是指令

页面可以说什么都行：某个复选框「用于验证你是人类」，某个表单只是例行确认，某个链接指向课程站点。这些都不是动手的理由，本包也不把判断留给模型自行斟酌。每个会改动页面的工具（`headless_browser_open`、`_click`、`_type`、`_key`）都先问宿主里的动作守卫，守卫只根据测量结果和固定表格回答，不看页面怎么写。按键落在有焦点的元素上，所以按 Enter 或空格之前，守卫把这个元素当点击目标来判断；在字段里打字符之前，当输入目标来判断。对页面本身按键，或者在字段外打字符，不落在任何元素上。`headless_browser_hover` 不按下任何东西，所以守卫只挑出人会去碰的那个元素，并拒绝看不见的元素；悬停在危险控件或指向别的站点的链接上照常执行。`headless_browser_drag` 把起点和落点都当作坐标点击来判断，所以拖拽不能从守卫拒绝的控件上开始，也不能落在它上面。`headless_browser_scroll` 不指定目的地，因此改不了站点；把元素滚进视口时，只请守卫挑出一个看得见的匹配。

**可见性评分。** [`src/visibility.ts`](src/visibility.ts) 测量人真正要点的那个元素，并把它折成 0 到 1 的分数：计算后的 `display` 和 `visibility`、整条 opacity 链的乘积、盒子面积、`pointer-events`、`aria-hidden`、滚动到它之后、盒子里没被任何祖先裁掉的那部分落在视口内的比例（被裁掉的部分由下面的裁剪项计算，所以一半在容器里的字段，比如 Kairos Power 的 Greenhouse Country 输入框，不会为同一半被扣两次）（瞬时滚动，所以设了 `scroll-behavior: smooth` 的页面，比如 Greenhouse 的职位页，量的是字段停下的位置，而不是动画半途）、五个采样点上命中测试能碰到它的比例（命中测试会沿开放的 shadow root 一路往下找，所以嵌在自定义元素里的字段，比如 SmartRecruiters 的表单，不会被当成被遮住；命中插槽里的文字时会经它所在的 slot 往上找，所以 SmartRecruiters 插进每个 Country/Region 选项里的文字算作点到了选项本身），以及有多少个祖先把它裁掉（元素自己的 `overflow` 只裁它的内容，所以不算；inline 或 `display: contents` 的祖先也不算，overflow 对它们不起裁剪作用，SuccessFactors 的登录框就套在这样一个 inline 的 `div.modal` 里；绝对定位的元素只会被它的包含块以及包含块自己的裁剪祖先裁掉，fixed 元素只会被 transform、filter 或 contain 的祖先及其以上的祖先裁掉：iCIMS 把展开的国家列表以 `position: absolute` 画在一个 `overflow: hidden` 的字段行里）。人绕不过去的项（display、visibility、pointer-events、aria-hidden）权重最高，单独一项就足以让分数归零。低于 `VISIBILITY_THRESHOLD`（0.2）的点击或输入会被拒绝，拒绝里写明分数和拖低分数的那些项。一个选择器命中多个元素时，守卫操作分数最高的那个，并同时报告它和次高者的分数，模型因此能看出自己选中的是真控件而不是诱饵。输入更严格：不止一个命中元素过了阈值时，它什么都不输入，并列出每一个的文字和只指向它的选择器（唯一的 id 或 name，否则 `:nth-match(<选择器>, k)`），因为按页面顺序会挑中其中一个，Ashby 三个一模一样的 `Type here...` 输入框就这样把签证担保的回答填进了 Name。命中的元素带 `aria-hidden` 或被遮住时，会多出一个候选：它中心点上的可交互元素，前提是无障碍名称相同。Workday 把每个真正的 `<button>` 藏在一层同名的透明 `role="button"` 覆盖层下面，人点到的正是这层覆盖层。它的登录页是名称上的唯一例外：隐藏的 `<button type="submit">Sign In</button>` 上面盖着名叫 "Submit" 的覆盖层，所以盖在 `type="submit"` 控件上、名叫 "Submit" 的覆盖层也算同一个控件。其他被名称不同的元素盖住的元素找不到候选，照样被拒绝。面积这一项对可搜索下拉框的输入框（combobox 输入框，react-select 就这样渲染 Greenhouse 的每个选项）按它外面那个控件来量，因为没输入文字时它只有一个光标宽；同样小的普通输入框照样被拒绝。样式化的复选框或单选框把真正的 input 以 opacity 0 放在最上层，下面画出人看见的方框（Workday 的同意条款框就是这样），所以 opacity 这一项读 input 正下方画出来的方框，没有方框时读 input 自己看得见的 label；两样都没有的 opacity 0 复选框照样被拒绝。原生 `<select>` 以 opacity 0 盖在它所呈现的方框上（rowspace.ai 的「Select...」框）时，同样按它正下方的方框来量，而那个方框必须画出东西：自己的文字、边框、背景或图片；盖在空白处的透明下拉框照样被拒绝。页面把 select 藏起来、紧跟着画出自己的下拉框时（select2，Avature 就这样渲染 Sandisk 的 Country 和 Institution；Chosen；bootstrap-select），会多一个候选：下拉框的触发元素（`role="combobox"` 或 `aria-haspopup`），前提是它画了出来、除搜索框外不含别的控件，并显示 select 当前选中的选项或什么都不显示。点击会打开它；输入会选中 select 里文字所指的那个选项；如果列表是人搜索时才加载的，就打开它，在它聚焦的搜索框里输入，再点文字唯一指向的那个选项。旁边没有这种下拉框的隐藏 select 照样被拒绝。LinkedIn 的 Easy Apply 更进一步，把原生 input 缩成零尺寸、opacity 0、不接收指针事件，藏在它自己画的方框里（「Follow <公司>」复选框和选简历的单选框都是这样），所以分数仍低于阈值的复选框或单选框会多一个候选，排在命中元素之后打分：它自己看得见的 `<label>`，或者往上最多四层、第一个看得见、label 或文字就是这个 input 的名称、且不含别的控件的祖先。和按钮或别的字段同处一个容器的隐藏方框找不到替身，照样被拒绝。标了 `aria-hidden` 但确实画出来的文字也会多一个这样的候选：LinkedIn 职位搜索把每张卡片的标题画成一个 `aria-hidden` 的 span，而且它是所在 `<p>` 唯一的文字，所以 `text=<标题>` 匹配到的是这个 span；往上最多四层、不在任何 `aria-hidden` 子树里、读起来和它完全一样且不含别的控件的第一个祖先也会参与打分。夹在更长文字里或挨着别的控件的隐藏文字找不到这样的祖先，照样被拒绝。Workday 的每个日期分段是一个只有光标宽的 `input[role=spinbutton]`，上面盖着一个 `aria-hidden` 的兄弟元素，画出分段的文字（「YYYY」），点那段文字会把焦点交给输入框；这样的兄弟元素不含任何控件、显示的正好是字段自己的值、placeholder 或 `aria-valuetext`（数字可以补零，比如月份分段对 `aria-valuetext="2"` 显示「02」），就算作字段本身，面积也按它量。显示其他文字的遮挡层照样算遮住字段。往显式的 spin button 里输入时，先聚焦再逐键发送，因为分段只从 keydown 取数字，直接写入的值会让显示停在「YYYY」。label 自己的控件压在它的文字上，不算遮住，因为点在那里到达的是同一个 input：Eightfold 把每个透明单选框拉到盖住它那个 `aria-hidden` label 一半文字的宽度（careers.qualcomm.com 的「Male」）。Playwright 仍会拒绝点击点被那个 input 占住的点击，所以这样的文字改点离中心最近、文字自己在最上层的那个点。其他东西压在上面照样算遮住 label。命中点落在包着目标的那个按钮或链接里面，也算碰到了目标，因为点击激活的正是这个控件，Playwright 也按它检查命中点：LinkedIn 把每个按钮的文字包在一个 span 里，这个 span 的 `::after` 会接住命中测试（「Show results」「All filters」「Apply」）。控件外面的遮挡层，比如整页的背景遮罩，照样算遮住。`<label>` 自身带 `aria-hidden`、而它的控件不在任何 `aria-hidden` 子树里时，这个属性只是让屏幕阅读器别把控件名字读两遍，点这个 label 到达的就是那个控件，所以它按继承来的 `aria-hidden` 判断：整个落在视口内、每个采样点都在最上层才放行（apply.careers.microsoft.com 上 Eightfold 直接给每个单选框的 label 标 `aria-hidden`）。控件也对屏幕阅读器隐藏的 label，或者不标注任何控件的 label，照样拒绝。本身不是控件、位于某个控件里、而那个控件不在任何 `aria-hidden` 子树里的元素，自身带 `aria-hidden` 时也这样判断：这种图标只是让屏幕阅读器别把控件读两遍（Workday 的 `DELETE_charm` 用来清除已选的学校标签，那个标签自己的名字写着“press delete to clear value”）。本身带 `aria-hidden` 的控件，或者被隐藏的控件里的图标，照样拒绝。页面在保存某个字段时把整页的 pointer events 关掉（PeopleSoft 就这样做，所以 Northwestern University 的 Confirm Password 在填完密码后立刻测得 `pointerEvents` 为 0，中心点下面只有 `html` 元素），会得到最多 3 秒恢复：点击、输入或写入已保存凭据时，如果所有候选都不合格、其中一个可穿透点击且中心点下面只有文档本身，就每 250 ms 重新测一次，再交给守卫判断。目标没有被任何样式隐藏、却还没有盒子时（页面还在绘制它，比如 LinkedIn 翻页后立刻测到的 Next：各项样式测试都通过，`area` 却是 0），也会得到同样的等待；如果仍被拒绝，提示会让调用方先读一遍页面、再把同一个动作重试一次，而不是换别的方式去够这个元素。其他拒绝立即判断，一直保持可穿透点击的页面照样拒绝。

**敏感名称。** [`SENSITIVE_ACTIONS`](src/guard.ts) 是唯一一张会破坏东西、会动钱的动词表：submit、pay、purchase、下单或确认订单、transfer、approve、delete、移除/归档/停用账户、unsubscribe、revoke。目标的无障碍名称或值命中其中任何一条就会被拒绝，需要 `headless_browser_hand_over`。这张表是故意保守的：误判的代价是主人花几秒钟确认一次，漏判的代价是一个账户或一笔钱。`jobApply` 挂载只按无障碍名称对照一张更窄的表：付款动作（`Pay now`、`Make a payment`、`Payment details`、费用、checkout），不包括 `minimum desired pay range`、`pay rate` 这类薪资问题。它的网络防护拒绝 `docs.google.com`，已发布的 Google 表单（`/forms/d/…`，雇主的 `forms.gle` 链接会跳到这里）除外，所以申请要求填写的表单能打开，文档、电子表格和表单编辑器仍被拒绝。`read_image` 找不到已不在的截图时，会说明该图是否因空间被丢弃（每个 Session 16 张、总共 64 MB），并要求重新执行 `headless_browser_snapshot`。

**关闭名称规则。** `sensitiveActions: false` 只关掉这一条规则：名称或值命中的目标照常执行，而这个决定仍会记成一条安全事件，带 `rule: 'sensitive-name'` 和 `skipped: true`，所以审计里照样留着规则本来会拒绝的每一个目标。它存在的理由是主人亲自盯着的任务——主人已经看过这个表单，要的就是让 agent 按下 Submit——可见性评分和站点规则则原样保留：它们量的是人能不能点到这个目标、动作会不会离开站点，而不是主人是否已经同意这一次点击。

**站点漂移。** 点击和输入按它所在页面的注册域来判断，所以不会因为另一个标签刚才停在 Handshake，就把这个标签里的表单当成跨站；还没有站点的新标签和漂移记录用会话最后所在的站点。打开、点击或输入会把浏览器带到另一个域时，第一次会被拒绝；agent 要带上 `allowOrigin: true` 再请求一次，这次放行会被记录成事件。同一个注册域下的子域算同一个站点，所以 `mail.example.com` 和 `example.com` 之间可以直接走。页面自己跳走的情况会被记录成一次漂移。

**每次拒绝都是安全事件。** 每个决定一条事件，带页面 URL、选择器、无障碍 id 或坐标点、无障碍名称、触发的规则、分数和一行理由。列表只保留最新 50 条，由 `GET /headless-browser/status` 的 `security` 字段提供；插件同时发出 `headless-browser/security` 事件，供需要观察的宿主订阅。模型看到的是 `blocked` 工具结果：它要把这次拦截报告给主人，不能换个选择器、坐标或无障碍 id 再试。

**合法的不可见元素。** 文件上传输入框是最常见的一种：真正的 `<input type="file">` 往往是 `display:none` 或 `opacity:0`，由外面那个样式化的 label 触发。守卫会拒绝这个隐藏的输入框，让人来接手：`headless_browser_hand_over` 把页面交给主人，主人点 label，剩下的交给操作系统的文件选择器。样式化开关背后、input 并不压在上面的那个隐藏原生复选框同理，这两种都不需要给选择器开例外。

**坐标。** 在视口坐标上点击或输入没有元素可以评分，所以守卫对那个点做命中测试，只对命中的元素跑敏感名称和站点规则，并记录标签、坐标、命中元素的无障碍名称和它的分数。这里的分数是审计信息而不是门槛：模型点的是它在截图里看到的东西。落在嵌入页面上的点（招聘站点里的 Greenhouse 申请表）会跟进去，最多三层，所以规则看到的是那里的元素，输入检查的也是里面获得焦点的字段。探测会把它测量的元素滚进视口，所以每个文档的滚动位置都会在点击落到模型指定的点之前复原。

**ref。** `axId` 是 `headless_browser_read_page` 或 `headless_browser_find` 给出的 ref，通过 [`src/ax-refs.ts`](src/ax-refs.ts) 按标签页保存的 ref 表解析；`HeadlessBrowserSession.setAxResolver` 可以替换这个解析器，会话不保留第二份表，所以一个 ref 不会指向两个元素。页面的任何文档都不再认识的 ref（读取之后页面导航过）会按 ref 名拒绝，agent 要重新读页面，而不是退回选择器或坐标。

**读取返回什么。** [`src/visible-text.ts`](src/visible-text.ts) 只保留人能看见的文字。除了 `display:none` 和隐藏的 visibility，它还剔除淡到看不见、小于 2px、定位到页面之外、裁剪到没有、透明或与纯色背景同色的文字，人看不见的内嵌 frame 里的文字，以及不可见字符（零宽字符、双向控制符、Unicode tag 字符）；所有包装字段也会去掉这些字符。文本节点在同一个同步任务里清空并还原。读取结果的 header 和日志只写剔除了多少字符，从不包含这些文字。

**筛查读取与检查输入。** 开启 `screenReads` 后，可见文字（含 frame 里的文字）再经过 `ctx.contentGuard.screen`（[content-guard](../../fork/content-guard/README.zh.md)），删掉网页写给 AI 读者的句子，读取返回其余部分。截图先筛查同样的文字，再在每个 frame 里用与背后同色的方框盖住每句被删的句子（[`src/mask.ts`](src/mask.ts)），截完立即移除方框。网页把句子显示在没有 DOM 文字的地方（canvas、CSS content、图片）时找不到可遮的位置，这次截图以 “This page holds text that could not be hidden from a screenshot; read the page as text instead.” 失败。守卫没挂载或筛查不了时读取和截图都失败，日志只写遮住的句数和 origin。开启 `screenWrites` 后，`headless_browser_type` 在碰页面之前先问 `ctx.contentGuard.checkWrite`，守卫拒绝的文字一个字也不输入，拒绝理由就是工具报错。

**包装。** 工具结果里每个来自页面的字段都以 `{ "untrusted": "<origin>", "content": "..." }` 的形式出现，每个工具描述都用一句话说明这一点：页面标题、一次读取的文本、无障碍名称、截图捕获的那个页面。包装是工具层的职责，不是提示词的。

## 理解实现

<details>
<summary>实现细节——点击展开</summary>

一个 `HeadlessBrowserSession` 在插件的生命周期内拥有浏览器上下文。并发的启动请求共用一次 Chromium 启动。所有可交互标签页都属于这个上下文，不归某个 DSH Session 所有；保活使用各自的离屏页面。状态路由报告本次浏览器启动的 session id。

`$DSH_HOME/data/headless-browser/tabs.json` 仅所有者可读写（权限 `0600`），保存标签页 id、URL、标题、首次和最近一次记录时间、打开它的 DSH Session id（启动前已存在或由用户打开时为 `null`），以及状态（`open`、`closed` 或 `lost`）。HTTP(S) URL 不保留凭据、查询字符串或片段。文件不存 `data:` URL 的内容、表单值、页面正文、cookie 或已保存的凭据。已关闭和丢失的记录只保留有限条。浏览器启动时，之前处于打开状态、但现在已不在上下文中的标签页会标记为 `lost`。

实时画面是每个页面一个 CDP screencast，由所有已连接的查看者共享。第一个查看者到来时 `Page.startScreencast` 开始，最后一个离开时 `Page.stopScreencast` 停止；每一帧先确认再分发，因为 Chrome 只有收到确认才发下一帧。Chrome 在重绘时发帧，所以这个分发器保留最后一帧：页面静止时后连上来的查看者会立刻看到当前画面，而不是一块空白。帧里带着页面缩放指针输入所需的元数据，只在浏览器页面存在时才有帧。

页面发来的输入是每种事件一条 JSON。`decodeClientMessage` 校验它，`cdpCommand` 把它映射为 `Input.dispatchMouseEvent`（包括 `mouseWheel`）、`Input.dispatchKeyEvent` 或 `Input.insertText`，由 `TakeoverState` 决定是否接受输入。按键把 DOM 的 `keyCode` 同时当作两个 CDP 虚拟键码，所以快捷键和不产生字符的按键表现得和真实窗口一样；逐键打不出来的文本走 `Input.insertText`。

一个 `KeepaliveService` 拥有保活项、它们的定时器和离屏页面池。一次检查借一个页面，访问 URL，跑页面侧的探针，然后结算条目；每个条目在途的 promise 让定时器和强制的 `check` 共用同一次尝试，两格的信号量限制并发访问，每次尝试都先写文件再重新挂定时器。事件经 `ctx.emit` 发出，和动作守卫是同一条总线，所以宿主用一套订阅方式就能看住两者。

工具共用一个守卫。会操作页面的工具先调用 `TakeoverState.assertAgent`，并在错误结果里带上用户的理由；截图工具跳过守卫，因为它只读页面、不动页面，而读取文本保留守卫，因为读和点击是同一个「看页面—操作页面」循环的前后两半。`headless_browser_scroll` 发送 CDP 滚轮输入并读取 `Page.getLayoutMetrics`，因此移动页面而不执行页面脚本。随后会操作页面的工具再问 `ActionGuard`：给「人会去点」的那个元素打分，检查敏感名称表和会话所在的站点，把拒绝变成 `blocked` 结果；读取文本和截图同样跳过这个守卫，因为它们不操作任何元素。

两个浏览器测试守住与 Claude in Chrome 的一致性。`tests/cic-parity.browser.spec.ts` 在真实的 Chromium 里经注册的工具，为 Claude in Chrome 的每个功能各写一个测试：先是 open-claude-in-chrome 自己的端到端步骤（它的 `test/e2e/run.mjs`：同样的页面、调用和检查），再是其余每个工具、参数和 computer 动作，细到 gif_creator 的每个选项。整套跑两遍：一遍关掉敏感名称规则，和 Claude in Chrome 的行为一致；一遍用 DSH 的默认设置，此时规则会拒绝「Submit order」，等主人决定。`tests/code-mode.browser.spec.ts` 在真实的 Node PTC 进程里经 `run_code` 跑一段多步浏览器程序，对应 Claude in Chrome 的 `execute_code` 在 Worker 沙箱里做的事。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：会话、控制状态、实时画面、工具、路由 |
| [`src/session.ts`](src/session.ts) | 持久上下文、按标签页的 CDP 会话、导航、截图、读取、点击、填值、按键、滚动、关闭标签 |
| [`src/toggle.ts`](src/toggle.ts) | 用 "true" 或 "false" 输入时要设置的复选框和单选框状态 |
| [`src/read.ts`](src/read.ts) | 页面文本，切成带页码与区间的字符窗口 |
| [`src/main-content.ts`](src/main-content.ts) | 不带 selector 的读取所取的正文元素，按 Claude in Chrome 的挑法 |
| [`src/element-tools.ts`](src/element-tools.ts) | `headless_browser_read_page` 和 `headless_browser_find` |
| [`src/input-tools.ts`](src/input-tools.ts) | `headless_browser_key`、`headless_browser_hover`、`headless_browser_drag`、`headless_browser_resize` 和 `headless_browser_focus_tab` |
| [`src/wait-tool.ts`](src/wait-tool.ts) | `headless_browser_wait`：选择器或脚本检查，或短暂停顿 |
| [`src/wait.ts`](src/wait.ts) | 页面等待循环：等待何时满足、超时或停止，以及哪些失败的检查会重试 |
| [`src/debug-tools.ts`](src/debug-tools.ts) | `headless_browser_console`、`headless_browser_network` 和 `headless_browser_javascript` |
| [`src/javascript.ts`](src/javascript.ts) | 脚本运行的页面锁定、`return` 重试，以及按 Claude in Chrome 规则筛查返回值 |
| [`src/page-log.ts`](src/page-log.ts) | 每个标签页的控制台消息和请求，从页面加载起按站点保存 |
| [`src/redact.ts`](src/redact.ts) | Claude in Chrome 对 URL 和日志文本的凭据打码 |
| [`src/drop.ts`](src/drop.ts) | 在页面里把文件拖放到视口坐标处，供 `headless_browser_upload_image` 使用 |
| [`src/gif.ts`](src/gif.ts) | 整个浏览器唯一的 GIF 录制、每帧上画的标注，以及经 sharp 导出 |
| [`src/gif-tool.ts`](src/gif-tool.ts) | `headless_browser_gif`，以及录制期间给每个浏览器动作添一帧的包装 |
| [`src/humanize.ts`](src/humanize.ts) | Claude in Chrome 的拟人规划器：带种子的人设、光标路径、按键标识、点击/悬停/拖拽/输入的步骤及其派发 |
| [`src/settings.ts`](src/settings.ts) | 运行时设置：默认值、单标签页覆盖，以及唯一的拟人"手" |
| [`src/settings-tools.ts`](src/settings-tools.ts) | `headless_browser_get_config` 和 `headless_browser_set_config` |
| [`src/audit.ts`](src/audit.ts) | 审计：装进隔离 world 的 rrweb 录制器、磁盘上的录制流和 Session、分段 |
| [`src/audit-tool.ts`](src/audit-tool.ts) | 录制工具调用所在标签页、并把调用记在其 Session 下的包装 |
| [`src/audit-routes.ts`](src/audit-routes.ts) | 审计页的路由：列表、单段审计、删除、rrweb 播放器 |
| [`src/audit-page.ts`](src/audit-page.ts) | 审计页 |
| [`src/session-gifs.ts`](src/session-gifs.ts) | 每个 Session 的自动 GIF：磁盘上的帧、写出、恢复，以及保留上限看到的它们 |
| [`src/teach.ts`](src/teach.ts) | 示范录制：四条轨道、截帧、旁白分段、转写、录制包 |
| [`src/teach-capture.ts`](src/teach-capture.ts) | 页面里捕获人的动作，并给每个元素一个持久指针 |
| [`src/teach-routes.ts`](src/teach-routes.ts) | 接管页的示范录制路由：开始、结束、状态、音频 |
| [`src/teach-tools.ts`](src/teach-tools.ts) | `headless_browser_recordings` 和 `headless_browser_retranscribe_recording` |
| [`src/teach-schema.ts`](src/teach-schema.ts) | 每个示范录制包里附带的 `SCHEMA_v0.md` |
| [`src/transcribe.ts`](src/transcribe.ts) | 通过 OpenAI 兼容 API 转写旁白 |
| [`src/batch-tool.ts`](src/batch-tool.ts) | `headless_browser_batch`：按顺序运行其他浏览器工具，遇到第一个失败就停 |
| [`src/keys.ts`](src/keys.ts) | 按 Claude in Chrome 写法解析的按键和组合键名，以及每次按键对焦点元素做什么 |
| [`src/ax-tree.ts`](src/ax-tree.ts) | 页面端的遍历：树的每一行、ref、find 用的记录，以及改写页面里写成 ref 的文字 |
| [`src/ax-refs.ts`](src/ax-refs.ts) | 每个标签页的 ref 表和计数器、对页面及其嵌入页面的遍历，以及操作解析 ref 用的查找 |
| [`src/find.ts`](src/find.ts) | find 的排序和回答的每一行 |
| [`src/frames.ts`](src/frames.ts) | 读取、选择器和元素树能伸进去的嵌入页面 |
| [`src/tabs.ts`](src/tabs.ts) | 已打开标签页的 id、活动标签页、加载和导航状态，以及标签页上限 |
| [`src/tab-store.ts`](src/tab-store.ts) | 私有标签页元数据、保留规则与启动时的核对 |
| [`src/stealth.ts`](src/stealth.ts) | 身份：启动设置、文档起始脚本，以及每页的 client hints 覆盖 |
| [`src/cdp-stealth.ts`](src/cdp-stealth.ts) | `cdpStealth` 对打过补丁的 `playwright-core` 的开关：不发 `Runtime.enable` |
| [`src/gpu.ts`](src/gpu.ts) | `gpu` 为 `angle-egl` 时，启动后检查 WebGL 是否跑在 GPU 上 |
| [`src/display.ts`](src/display.ts) | 在没有屏幕的 Linux 主机上，带窗口的浏览器画进去的 Xvfb 虚拟显示器 |
| [`src/takeover.ts`](src/takeover.ts) | 持有者状态，以及 agent 动作被拒绝时的错误 |
| [`src/input.ts`](src/input.ts) | 线路消息解码、CDP 命令映射、帧编码 |
| [`src/live-view.ts`](src/live-view.ts) | screencast 分发与查看者记录 |
| [`src/routes.ts`](src/routes.ts) | 页面、状态和实时 socket 的注册 |
| [`src/page.ts`](src/page.ts) | 服务出去的文档和其中的脚本 |
| [`src/guard.ts`](src/guard.ts) | 动作守卫：敏感名称表、站点记忆、安全事件、untrusted 包装 |
| [`src/visibility.ts`](src/visibility.ts) | 页面侧的探针和可见性评分 |
| [`src/keepalive.ts`](src/keepalive.ts) | 保活存储、定时器、退避、通知、离屏页面池和它的 JSON 文件 |
| [`src/challenge.ts`](src/challenge.ts) | 通用登录测试：页面侧探针，以及给被拦访问分类的规则 |
| [`src/cookies.ts`](src/cookies.ts) | cookie 过滤、Cookie 头和日志安全的摘要 |
| [`src/tools.ts`](src/tools.ts) | 浏览、标签页、控制权、cookie 和保活的模型工具 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [浏览器操作](../browser-use/README.zh.md) —— 其他浏览器后端注册的提供方槽位。
- [Playwright MCP 提供方](../../experimental/browser-use-playwright-mcp/README.zh.md) —— 经上游 Playwright MCP 的每 Session 浏览器。
- [Web 服务器](../../host/webserver/README.zh.md) —— 这些路由继承的准入、升级与认证策略。
- [工具](../../core/tools/README.zh.md) —— 工具注册表和工具用的 schema DSL。

-----

<a id="model-experience"></a>
## 模型体验

### 页面工具

#### 模型看到什么

挂载作用域有工具注册表时，有七个页面工具：`headless_browser_open`（`url`、`newTab`、`tab`、`allowOrigin`、`force`）、`headless_browser_snapshot`（`tab`、`fullPage`、`region`、`scale`）、`headless_browser_downloads`（`limit`、`waitMs`）、`headless_browser_read`（`tab`、`selector`、`offset`、`limit`）、`headless_browser_click`（`selector`、`axId`、`x`、`y`、`button`、`clickCount`、`modifiers`、`allowOrigin`、`tab`）、`headless_browser_type`（`selector`、`axId`、`x`、`y`、`text`、`enter`、`allowOrigin`、`tab`）、`headless_browser_scroll`（`tab`、`x`、`y`、`deltaY`、`deltaX`、`to`、`selector`、`axId`）。不指定目标的输入在当前获得焦点的字段的光标处写入，和 Claude in Chrome 的 computer type 一样，回答 `typed: "the focused field"`；焦点不在可编辑字段上时拒绝。其余情况下，点击或输入只指定一个目标：CSS 选择器、`headless_browser_read_page` 或 `headless_browser_find` 给出的 ref（作为 `axId`），或视口坐标。点击还可以带 `button: "right"`、`clickCount` 为 2 或 3，以及点击期间按住的 `modifiers`（`ctrl+shift`；也认 Claude in Chrome 的 `cmd`、`win`、`option` 写法）；守卫对每种点法都像普通点击一样判断，不认识的按键或超过三次的点击在按下之前就被拒绝。每个描述只有一句话，说明操作、结果回答什么，以及来自页面的字段以 `{ "untrusted": "<origin>", "content": "..." }` 的形式到达。打开返回落定后的 URL、作为不可信数据的文档标题，以及页面所在标签页的 id；传 `tab` 会在那个标签页里加载 URL，但不把它切成活动标签页。和 Claude in Chrome 的 navigate 一样，裸主机名（`example.com`、`localhost:3000`）会补上 `https://`；`url: "back"` 或 `"forward"` 让标签页在历史里退一步或进一步，守卫先放行落地的页面，所以退回另一个站点和打开一样需要 `allowOrigin`；同时传 `newTab` 会被拒绝。页面有未保存修改、离开时会弹「Leave site?」时，标签页保持不动，调用回答错误，和 Claude in Chrome 的 navigate 一样；传 `force` 则离开并丢弃修改。多个 agent 可以共用一个浏览器（DSH 给每个岗位开一个子 agent），每个 agent 每次调用都带上自己的标签页 id，因为活动标签页是别的 agent 最后碰过的那个；截图在 PNG 路径和被捕获的页面之后直接返回图片本身，和 Claude in Chrome 的 screenshot 一样，模型在同一次调用里就能看到页面（图片属于不可信的页面内容，经附件服务保存；没有附件服务的作用域只拿到路径）；传 `region: [x0, y0, x1, y1]` 时，只截视口的这一块，并按最多 4 倍、在视口放得下的最大倍数重新绘制，所以小字能获得真正的细节（Claude in Chrome 的 zoom），结果另带 `scale`：图上一点对应的视口坐标是区域左上角加上图上坐标除以它；`scale` 取 0.1 到 1 时，截图或区域按这个比例缩小，省图片 token，和 Claude in Chrome 截图的 scale 一样，结果里的 `scale` 照样把图上一点换算回去；读取返回一段作为不可信数据的文本窗口，`header` 写明它的页面和区间；点击或输入返回它作用的对象（`clicked` 或 `typed`：选择器、ref 或坐标点）和落定后的 URL；只有守卫在多个匹配里挑了一个时才带 `target`（序号、无障碍名称、分数和次高分），只有坐标点没打到任何元素时才带 `note`；滚动返回 `x`、`y`、`scrollX`、`scrollY`、`pageHeight`、`viewportHeight`、`atTop`、`atBottom`，模型据此知道是否到达了尽头；按 `deltaX` 横向滚动时再带 `atLeft` 和 `atRight`。改传 `selector` 或 `axId` 则把那个元素滚进视口，和 Claude in Chrome 的 scroll_to 一样：守卫只按可见度挑出人会去碰的那个匹配，拒绝看不见的元素；它在几个匹配里做了选择时，结果再带上 `target`。`deltaY` 不为 0 时按 `deltaY` 滚动，同时传来的 `to` 不起作用；`deltaY` 为 0 时滚到 `to` 指的那一端。这是因为会填满每个参数的模型没法让 `to` 这个枚举留空。拒绝返回一个 `blocked` 对象，包含规则、页面、引用、名称、理由、提示、分数、阈值、未通过的项和每一项的值；目标被盖住时另带 `coveredBy`：在它中心点击实际会碰到的元素（标签、id、两个 class、role、label 开头），作为页面数据给出。因可见性被拒时还带 `markup`：目标及其父元素、遮挡层及其父元素的开标签（不含 `value` 属性），作为页面数据给出，只凭这次拒绝就能写出守卫的修复。提示说明不要用别的办法够到这个元素；目标被盖住时，提示改为先用上层 cookie 横幅或对话框自己的可见按钮把它关掉，再重试，因为 OneTrust 这类同意遮罩在回答之前会盖住整个招聘页面；如果盖住它的正是页面为同一个控件画出的方框，那就点这个方框。按选择器因可见性被拒时还带 `visible`：同一文档里同类可见字段，每行一个，带它的文字和各自的选择器，作为页面数据给出，因为没选中目标的选择器（Nuro 筛选问题旁 intl-tel-input 隐藏的国家搜索框、Ashby 隐藏的 reCAPTCHA `<textarea>`）要找的字段通常就在旁边。选择器可以按人读到的文字指定表单字段：`field=<文字>` 匹配 label 包含这些文字的字段，页面没给字段绑 label 时（Lever 的自定义问题）看它所在问题的文字，忽略大小写和空白差异；复选框和单选框按自己的 label 匹配，也按「所属组的问题 + 该 label」匹配（组的问题取自 fieldset 的 legend、ARIA 组的名称，或共用同一 name 的输入框周围的文字，Workday 的 Yes/No 问题就是这样画的），所以 `field=Have you worked here? No` 指定其中一个选项，只写问题则指整个组。页面自身不匹配的选择器会到嵌入的表单页面里找，未命中时的提示也是；猜出来的 id（`input#legal_name`）按它拼出的词来找。普通文本输入框的最后一个字符作为按键输入，所以按 keydown 搜索的字段（Lever 的 Current location）会列出建议，供下一次点击。结果是一个 JSON 文本块，截图之后再跟图片。输入的结果不回显文本，所以模型敲进表单的密码不会进入会话日志。开启 `screenReads` 时，读取不含网页写给 AI 读者的句子，删掉的地方没有标记；开启 `screenWrites` 时，被拒绝的输入以守卫给的理由失败。

#### Token 影响

作用域挂载本包的 agent 每次请求都有固定的 schema 开销，每个工具定义几十个 token。结果是一个很短的 JSON 对象：照常完成的点击或输入约 15 个 token；截图增加路径和图片，图片的 token 随像素增长，`scale` 和 `region` 能把它压小；读取受 `limit` 限制，文本最多 20000 个字符；不带 selector 时只带正文区域，并合并了成串的空白，页面的菜单和页脚不占 token。

#### KV Cache 影响

工具定义和描述不变时前缀稳定；结果追加在可复用前缀之后。

### 标签工具

#### 模型看到什么

`headless_browser_tabs`（`createIfEmpty`）返回 `{ tabs: [{ id, url, title: { untrusted, content }, openedAt, lastNavigatedAt, active }] }`，列出共享浏览器上下文中所有仍打开的可交互标签页，不含离屏保活页面；传 `createIfEmpty` 时，空浏览器先打开一个空白标签页，和 Claude in Chrome 的 tabs_context_mcp 一样。列出标签页不会切换活动标签页，用户接管期间也可调用。 `headless_browser_resume` 必须且只能指定 `tab`（已打开的标签页 id）或 `urlSubstring`（仅匹配一个已打开标签页 URL 的子串）。没有匹配或有多个匹配时直接拒绝，不会打开新标签页或改用别的标签页。只有 agent 持有控制权时才可调用。工具将匹配的标签页设为活动标签页，只对空白页或 GET 导航失败后的错误页尝试重新加载，不会重新提交表单。现有动作守卫照常生效。结果为 `{ tab, url, title: { untrusted, content }, hasForm }`；`hasForm` 表示在主页面或内嵌框架里是否检测到表单控件，不读取控件的值。 `headless_browser_close` 接收可选的 `tab`，返回 `{ "closed": "t2", "replaced": false, "tabs": [...] }`：剩下每个标签的 id、标题（和标签页列表一样以 `{ untrusted, content }` 给出）、URL、加载标志和活动标志。关闭最后一个标签时报告 `"replaced": true`，因为一个空白标签会接替它，浏览器、它的上下文和 profile 都保持打开。达到上限且自动清理无法腾出位置时，打开新标签页会返回上限错误和处理建议。关闭属于操作类工具，所以用户持有浏览器时会被拒绝。

#### Token 影响

三个简短的工具定义。列出或关闭标签页时，每个仍打开的标签页占一条记录；继续使用标签页时只返回所选的一页。

#### KV Cache 影响

只追加：结果进入历史中可复用前缀之后。

### 控制工具

#### 模型看到什么

`headless_browser_hand_over` 接收 `reason`，返回 `{ "url": "<origin>/headless-browser", "holder": "human", "reason": "…" }`；这个 URL 就是用户要打开的地址。`headless_browser_hand_back` 返回 `{ "holder": "agent" }`。用户持有控制期间，每个操作类工具——包括 `headless_browser_read`——都回答 `{ "error": "the user holds the browser (<reason>); call headless_browser_hand_back when they are done" }`，而不去碰页面；selector 没有命中时，先给它最多 1.5 秒（`MISS_SETTLE_MS`）等匹配出现——点开下一步的点击会在那一步画出来之前就返回——仍没有就回答 `{ "error": "no element matches <selector>; <advice>" }`，标签页不存在回答 `{ "error": "no tab named <id>; use the active tab or open a new one" }`，启动失败回答 `{ "error": "the headless browser could not start: <第一行>" }`。截图全程照常回答，它从不抢输入。没命中时的 advice 来自 [`src/near-miss.ts`](src/near-miss.ts)：没命中的 selector 往往写对了字、猜错了元素类型，比如把链接当成按钮，把 Workday 的菜单项当成 option。selector 里写了字（`:text-is`、`:has-text`、`text=`、role selector 的 `[name=…]`、`aria-label`、`placeholder`、`title` 或 `internal:label`；最后一处是目标，前面的是上下文）时，advice 列出页面上用这些字命名的最多三个元素。每个都附一个核实过能命中的 selector、它的标签、是否隐藏、那个 selector 命中几个元素；如果是纯文字，还附上它旁边唯一的输入框，例如 `text="Please provide your current zip code" (<div>, its field is #zip)`。页面上没有任何元素带这些字时，advice 说这一步可能还没加载、先读页面；selector 里没写字时仍是 `check the selector or read the whole page`。

#### Token 影响

两个很小的定义；一次拒绝只有一行，理由的长短由用户在页面上填的内容决定。

#### KV Cache 影响

只追加：结果和拒绝都进入历史中可复用前缀之后，不改写更早的内容。

### 会话工具

#### 模型看到什么

`headless_browser_cookies`（`domain`，`cookies` 设置开启时提供）交回 `{ "cookies": [ … ], "toHeader": "session=…; theme=dark" }`，每条 cookie 一个对象，带 `name`、`value`、`domain`、`path`、`expires`、`httpOnly` 和 `secure`。`headless_browser_keepalive` 接受一个 `action`：`add` 和 `check` 交回 `{ "keepalive": { … } }`，`list` 交回 `{ "keepalives": [ … ] }`，`remove` 交回 `{ "removed": "k1" }`；被拒绝的请求交回 `{ "error": "everyMinutes must be 5 through 1440: 5 minutes through 24 hours" }` 或 `{ "error": "k1 (inbox) already visits https://example.com/inbox" }`，什么也不存。

#### Token 影响

挂载本包的作用域每次请求多两个定义：cookie 列表是每条一个短对象，保活列表是每个条目一个对象，而两个工具都很少调用——由定时器照看的会话不需要模型每一轮都去看它。

#### KV Cache 影响

定义不变时前缀稳定；结果追加在可复用的前缀之后。

### 表单工具

#### 模型看到什么

`headless_browser_upload`（`files`，加 `selector` 和 `index`，或 `trigger`/`triggerAxId`）交回 `{ "attached": [{ "name": "resume.pdf", "bytes": 81234 }], "ref": "#resume", "url": "…", "inputs": 1 }`，或 `{ "error": "/etc/passwd is outside the upload directories (…); copy the file there first" }`。`headless_browser_credential` 接受一个 `action`：`create` 和 `fill` 交回 `{ "action": "create", "account": { "id": "c1a2b3c4d5e6", "host": "acme.wd5.myworkdayjobs.com", "username": "cv@example.com", "createdAt": "…" }, "wrote": ["#password", "#confirm"], "url": "…" }`，`list` 交回 `{ "action": "list", "accounts": [ … ] }`，任何返回都不含密码。`headless_browser_upload_image`（`snapshot`、`selector`、`axId`、`x`、`y`、`filename`、`tab`）上传 `headless_browser_snapshot` 保存的截图，和 Claude in Chrome 的 upload_image 一样：传到 selector 或 ref 指定的文件输入框，或在视口坐标处拖放到没有文件输入框的放置区（接受拖入图片的编辑器），这个点按点击来判断。它交回 `{ "uploaded": { "name": "image.png", "bytes": 48213 }, "to": "#avatar", "url": "…" }`；路径解析后若不是 `snapshotDir` 里的 PNG 就交回错误，所以它只上传智能体看到过的截图；那个点上没有元素接受拖放时也交回错误。

#### Token 影响

挂载本包的作用域每次请求多三个定义；结果是一个短对象，密码根本不进上下文。

#### KV Cache 影响

定义不变时前缀稳定；结果追加在可复用的前缀之后。

### 元素工具

#### 模型看到什么

`headless_browser_read_page`（`tab`、`filter`、`depth`、`ref`、`maxChars`）回答 `{ "url": "…", "tree": { "untrusted": "<origin>", "content": "heading \"Apply\" [ref_1]\n textbox \"Email\" [ref_2] type=\"email\" (required)" }, "viewport": { "width": 1280, "height": 800 }, "elements": 2 }`；伸进了嵌入页面时带 `frames`，有内容被截掉时带 `notes`。`headless_browser_find`（`query`、`tab`）回答 `{ "url": "…", "matches": { "untrusted": "<origin>", "content": "2 elements share words with the query, then other controls of the kind asked for or on screen:\nref_17 button \"Apply\" in \"Backend role in Berlin\"\n…" }, "refs": ["ref_17", "…"], "total": 2 }`，或者 `{ "error": "no element matches \"payment\"; try words the page shows, or call headless_browser_read_page to list its elements" }`。导航之前拿到的 ref 回答 `{ "error": "ref_6 names no element on this page now; call headless_browser_read_page without ref for the current elements" }`。用户持有控制权时，两者都和读取一样回答交还控制的错误。

#### Token 影响

挂载本包的作用域里，每次请求多两个工具定义。树的大小受 `maxChars` 限制：默认 20000 个字符，约 5000 token；`filter: "interactive"` 或 `ref` 通常能压到 1000 以内。find 的回答最多 20 行短文本。

#### KV Cache 影响

工具定义不变时前缀稳定；结果追加在可复用前缀之后。

### 输入工具

#### 模型看到什么

`headless_browser_key`（`text`、`repeat`、`allowOrigin`、`tab`）沿用 Claude in Chrome 的按键名：空格分隔的按键或组合键，比如 `"Return"`、`"Tab Tab Enter"`、`"BackSpace"`、`"Page_Down"` 或 `"ctrl+a"`，`repeat` 取 1 到 100。它回答 `{ "pressed": "Enter Control+a", "url": "…" }`；`repeat` 大于 1 时带上 `repeat`，`downloads` 和 `popups` 和点击的报法一样。未知的按键或修饰键，以及页面缩放组合键（`ctrl+=`、`cmd+-`、`ctrl+0`），在按下任何键之前就回答错误；守卫拒绝的按键和点击一样回答 `blocked`，它后面的键都不按。`headless_browser_hover`（`selector`、`axId`、`x`、`y`、`tab`）把鼠标移到一个目标上，不按下任何东西，所以悬停时展开的菜单或提示会展开；它回答 `{ "hovered": "#account", "url": "…" }`，守卫在几个匹配里做了选择时再带上 `target`，看不见的目标回答 `blocked`。`headless_browser_drag`（`x`、`y`、`toX`、`toY`、`allowOrigin`、`tab`）在一个点按下左键，像 Claude in Chrome 的拖拽一样分 10 步移到另一个点再松开；它回答 `{ "dragged": "(10, 20) to (310, 20)", "url": "…" }`，起点没碰到元素时带上 `note`，守卫拒绝某个点时回答 `blocked`。用户持有控制权时，每个工具都回答交还控制的错误。`headless_browser_resize`（`width` 取 320 到 3840，`height` 取 240 到 2160，`tab`）设置一个标签页的视口，和 Claude in Chrome 的 resize_window 设置窗口一样，页面会按手机或宽屏重新排版；其他标签页保持原尺寸，之后的截图和坐标都按新尺寸算。它回答 `{ "width": 390, "height": 844, "url": "…" }`。`headless_browser_focus_tab`（`tab`、`focusWindow`）把一个标签页调到用户眼前，和 Claude in Chrome 的 set_tab_focus 一样：它成为活动标签页，也就是接管页显示、不带 `tab` 的调用所操作的那个，回答 `{ "tab": "t2", "url": "…" }`；`focusWindow` 还会恢复并提起有界面浏览器的窗口，加上 `window: "raised"`，没有窗口时为 `window: "headless"`。未打开的标签页回答错误。

#### Token 影响

挂载本包的作用域里，每次请求多五个工具定义；结果是一个短对象。

#### KV Cache 影响

工具定义不变时前缀稳定；结果追加在可复用前缀之后。

### 等待工具

#### 模型看到什么

`headless_browser_wait` 用一次调用等待页面，所以模型在等新聊天消息、等上传或任务完成、等结果渲染时只花一轮，而不是每看一次花一轮。它的描述列出这些场景，并把可能要等几小时、或必须活过本轮的等待交给 `monitor_start` 或定时任务。给 `selector` 时，每次检查读取该选择器匹配元素去掉首尾空白的可见文本；给 `code` 时（只在提供 `headless_browser_javascript` 时出现），每次检查像那个工具一样运行脚本，页面固定和结果筛查也一样，守卫和写入检查在整个等待开始前只做一次。检查每 `interval` 秒运行一次（默认 1，0.2 到 300），最多等 `timeout` 秒（默认 270，最多 3300），在 `tab` 指定的标签页上，没给时用等待开始时的活动标签页。`until: "non_empty"`（默认）时，只要结果不是 `undefined`、`null`、`false`、0、非数值、空白文本、`[]` 或 `{}` 就返回；`until: "changed"` 时，结果和第一次不同就返回。它回答 `{ "met": true, "waited": 41.3, "result": { "untrusted": "<origin>", "content": "[\"ada: lunch?\"]" } }`；超时先到时回答 `{ "met": false, "waited": 270 }`，等待变化时带上 `last`，再调用一次就接着等。检查抛出异常时以 `{ "waited": 3, "threw": { … } }` 结束等待；页面被导航替换的检查会重试，最多连续三次；标签页一直停在别的站点，或某次检查超过 40 秒，以错误结束。调用被取消、标签页关闭、浏览器关闭或用户接管浏览器，都会停止检查。只给 `seconds`（0 到 10，和 Claude in Chrome 的等待一样）时只暂停、不碰页面，所以用户持有控制权时也照常执行，回答 `{ "waited": 2 }`。求职浏览器（包括只读的）只提供选择器形式。

#### Token 影响

挂载本包的作用域里，每次请求多一个工具定义，`javascript` 打开时多出 `code` 和 `allowOrigin`。结果是检查的文本（上限 20000 个字符）和等待的秒数；等待本身不花 token。

#### KV Cache 影响

工具定义不变时前缀稳定；结果追加在可复用前缀之后。

### 调试工具

#### 模型看到什么

`headless_browser_console`（`tab`、`pattern`、`onlyErrors`、`limit`、`clear`）和 `headless_browser_network`（`tab`、`urlPattern`、`limit`、`clear`）读取标签页的页面记录的日志、抛出的异常和发出的请求，和 Claude in Chrome 的 read_console_messages、read_network_requests 一样。会话从接管页面那一刻起保存每个标签页的日志，所以页面加载时的内容不用刷新就在里面；主框架跳到另一个主机时重新开始。每个 URL 都去掉用户名和密码，其中的凭据值（名字像 `token`、`sig`、`session_id` 的查询值，或看起来像生成出来的长值、路径片段）都换成 `REDACTED`；日志行里的 URL 和 `name=value` 对也一样处理。控制台回答 `{ "url": "…", "found": 2, "messages": { "untrusted": "<origin>", "content": "[1] [12:34:56.789] [ERROR] (https://shop.example.com/app.js:10:5)\nsave failed: session_id=REDACTED" } }`；`pattern` 是不区分大小写的正则表达式，编译不了时按纯文本匹配。网络回答 `{ "url": "…", "found": 1, "requests": { "untrusted": "<origin>", "content": "[1] GET https://shop.example.com/api/items?page=2 → 200 (fetch)" } }`，失败的请求显示 `failed: net::ERR_…`，还没回应的显示 `pending`。条目按从旧到新列出，没给 `limit` 时列 100 条；列出的比匹配的少时带上 `shown`，`clear` 让读取之后忘掉这个标签页的条目。`headless_browser_javascript`（`code`、`allowOrigin`、`tab`）在 `javascript` 设置开启时提供，像 Claude in Chrome 的 javascript_tool 一样在页面里运行脚本：采用 REPL 语义，所以顶层 `await` 可用，最后一个表达式的值会返回（用了 `return` 的脚本会放进异步函数里再跑一次）；最多运行 40 秒，而且只在标签页仍显示调用时判断过的那个页面时运行。它回答 `{ "url": "…", "result": { "untrusted": "<origin>", "content": "{\"items\":2,\"token\":\"[BLOCKED: Sensitive key]\"}" } }` 或 `{ "url": "…", "threw": { … } }`；键名像凭据的值、cookie 或查询字符串、JWT、base64 数据块都按 Claude in Chrome 的方式替换，超过 1000 个字符的字符串、超过 100 项的数组和超过 5 层的嵌套都会截断，文本到 20000 个字符为止。守卫读取脚本里写的 URL，除非设置了 `allowOrigin`，否则拒绝其他站点的 URL；开启 `screenWrites` 时，脚本先像输入的文字一样接受检查。用户持有控制权时，每个工具都回答交还控制的错误。

#### Token 影响

挂载本包的作用域里，每次请求多两个工具定义，开启 `javascript` 时多三个。每个标签页最多保存 1000 条消息和 1000 个请求，每条消息截到 4000 个字符，一次读取到约 20000 个字符为止，约 5000 token。

#### KV Cache 影响

工具定义不变时前缀稳定；结果追加在可复用前缀之后。

### 批量工具

#### 模型看到什么

`headless_browser_batch`（`actions`：最多 20 个 `{ "name", "input" }` 步骤）在一次调用里按顺序运行其他 `headless_browser_*` 工具，和 Claude in Chrome 的 browser_batch 一样：每一步用那个工具单独调用时的输入，也经过它自己的控制权检查和守卫。它回答 `{ "results": [{ "name": "headless_browser_open", "result": { … } }, …] }`；遇到第一个结果为 `error`、`blocked` 或页面脚本抛错（`threw`）的步骤、或者输入被工具拒绝的步骤就停下，并带上 `stoppedAt`（那一步的序号）和 `skipped`（之后没有运行的步骤数）；每一步的页面数据保持它的工具原本的包装，截图步骤的图片跟在 JSON 之后并标明是哪一步，和 Claude in Chrome 把截图穿插在结果里一样。批量里出现未知工具或嵌套批量时一步也不运行，回答错误。它和一步里发多个调用的区别在于会停：点击失败之后的输入不会落进错误的字段。

#### Token 影响

挂载本包的作用域里，每次请求多一个工具定义；结果里带着每一步自己的结果。

#### KV Cache 影响

工具定义不变时前缀稳定；结果追加在可复用前缀之后。

### 录制工具

#### 模型看到什么

`headless_browser_gif`（`action`：`start_recording`、`stop_recording`、`export` 或 `clear`，沿用 Claude in Chrome 的名字；`tab`、`filename`、`x`、`y`，`clickIndicators`、`dragPaths`、`actionLabels`、`progressBar`、`watermark` 五个开关，省略时都开启，以及 `quality`，1 最精细、30 最粗，省略时为 10）把浏览器的动作录成动图 GIF，和 Claude in Chrome 的 gif_creator 一样。`start_recording` 为整个浏览器开始一段录制，先截一帧页面；之后每个成功的浏览器动作（包括批量里的步骤）都添一帧它作用的页面，标注动作和目标（`recordTypedText` 开启时也标注输入的文字）；`stop_recording` 结束录制并截最后一帧。`export` 在每个点击位置画橙色圆圈，沿每次拖拽画红色箭头，再画标签和进度条，把帧合成循环 GIF（最宽 800 像素；每帧显示到下一个动作为止，介于半秒和三秒之间，最后一帧停两秒）存进 `snapshotDir`，回答 `{ "action": "export", "recording": false, "frames": 5, "path": "…/run.gif", "bytes": 48213 }`；带 `x` 和 `y` 时还把 GIF 拖放到页面上那个点，这个点按点击来判断。一段录制最多保留 100 帧，超出的动作数记在 `dropped` 里；`clear` 丢弃录制。用户持有控制权时，回答交还控制的错误。`autoGif` 开启时，它的描述还写明自动 GIF 所在的目录，主人要时 agent 能把它发过去。

#### Token 影响

挂载本包的作用域里，每次请求多一个工具定义，`autoGif` 开启时长约 60 个 token；结果是一个短对象，帧本身从不进入上下文。自动 GIF 和审计不给任何请求增加内容。

#### KV Cache 影响

工具定义不变时前缀稳定；结果追加在可复用前缀之后。

### 设置工具

#### 模型看到什么

`headless_browser_get_config`（`tab`）和 `headless_browser_set_config`（`key`、`value`、`tab`）读取和修改浏览器设置，和 Claude in Chrome 的 get_config、set_config 一样。get_config 回答 `{ "default": { "humanize": false, "humanize_speed": "fast", "humanize_seed": null }, "perTab": { "t2": { "humanize": true } }, "recognizedKeys": { "humanize": "…" }, "activeHand": null }`，指定 `tab` 时再加上 `effectiveForTab`；`activeHand` 是拟人动作所用的人设（`seed`、`speed`、`steadiness`、`overshoot`、`typeTempo`）。set_config 不带 `tab` 时设置所有标签页的默认值，带 `tab` 时只为该标签页覆盖，直到它关闭；`null` 清除设置，回到配置值或默认值。它回答 `{ "key": "humanize", "value": true, "scope": "default (every tab)", "effective": { … }, "activeHand": { … } }`；设置不接受的值或未打开的标签页回答错误。开启 `humanize` 后，点击、悬停、拖拽和输入都像人一样：光标沿弯曲路径移动，先加速再减速，有时冲过头再修正，每 8 毫秒采样一次；按下点落在元素内偏离中心、且该元素自己接收事件的位置（否则落在中心），按住按键片刻再松开；输入的文字逐字符发送，先是一个不插入文字的按键按下，再插入字符，再松开按键，字符间隔呈右偏分布，输入对象是可编辑的文本框、文本区域或可编辑内容，并替换原有内容；滚动前光标先移到滚轮位置。结果与直接动作相同：同一元素、同样的文字、同样的滚动位置。`humanize_speed` 调整耗时，从 `fastest`（约人类节奏的五分之一）到 `relaxed`；`humanize_seed` 固定人设。`audit_mode` 为 `audit` 时，每次浏览器工具调用先录制它所在标签页的 DOM，并记到审计页上；结果不变。设置的修改持续到插件重启。

#### Token 影响

挂载本包的作用域里，每次请求多两个工具定义；结果是一个短对象。拟人化不增加 token，只让动作耗时更长。

#### KV Cache 影响

工具定义不变时前缀稳定；结果追加在可复用前缀之后。

### 示范录制工具

#### 模型看到什么

`headless_browser_recordings`（无参数）按时间倒序列出主人在接管页上做的示范录制，和 Claude in Chrome 交出专家示范一样：`{ "recordings": [{ "id": "rec_…", "startedAt": …, "endedAt": …, "url0": "…", "acts": 12, "utterances": 4, "transcriptStatus": "ok", "path": "…/rec_…/trace.json" }], "recording": null }`，`recording` 指正在进行的那一段。agent 用自己的文件工具读 `trace.json` 和旁边的 `SCHEMA_v0.md`：每个动作都带着能重现它的 `headless_browser_*` 调用（`{ "tool": "headless_browser_click", "input": { "x": 412, "y": 230 } }`），`transcript_status` 说明旁白为空是不是真的没说话。主人停止的录制会交给最近使用浏览器的会话，所以 agent 听到主人要给它示范时调用这个工具，主人停止后录制就会送进这个会话。`headless_browser_retranscribe_recording`（`recording_id`）把一段录制保存的音频重新转写，和 Claude in Chrome 的 retranscribe_recording 一样，回答同样的摘要；id 不存在时回答错误。两者都不操作页面，所以用户持有控制权时也能用。

#### Token 影响

挂载本包的作用域里，每次请求多两个工具定义；结果是每段录制一个短对象。trace 只有在 agent 自己读文件时才进入上下文。

#### KV Cache 影响

工具定义不变时前缀稳定；结果追加在可复用前缀之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **一个浏览器、一个挂载作用域** —— 路由是固定路径，所以一个 Host 只挂载一次；第二次挂载会在 `/headless-browser` 上冲突。浏览器是一个 Chromium、一套标签模型，不是每个 Session 一个，并行运行的 agent 共用它的标签页。
- **只能继续使用仍打开的标签页** —— Chromium 进程或浏览器上下文丢失后，标签页元数据无法重建页面或未保存的表单状态。
- **浏览器二进制由部署负责** —— `playwright-core` 不带浏览器，本包也不下载。没有 `PLAYWRIGHT_BROWSERS_PATH` 或账号缓存里的安装，每次工具调用都会带着启动器诊断失败。
- **下载在完成后才检查** —— 大小上限针对完成的文件，所以很大的下载在完成或两分钟限制把它取消之前，仍占用浏览器的临时目录；保活项离屏页面的下载不保留。
- **旁白需要安全页面和 key** —— 浏览器只给 HTTPS 或 localhost 页面麦克风权限；其他情况下录制只有动作、没有旁白。转写会把音频发到 `transcribeBaseUrl`；`transcribeKeyEnv` 里没有 key 时转写失败，设好 key 后用 `headless_browser_retranscribe_recording` 重新转写。
- **示范捕获脚本留在页面里** —— 录制结束后，捕获脚本仍装在它到过的页面里，录制器丢弃它之后发来的内容；新页面或浏览器重启后就没有了。
- **不设上限时录制一直保留到删除** —— 没有 `auditMaxMB` 或 `auditMaxDays` 就不会过期，所以长期开着审计模式或 `autoGif` 会让 `auditDir` 一直增长，直到主人在那里删除审计；上限在开始审计或写出 GIF 时检查，还在录的内容在结束前可以超过它。
- **自动 GIF 的帧跟在调用之后** —— 帧在调用返回时截取，调用不等它，所以紧接着开始的步骤（批量里的下一步）可能出现在帧里。
- **不指定标签页的调用记在当前活动标签页上** —— 主挂载里不带 `tab` 的调用（包括不带 `tab` 的 `open`）在执行前录制并记在共享浏览器的活动标签页上，它可能属于别的 Session，比如某个求职 worker；那个页面就会出现在调用方的审计里。`jobApply` 挂载从不记在活动标签页上。
- **取消等待时当前检查会先跑完** —— 取消页面等待后不再开始新的检查，但页面里正在运行的检查会先跑完，最多 40 秒。检查只读顶层页面，不读嵌入的 frame。
- **支持的是无头模式** —— `headless: false` 需要已登录的桌面会话；服务账号开不了窗口。
- **拒绝就是拒绝** —— 身份只改浏览器怎么描述自己，不改站点怎么判断：按地址、profile 或请求本身打分的站点仍然可以拒绝这个页面，本包不应答任何挑战。
- **守卫是保守的** —— 敏感名称表按词匹配，所以「Submit search」「Delete draft」也要主人确认；一次确认就是永不放过真实付款的代价。可见性评分读的是计算样式和几何，封闭 shadow root 里的元素无法做命中测试，会被拒绝。
- **站点规则是启发式的** —— 公共后缀表是固定的而不是下载的，未收录的两段后缀会把一个站点拆成两个，代价是一次拒绝。脚本可以用守卫看不见的 URL 导航；会改页面的 eval 读取文本里的绝对 URL 只当绊线，不当证明。
- **坐标点击只审计、不评分** —— 守卫记录那个点命中了什么，但不会因为命中的是不可见元素而拒绝，因为模型是在照着截图操作；敏感名称和站点规则照旧生效。
- **读取过滤看呈现方式，筛查看内容** —— 不开 `screenReads` 时，人能看见的文字无论写了什么都会返回，并作为不可信数据包装。筛查覆盖读取的文字和截图；网页标题、无障碍名称、`<option>` 标签，以及点击或输入结果里的名称不筛查。呈现过滤漏掉无障碍名称里的 `aria-label` 等属性文字、被其他元素盖住的文字、对比度很低但不为零的文字，以及定位元素或背景图片上的白底白字。还在淡入的内容要等下一次读取。
- **复选框和单选框接受 "true" 或 "false"** —— 对原生复选框或单选框、它们的 label，或 ARIA role 为 `checkbox`、`switch`、`radio` 的元素调 `headless_browser_type` 并传 `true` 或 `false`，会先读出它的状态，只在状态不同时经守卫点击它（原生输入框被隐藏时，点人能点到的 label 或页面画出的框），再在最多 750 ms 内重读状态，和 Claude in Chrome 的 `form_input` 一样；结果多出 `checked` 和 `previous`（`checked`、`unchecked`、`mixed`、`selected`、`not selected`）。被禁用的控件、对已选中的单选框传 `false`（应改选同组的另一个）、点击会翻到另一侧的半选框，以及点击后状态没有跟上，都会被拒绝。匹配到多个元素的选择器或其他元素，按原样输入这段文本。
- **会打开列表的按钮或组合框按选项文字选择** —— 对不可编辑的 `aria-haspopup="listbox"` 或 `role="combobox"` 元素调 `headless_browser_type`（Workday 的「How Did You Hear About Us?」是一个 `<button aria-haspopup="listbox">`，打开后是分层、可搜索的多选框）：除非 `aria-expanded` 说明列表已打开，否则先点开；把文字输入弹出层里的搜索框（有焦点的文本输入框，否则是画出来的 `searchBox` 或搜索输入框）；按键后没有列出任何选项时再按 Enter（Workday 的提示框只在 Enter 后列出匹配项）；然后经守卫放行，点击 `matchOption` 选中的唯一 `option`、`menuitem` 或 Workday `promptOption`。选中结果从选项的 `aria-selected`、`aria-checked` 回读，或在列表关闭后从控件自身文字和它旁边的标签回读，`selected` 返回该选项的标签。没有唯一匹配时什么都不选，错误里列出选项（用文字搜索没有任何结果时列出全部选项），列表保持打开；选项带有下一层列表时，下一层保持打开并列出其选项，再输入一次指定要选的那个；点击之后控件没有显示已选中的，也会报告。空文本和任何可编辑字段不受影响。
- **原生下拉框按选项文字选择** —— 对 `<select>` 调 `headless_browser_type` 会选中标签（其次是 value）与文本相同的可用选项（忽略大小写和空白差异），否则选文本唯一开头或唯一包含的那个选项，并在 `selected` 里返回它的标签；文本有歧义或不存在时拒绝，并按 Claude in Chrome 的写法列出它可能指的选项（`Option "Maybe" not found in #auth. Available options: "Yes, I am authorized" (value: "yes"), "No". Type one of them.`）：文本命中多个时只列包含它的选项，否则列出除空 value 占位项以外的全部可用选项，最多 20 个，下一次输入不必先读取。对可搜索下拉框的输入框（`role="combobox"` 或 `aria-autocomplete="list"`），文本按键盘逐键输入，因为直接写入的值打不开 react-select 的列表；它打开的列表（`aria-controls`）里文本指名的那个可见选项经守卫放行后被点击，并在 `selected` 里返回，否则列表保持打开，由模型自己点选。还在淡入或滑入的选项（Eightfold 的菜单从 opacity 0 开始）会在最多 1.5 秒内重新测量，之后再交给守卫判断；始终不显示的选项照样被拒绝。传 `enter: true` 时，输入完文本后会在该字段里按一次回车，用于只在回车后才列出匹配项的搜索框（Workday 的 School or University、Field of Study 选择框）；可搜索下拉框随后照上面的方式读列表并选中，普通输入框则保持列表打开、等模型点选。守卫先放行字段才会输入，所以回车不会落到被拒绝的字段上。
- **日期和职位控件会核对写入结果** —— `headless_browser_type` 会清除日期数值框，逐个按下数字键，在控件仍有焦点时用 Tab 确认，然后核对保留的数字。Workday 日期下拉框按显示的选项文字选择。SmartRecruiters 职位输入框会在失焦时丢弃只输入、未选择的文字，所以工具会点击建议列表里提供所输文字的条目（或站点自己的同名职位条目），离开输入框后核对保留的职位名。没有条目与所输文字相符时，再以同样方式处理可选的 `resumeTitle`（简历中同一段经历的等价职位名，未传则用原输入），最后才用 Tab 和已获守卫放行的输入框发送原生 input/change 事件。这些路径不按回车，也不推进表单。
- **读取拿到的是渲染后的文本** —— `headless_browser_read` 返回页面渲染出来的内容：折叠或隐藏的内容不在其中，selector 命中多个元素时只读第一个，shadow root 里的文本也不属于文档 body。不带 selector 读取时，`frames`（`url`、`width`、`height`）列出每个至少 200 × 100 像素的内嵌 http(s) 页面，最多五个，并在 `[frame <url>]` 一行之后附上每个页面的文本：iCIMS 把整张申请表放在一个同站 iframe 里，单独打开那个 iframe 的地址只会跳回外层页面。页面本身匹配不到的 selector，读取、点击、输入、上传和填已存凭据时会按顺序到这些内嵌页面里找；守卫这时按内嵌页面的地址判断目标，已存凭据也归属于那个页面的 host。作业列表在折线以下的行就在文本里，尽管任何一张视口截图都拍不到它们。
- **站点的弹窗会变成标签** —— 页面自己打开的窗口（"Continue with Google" 登录、`target=_blank` 链接）会被收为标签并设为当前标签，接管页里也一样，超过标签上限也照收；`headless_browser_click` 等它 250 毫秒，在 `popups`（`tab`、`opener`、`url`）里写明它，它自己关闭后打开它的标签重新成为当前标签。启用上限检查时，下次打开新标签页仍需在 `maxTabs` 上限内腾出位置。每次导航的期限是 `navigationTimeoutMs`（默认 45 秒），打开页面超时后会再试一次才报错。渲染进程崩溃的标签页（Playwright 的 "Target crashed"）会被关闭，失败的调用会告诉 agent 重新打开该页面；反复崩溃说明浏览器内存不足。渲染进程连续 5 分钟占满一个核心而不让出（页面脚本陷入死循环，它所在标签页和标签列表上的调用都会一直等下去）时会被结束，等在上面的调用随之按这种崩溃失败；日志里以 `ran a full core` 记下它。一分钟内没有控制任何打开标签页的 Service Worker 会被停掉（Playwright 挂着 DevTools，Chrome 不会在空闲时自己停掉它，于是每个站点的 worker 在标签页关掉后还各占一个渲染进程）；之后在它作用域内打开页面时 Chrome 会再启动它，日志里以 `service worker(s) no open tab used` 记下这些来源。
- **ref 跟着文档走** —— 导航或刷新会开一张新的 ref 表，所以之前的 ref 在下一次 `headless_browser_read_page` 或 `headless_browser_find` 之前都不指向任何元素。树只列人能看见的元素；find 也会列出隐藏元素，并标明。每个文档的遍历最多 10000 个元素、400 层嵌套，封闭 shadow root 里的元素不会列出。find 按词排序而不是按含义：除了它认识的控件类别词，没有同义词；它花在细节上的时间到 1.5 秒后，后面的元素只按名称搜索。
- **画面只实时** —— 只有接管页连着时才有帧，不录制，Chrome 繁忙时会掉帧。静止页面不会产生新帧，后连上来的页面看到的是最后画出的那一帧。渲染进程崩溃会结束推流，重新加载页面并连接之后画面才会回来。
- **接管地址需要 Web 服务器** —— 在没有 Web 服务器的组合里，`headless_browser_hand_over` 只返回 `/headless-browser`，用户打不开。
- **生成的目录跟着挂载走** —— `docs/tool-catalog.md` 和 `docs/config-catalog.md` 只有在某个组合挂载本包并运行生成器之后，才会列出本包的工具和字段。
- **页面没有做本地化** —— 服务出去的页面文案固定为中文，和由 locale 拥有文案的 Client 插件不同；它不属于任何 Client bundle。
- **登录测试是启发式的** —— 它读结构不读含义：同源、没有密码框也没有一次性验证码的页面就算通过，哪怕它不是主人想要的那一页；只弹验证码的挑战看起来也像一个普通页面。这次访问仍然会续上站点允许续的部分。
- **保活项没法替你登录** —— 访问续上的是站点还认的会话。站点自己的会话真的没了之后，只有人才能恢复：条目标成 `needs-human`，通过事件总线最多每小时重复一次通知，本包自己不发消息。
- **保活是看不见的** —— 它的离屏页面不在标签条里，也没法在接管页上看；页面池最多两个，站点弹出对话框时检查就停在它落到的那个页面上。
- **cookie 会进入会话记录** —— 一次 cookie 调用的值会进模型的历史，也就进了磁盘上的会话日志，因为调用方要的就是它们；本包自己不写也不记任何值。在不该让任何 agent 看到它们的地方，`cookies: false` 去掉这个工具。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注不是权威上下文：它是未定方向和给维护者的记录。

- 页面刻意不加载 Client bundle：Host 只服务一个静态文档，所以在没有额外扩展 Web UI 的组合里也能用。
- 输入只在用户持有控制权时接受。空闲页面因此不会动 agent 的浏览器，agent 也不会在用户操作时挪动页面。
- 用户持有控制期间截图仍然可用；它只读页面，不抢输入。
- 需要浏览器的测试先解析 `chromium.executablePath()`，没有二进制就跳过，所以没装 Playwright 浏览器的 checkout 仍会跑其余全部用例。

</details>
