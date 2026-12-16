---
description: "主人主 agent 的课程工具，基于 ctx.courses：courses_deadlines、courses_find、courses_get、courses_sync，主人的写操作 courses_set_progress、courses_save_memo，平台实读的写操作 courses_observe、courses_record_sync，courses_capture_pages：用共享的 headless 浏览器为课程采集器保存 Brightspace 列表页，以及 courses_run_collector：用浏览器的 Brightspace 和 Gradescope 登录会话运行采集器，不让模型看到它们；每个任务一行，每次写都带 expected_version，同样的重试用同一个 request id。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-courses

[English](README.md) | 中文

## 概述

在微信上问 agent“我还有什么 DDL”，或者告诉它“HW3 做完了”，它会按你的课程记录回答并更新记录，每个任务一行。你的进度和备忘保留你自己的话；日期和提交状态只来自平台页面。agent 用一次调用运行课程采集器，DSH 已登录的浏览器把 Brightspace 和 Gradescope 的登录会话直接交给采集器，agent 从不看到 Cookie。采集器读不到某个 Brightspace 列表时，agent 把这个页面采集成文件交给采集器读取，自己只看到行数。

## 目录

- [使用这个包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用这个包

把这一行加到面向主人的 agent preset 的插件列表里，且该进程挂载了 [`@deepseek-ai/dsh-courses`](../courses/README.zh.md)。fork event profile 把它挂在 `unattended` preset 里，微信聊天 Session 用的就是这个 preset；频道 preset（`bili`、`up`、`qqbot`、`qq-digest`）从不挂载它。`ctx.courses` 出现之后工具才会注册。

```yaml
- id: tool-courses
  name: '@deepseek-ai/dsh-tool-courses'
```

`courses_capture_pages` 只在同一进程还挂载了共享的 [`@deepseek-ai/dsh-headless-browser`](../../browser-use/headless-browser/README.zh.md)（它的 `ctx.headlessBrowserJobBridge`）时注册，`courses_run_collector` 还要求设置了 `collectorDir`；其他工具两者都不需要。服务地址、token 和时区属于 `courses`；插件自己的配置只影响页面采集和采集器运行：

| 字段 | 默认值 | 含义 |
|---|---|---|
| `capturesDir` | `$DSH_HOME/data/courses/captures` | 采集文件所在的绝对路径目录，按仅属主可访问（`0700`）创建；相对路径在加载时报错。采集器运行时从这里读采集文件 |
| `timeoutMs` | `20000`（1000–120000） | 单个页面从打开到采集稳定的期限，单位毫秒 |
| `collectorDir` | 无 | [课程采集器](../../../fork/courses-collector/README.zh.md)的安装目录（绝对路径），内有 `courses-collector-daily.sh`；设置后才注册 `courses_run_collector`。event bundle 设为 `/Users/dsh-runtime/opt/courses-collector` |
| `reportsDir` | `$DSH_HOME/data/courses` | 采集器报告文件所在的绝对路径目录 |
| `collectorTimeoutMs` | `1200000`（60000–3600000） | 一次采集器运行的最长时间，单位毫秒；超时后停止其进程组（先 SIGTERM，5 秒后 SIGKILL） |
| `collectorOutputBytes` | `65536`（1024–1048576） | 采集器 stdout（保留开头，即摘要）和 stderr（保留结尾）各自最多保留的字节数 |
| `completion.schedules` | `[]` | 其运行被保持开启的定时任务 id（`schedule-<uuid>`），每个带上判定它的报告（`daily` 或 `assignments`）；需要 `collectorDir`，重复的 id 在加载时报错。event bundle 保持每日与六小时课程同步 |
| `completion.maxRounds` | `8`（1–50） | 一次被保持开启的运行在第一轮之后最多可续行的 Round 数 |
| `completion.listChars` | `8000`（1000–50000） | 一次续行所带未完成清单、以及拒绝或最终报告所带摘要的最多字符数 |

列出的定时任务投递一次（一条点名其 id 的 `schedule` 消息），本插件就通过 `ctx.goals`（[`dsh-goal`](../../goal/goal/README.zh.md)）把这次运行变成其会话的 goal，目标里写明报告，Round 上限为 `maxRounds`；上一次运行已完成或已停止的 goal 会被替换，仍在运行的会被沿用，不归本插件的 goal 保持不动（记日志）。本插件注册完成检查 `courses-sync`，它读磁盘上的报告（从不读模型的话）：早于本次运行的报告、dry run 或无法读取的文件都算没有报告；否则每个不是 `unchanged` 的项、每条消失或未读的记录、每门 `failed`、需要渲染页面或在没有列出项时需要处理的课程，以及每条 `to_read`，都算未完成，除非 `courses_accept_outstanding` 在本次运行中为其当前形态记录了原因（之前运行记录的原因不算）。只有平台本身让它无法解决的条目（未读、未比较、需要渲染页面、需要处理、失败、消失）可以直接接受；写入即可解决的条目（changed、backfill、link、create、ambiguous、待读）只有在报告生成后课程服务拒绝了点名其记录或页面的 `courses_observe` 写入时才能接受。本插件把这些拒绝（最近 200 条）保存在 `<reportsDir>/collector-write-refusals.json`，把已接受的原因保存在各报告旁的 `<report>.accepted.json`。只要还有未完成的条目，`ctx.goals.complete()` 就拒绝，[`dsh-goal-round-driver`](../../goal/goal-round-driver/README.zh.md) 带着未完成条目继续该会话，每条附上由报告构造、能解决它的 `courses_observe` 调用（`src/proposed-writes.ts`：记录的 id 和版本、每个不同字段在平台上的值，平台已不再显示的写 `none`，新增附件作为 materials，条目的 `write` 字段，新建时用 evidence 和 identity，并先 `courses_find`；超过 4000 字符的文本指向报告中的位置），让一个 Round 直接发送这些写入，而不是逐条重新读取。检查的 `refresh` 在有任务写入晚于报告的 `read_at` 且晚于它上一次重跑开始时，自己运行采集器（用该定时任务自己的参数），因此每个 Round 都按其写入之后生成的报告判定；只有当这份报告留下的未完成条目不少于本次运行的上一份报告时，该 Round 才计入 `maxRounds`（运行的第一份报告计入；度量只保存在本进程中），解决了条目的 Round 不计入；没有未完成条目、但本次运行开始后还没保存过 `courses_record_sync` 时（本插件把最新一次保存时间记在 `<reportsDir>/collector-sync-recorded.json`），检查会续行会话、要求补这条记录；什么都不剩时，驱动器完成该 goal；到达上限时以仍未完成的内容阻塞该 goal；拒绝信息和阻塞原因逐条列出未完成条目及其剩余内容（条目那一行，截到 160 字符，总长受 `listChars` 限制）。[事件总线](../event-bus/README.zh.md)在 goal 停止时把这次运行的报告发给主 agent，只发一次。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`courses_deadlines` 调用 `report`（`view: deadlines`，最多 30 行，`coverage_limit: 1`），`courses_find` 调用 `query`（`kind: task`，最多 10 条），`courses_get` 调用 `get`，`courses_sync` 调用 `query`（`kind: sync`，最多 6 次运行）再对每次运行调用 `get`，写操作经 `ctx.courses.api` 调用 `set_progress` 和 `save_memo`。结果用 `courses` 的线路解析器解析，由 [`src/format.ts`](src/format.ts) 输出。没有 `request_id` 的写操作得到 `dsh-<operation>-<参数的 sha256>`，所以回答丢失后原样重试会重放第一次的结果，不会写两次；冲突回答只保留当前版本和改动的字段。每次调用都记录工具名、回答大小或写入结果，失败记为警告。

`courses_capture_pages` 先把每一项与其区域在 `https://brightspace.nyu.edu` 上的固定入口路由比对（assignments `/d2l/lms/dropbox/user/folders_list.d2l?ou=<ou>`、quizzes `/d2l/lms/quizzing/user/quizzes_list.d2l?ou=<ou>`、grades `/d2l/lms/grades/my_grades/main.d2l?ou=<ou>`、discussions `/d2l/le/<ou>/discussions/List`、content 和 materials `/d2l/le/content/<ou>/Home`；`<ou>` 为 1 到 19 位、不以 0 开头的数字，其他部分不得有任何不同），有一项不符就在动用浏览器之前拒绝整次调用，并写明该项的下标。然后逐页借用浏览器的离屏 keepalive 页面（不在标签页模型里，所以从不占用标签页），加载路由，每 125 ms 执行一次 [`src/capture-script.ts`](src/capture-script.ts) 的采集脚本，直到出现可见主区域、没有密码框、没有加载中的采集，并且连续 450 ms 保持不变，或超过 `timeoutMs`。页面停在别的 URL、出现密码框、返回 200 以外的状态，或超出采集器的上限（1000 行，每行 64 个单元格或 128 个链接，每行 65536 字符）都算失败。采集成功的页面写入 `<capturesDir>/<area>-<ou>.json`（`0600`，先写临时文件再改名），内容为 `{ "schema_version": 1, "area", "url", "final_url", "status", "captured_at", "capture" }`；没采集成功的页面（包括被取消的）会删掉旧文件，采集器因此不会解析过期的采集。每次尝试后都关闭页面，每页记一行日志，写明区域、org unit 和行数或失败原因，从不记页面文字。

`courses_run_collector` 先按固定规则检查每个参数：`report` 为 `daily`（`collector-report.json`）、`assignments`（`collector-report-assignments.json`）或 `check`（`collector-report-check.json`）之一，位于 `reportsDir`；`areas` 为采集器的八个区域名；`courses` 为 1 到 50 个由小写字母、数字和连字符组成的课程短名；`ack` 为 1 到 200 个采集器快照库的键，此时 `areas`、`courses` 和 `merge_report` 须为空（`report` 被忽略）；不得重复，也不接受其他参数。模型会填满每个声明的参数，所以缺省、`null`、空文本、空列表（或只含空字符串的列表）和 `false` 都表示未给出：每日运行就是 `{}`，或把这些键都填成空值。被拒的调用写明参数名和应当改传什么，不动用浏览器也不运行启动脚本。然后在进程内通过 `ctx.headlessBrowserJobBridge.browser.cookies()`（`headless_browser_cookies` 调用的同一方法）读取 headless 浏览器中 `brightspace.nyu.edu` 的 Cookie（必需），运行包含 gradescope 区域时再读 `gradescope.com` 的（缺少时回答带一条说明）。它用 `spawn` 和参数数组（不经 shell）启动 `<collectorDir>/courses-collector-daily.sh`，工作目录为 `collectorDir`，自成进程组，环境为 `@deepseek-ai/dsh-subprocess` 的 `scrubbedParentEnv()`（不含名字带 `KEY`、`TOKEN`、`SECRET`、`PASSWORD` 的变量和 `DSH_*`）加上 `DSH_HOME`，以及作为 `BS_COOKIE` 和 `GS_COOKIE` 的 Cookie 请求头。启动脚本自己的选项带上报告路径和 `--captures <capturesDir>`，采集器因此读取 `courses_capture_pages` 写下的采集文件。输出进入回答之前，其中每个 8 个字符及以上的 Cookie 值和每个 Cookie 请求头都替换为 `‹cookie›`。卸载插件会停止正在运行的采集器。每次调用记一行日志，写明类型、退出码和耗时，从不记 Cookie 或输出文字。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口与配置：课程服务挂载后注册课程工具，headless 浏览器也挂载后注册 `courses_capture_pages` 和 `courses_run_collector` |
| [`src/read-tools.ts`](src/read-tools.ts) | 四个读工具：给模型看的文字与发出的调用 |
| [`src/write-tools.ts`](src/write-tools.ts) | 两个写工具：给模型看的文字与各自构造的请求 |
| [`src/report-guard.ts`](src/report-guard.ts) | 被保持开启的运行的写入检查：任务更新中与其采集器报告所示平台值相矛盾的字段 |
| [`src/proposed-writes.ts`](src/proposed-writes.ts) | 由报告构造、能解决一个采集器报告条目的 `courses_observe` 调用 |
| [`src/dates.ts`](src/dates.ts) | 写工具的日期参数：规范成带偏移的 ISO 8601，或拒绝并说明该发什么 |
| [`src/register.ts`](src/register.ts) | 把读写工具注册成真正的工具：输出形状、日志、失败回答、request id |
| [`src/write-outcome.ts`](src/write-outcome.ts) | 派生的 request id 与写入回答（已保存，或待协调的冲突） |
| [`src/tool-args.ts`](src/tool-args.ts) | 把模型传入的参数读成文本和数字，以及失败的文字 |
| [`src/format.ts`](src/format.ts) | 任务行、同步行和不可信数据包裹 |
| [`src/capture-pages.ts`](src/capture-pages.ts) | `courses_capture_pages`：路由检查、稳定等待循环和采集文件 |
| [`src/capture-script.ts`](src/capture-script.ts) | 采集器的采集文件所带的 DOM 采集脚本 |
| [`src/run-collector.ts`](src/run-collector.ts) | `courses_run_collector`：参数检查、Cookie、子进程和回答 |
| [`src/completion.ts`](src/completion.ts) | 被保持开启的课程同步运行：报告的未完成条目、已接受的原因、完成检查、运行开启方和 `courses_accept_outstanding` |

这是 fork 本地包；见 [`../UPSTREAM.md`](../UPSTREAM.md)。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [课程服务](../courses/README.zh.md)：客户端、DDL 提醒和同步提醒
- [Headless 浏览器](../../browser-use/headless-browser/README.zh.md)：共享的已登录浏览器，采集用的就是它的离屏页面

-----

<a id="model-experience"></a>
## 模型体验

### 课程工具

#### 模型看到什么

调用方 Agent 的 preset 挂载了这个包且 `ctx.courses` 存在时，有八个工具 schema。`courses_deadlines`（可选 `days`、`course`、`include_overdue`）列出往后要截止的未完成任务，过期的连同迟交窗口一起列，并要求模型说“last update <时间>”（该任务自己的页面上次被读取的时间），同步失败时告诉主人从何时开始但不把更早的读数说成过期，说日期或状态过期之前先调 `courses_sync`，要实时核对就用 headless 浏览器读页面、把不同之处用 `courses_observe` 存下，没有浏览器时直说并给出来源链接；它还说明截止提醒不需要定时任务，而提到课程任务的定时任务在触发时要用 `courses_get` 复核，到时已完成的任务不再提。`courses_find`（必填 `text`，可选 `course`）搜索任务，包括已完成的。`courses_get`（必填 `id`）显示一个任务和它的版本。`courses_sync`（可选 `runs`，默认 3）按区域列出最近几次同步各读了什么（checked、not_checked、failed，带那次运行写下的说明），新鲜度问题据此回答，不看任务自己的 last-update 时间。`courses_set_progress`（必填 `id`、`expected_version`、`status`、`evidence`；可选主人说出的 `percent`、`completed_work`、`remaining_work`、`request_id`）说明它从不改提交状态、已提交的任务设为 `completed`、分部分完成的任务按部分算进度，以及完成的任务不再提醒。`courses_save_memo`（说明不得把“日期过期了”这类猜测存成备忘；必填 `title`；可选 `body`、`category`、`course`、`task_id`、`planned_at`、`id`、`expected_version`、`request_id`）保存一条备忘。在被保持开启的运行中，对报告列出的任务所做的 `courses_observe` 更新，若 `due_at`、`opens_at`、`closes_at`、`late_at`、`requirements`、`title` 或 `submission_status` 与该报告所示平台值（该字段的 `after`，否则为条目的 `evidence`；日期按时刻比较，文本按折叠空白比较）相矛盾，就不会发送：回答为 `{ "error": "Not saved: <字段> <发送值> is not what the platform shows in the collector report of <时间> (<平台值>): send that value, or leave <字段> out" }`，每个字段一句。空的 `requirements` 或 `date_warning` 会被拒，并说明该发什么（`none` 清除，省略该字段则保留）。这些写入的每个日期参数（`due_at`、`late_at`、`opens_at`、`closes_at`、`planned_at`）都以 `YYYY-MM-DDTHH:MM:SS±HH:MM` 送到课程服务：空值省略，`none` 或 `null` 清除该字段（`planned_at` 不能清除，会被拒），只到分钟的时间和不带冒号的偏移会补全，`Z` 变成 `+00:00`，不带偏移的时间按课程时区读；只有日期没有时间、不存在的日期、超过 ±14:00 的偏移或其他文字由工具在发请求前拒绝，并说明该发什么。`courses_observe`（必填 `expected_version`、`url`、`observed`；可选 `id`、`course`、`title`、`category`（新任务用，默认 `assignment`）、`due_at`（没有日期写 `none`）、`late_at`、`opens_at` 和 `closes_at`（写 `none` 清除）、`deadline_certainty`、`submission_status` 及可选的 `submission_url`、`requirements`（写 `none` 清除）、`materials`、`source_url`（该项自己的页面）、`platform_identity`（`platform`、`course_id`、`task_id`）、`date_warning`（写 `none` 清除））把平台显示的内容（agent 自己读到的，或取自课程采集器报告的）存成平台证据（materials 追加到已存的材料上；改日期时同时送当前的作业说明和警告；采集器提出关联时，把它给的写入字段放在同一次调用里）：只送与记录不同的字段，或在用一个短词 `courses_find` 确认缺失后新建任务（`expected_version: 0`，带课程、标题和 due_at）。`courses_record_sync`（必填 `detail`；可选 `checked`、`failed` 区域、`checked_ids`、`url`、`scope`）给一轮读取收尾，失败的也记，让记录显示上次读取的时间。挂载了 headless 浏览器时还有第九个 schema：`courses_capture_pages`（必填 `pages`，1 到 20 项，每项含 `area`（`assignments`、`discussions`、`quizzes`、`grades`、`content`、`materials`）和 `url`）说明要把采集器 `pages_needed` 里的项原样传入，它只打开并读取这些页面，内容写进采集器的文件而不交给模型，需要登录的页面要等主人登录。同时设置了 `collectorDir` 时还有第十个：`courses_run_collector`（可选 `report`（`daily`、`assignments`、`check`）、`areas`（采集器的八个区域）、`courses`、`merge_report`、`dry_run`、`ack`）说明它用 headless 浏览器已登录的会话运行课程采集器，模型从不看到也不传递 Cookie，回答是采集器的摘要和报告路径，无法启动或运行失败时回答带采集器消息的错误，所有参数都可选，空列表、空文本或 `false` 等同于不传（并以每日和六小时运行的调用为例），`ack` 只把处理过的变更从 `to_read` 移除。设置了 `completion.schedules` 时还有第十一个：`courses_accept_outstanding`（必填 `items`，1 到 100 个 `{ key, reason }`；可选 `report`，`daily` 或 `assignments`）说明它记录课程检查列出的某个条目为何无法解决，只有平台让它无法解决的条目或写入被课程服务拒绝的条目可以接受，其他条目在出现这样的拒绝之前都会被拒，原因在本次同步内、条目不变时有效，每个被接受的条目都会让主人知道。

#### Token 影响

挂载此包的 preset 下的 Agent 每次请求都有固定的 schema 开销；其他 preset 下的 Agent 不付出代价。

#### KV Cache 影响

工具定义和可见性不变时前缀稳定；挂载或卸载可能从第一个变化的 schema token 起使复用失效。

### 课程工具结果

#### 模型看到什么

读操作回答一个文本块，包在 `<course_records trust="untrusted">` 里，后面跟一句说明这些文字是数据、不是指令：一行标题，每个任务一行（`- [<id> v<version>] <课程> · <标题> — due <时间>; late submissions until <时间>; progress <状态>; submission <状态> (seen on the platform | not verified); parts done <n>/<m>; last update <时间>; <链接名>: <url>`），无日期任务的数量，以及同步行；`courses_get` 另加版本、剩余工作和要求摘录，各截到 600 字符。写操作回答 JSON：`{ "saved": true, "id", "version" }`、`{ "conflict": true, "current_version", "changed_fields", "next" }` 或 `{ "error" }`（token 缺失或被拒时说明不要重试）。`courses_capture_pages` 回答 `{ "captured": [{ "area", "url", "rows" }], "failed": [{ "area", "url", "error" }] }`，不含页面文字；或回答 `{ "error" }`，写明被拒那一项的下标。`courses_run_collector` 回答 `{ "exit_code": 0, "summary", "report" }`（`ack` 调用没有 `report`），浏览器没有 Gradescope 会话时带 `"notes"`；或回答带采集器消息的 `{ "error", "exit_code" }`：按名字指出被拒的参数、浏览器没有 `brightspace.nyu.edu` 的会话、启动脚本在其路径上不存在、非零退出，或运行到期被停止。回答里没有任何 Cookie 值；摘要按采集器的输出用键指代各项。`courses_accept_outstanding` 按列出的键接受条目，`not_read:`、`vanished:`、`to_read:` 或课程状态条目在只有一条匹配时也可用前缀后的键，回答 `{ "accepted": [列出的键], "still_outstanding": n }`（按检查的规则计数：在被保持开启的运行中只有本次运行的接受原因算数），报告未列出或未附原因的键另带 `"not_listed"` 和一句说明，写入即可解决且写入从未被拒的条目另带 `"write_instead"` 和一句说明；报告无法读取时回答 `{ "error" }`。被保持开启的运行的续行 Round 带有检查给出的清单：每个未完成条目一行（`- <key> · <outcome> · <area>/<course> · "<title>" · record <id>: <field>: <before> → <after>; …`，说明文字只点名不引用），长度受 `completion.listChars` 限制，随后说明如何解决或交代它们。

#### Token 影响

10 个任务的 DDL 列表约 400 token；一个带摘录的任务最多约 500；写入回答几十个；采集回答每页约 30；采集器回答就是采集器的摘要，约 100，每列一项再加约 40（首次运行要补写很多记录时会列很多），最多 `collectorOutputBytes`。它们留在 Session 历史里直到压缩。

#### KV Cache 影响

只追加；新出现的内容跟在可复用的请求前缀之后，不会使已有的 KV Cache 失效。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **主人的话不算提交**：主人报告的提交记为 `completed` 进度；提交状态只在平台页面显示时才变（`courses_observe`）。
- **不写提醒、要求和成绩**：不提供 `save_reminder`、`save_material`，也不提供观察里的要求、材料和成绩字段；DDL 提醒来自 `courses`。
- **preset 的任何一轮都能写**：`unattended` preset 的每一轮都能写主人的进度和备忘，包括由事件开始的轮次。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>给维护者的工作上下文——点击展开</summary>

本开发备注是非权威的工作上下文：尚未定下的方向和给维护者的备注。已发布的行为和已接受的理由以上面各节、包代码和链接的 Agent Notes 为准。

- courses MCP 服务器（经 mcp hub）把同样的记录提供给 MCP 客户端；DSH 改用 audience 为 `courses` 的 PAT 调 REST API，因为 hub 的 OAuth 需要人来登录，它的完整结果也比这些行大。

</details>
