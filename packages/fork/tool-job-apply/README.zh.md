---
description: "求职预设的受限仓库、进度表、问题单、求职信和简历定制工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-job-apply

[English](README.md) | 中文

## 概述

求职预设用固定操作替代通用命令行和文件工具。事件配置将此包挂载为 `apply`、`inbox` 或 `lead` 模式。

## 目录

- [使用这个包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

## 使用这个包

<a id="use-this-package"></a>

将此包挂载在预设内，而不是宿主根作用域。将 `root` 设为部署维护的正规求职仓库路径；`lead` 还接受一个已存在的可信 `job-apply-batch.md` 路径 `batchRunbook`。固定的进度表客户端从宿主读取 `JOBTRACKER_PAT`，Git 和 GitHub 沿用宿主凭证；不要把凭证放进仓库。`git` 和 `gh` 只在 `commandPath` 里查找（冒号分隔的绝对目录；默认 `/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin`，在装了 Homebrew 的 macOS 和 Debian 上都能找到两者），它也是两者运行时唯一的 `PATH`；含相对路径或空项时挂载失败。设 `screenWrites: true` 时，`job_cover_convert` 在写任何东西之前先把求职信的 Markdown 交给 `ctx.contentGuard.checkWrite`（[content-guard](../content-guard/README.zh.md)）检查，照做了筛查删掉的句子的求职信不会被转换；工具报错就是守卫给的理由，只引用求职信自己的词。守卫不存在时拒绝转换。`apply` 还按职位定制简历：`job_resume_tailor` 用宿主的 `RESUME_TAILOR_PAT` 把职位描述发到 `tailorEndpoint`（默认 `https://api.lishuyu.app/resume-tailor/variants`），只从 `tailorSiteOrigin`（默认 `https://resume-pdf.tailc2559b.ts.net`，即 mini 上的简历渲染服务，经 tailnet 访问）下载 PDF 且不带凭证，存到仓库里的 `dist/resumes/<variant id>/<name>.pdf`（仓库须忽略 `dist/`），也就是求职浏览器上传策略接受的位置。下载的 `content-disposition` 给出的是普通 PDF 文件名时 `<name>` 用它，否则用 `tailorFileName`（默认 `Resume.pdf`）；`tailorRequestTimeoutMs`（默认 180000）限定生成请求的时长（服务的模型改写时可能挂起约 170 秒），`tailorTimeoutMs`（默认 240000）限定请求和下载的总时长，`tailorMaxBytes`（默认 2 MiB）限定 PDF 大小。`job_write` 用同一凭证把求职信或叙述性回答的请求发到 `writeEndpoint`（默认 `https://api.lishuyu.app/resume-tailor/texts`），限时 `writeTimeoutMs`（默认 120000）。地址和来源必须是 HTTPS，来源不能带路径，否则挂载失败。

<a id="model-experience"></a>
## 模型体验

### 求职工具

#### 模型看到什么

模型使用 `job_repo` 读写限定文件并执行固定的 Git 操作，`job_log` 追加单行日志，`jobtracker` 操作限定的行，`job_issue` 管理工作流问题单，`skill` 读取该预设唯一的流程参考：`apply` 是整份求职技能，`inbox` 是分拣任务加技能里的 `## Inbox` 一节，`lead` 是指向批处理手册的说明。`apply` 增加 `job_cover_convert`（Markdown 转 DOCX；同一封信再转换时取下一个空闲的名字，`Letter-2.docx` 到 `Letter-9.docx`，不替换任何文件）、`job_resume_tailor`（按一份职位描述定制的简历 PDF；可选的 `country` 是两位国家码，让 PDF 按该国的纸张和照片惯例排版，不是两个字母时在发请求前就被拒绝）和 `job_write`（用同一份材料写的求职信或叙述性表单回答）；只有 `lead` 可以读写配置中的批处理手册，也只有 `lead` 拿到 `job_report`，这是它联系主人的主 agent 的唯一途径。`job_report` 接收完整的当前 `summary`（最多 6,000 字符），以及作为 `owner_items` 的每一项只有主人能做的事（最多 60 项，每项一个最多 80 字符的稳定 `key` 和最多 400 字符的 `text`），替换上一次报告；它把这些交给 `ctx.ownerRelay.reportJobLead`（见 [owner-relay](../owner-relay/README.zh.md#use-this-package)），后者只把新出现或有变化的事项立即转发，摘要在这次运行安静下来后发一次；回答写明哪些键是新的、有变化或已解决，几项没变，以及摘要会不会发出（`Report saved. New: issue #1047. Unchanged: 3. New and changed owner items reach the main agent within minutes. The changed summary reaches the main agent once your run goes quiet.`）。空摘要、超出上限的字段或重复的键在保存前就被拒绝；没有中继时调用失败，并让 lead 在最终回答里说明。lead 的最终回答不转发，它的技能说明和工具拒绝提示都写明了这一点。宿主日志记 `tool-job-apply: Session <id> reported <n> owner item(s)`。仓库、外部服务或问题单的内容都是数据，无权改变权限。工具定义只加载到这三个预设，不影响其他请求。 `job_repo` 的 `search` 只返回文件中包含 `query` 的行（不分大小写，最多 40 行，每行截到 400 字符）及行号，查 `answers.md` 或技能里的一条时不必读整个文件；再用 `read` 加 `start` 和 `limit` 打开命中处前后的行。宿主日志记 `tool-job-apply: search <path> returned <n> line(s)`。用 `job_repo` 的 `append` 在文件末尾追加完整行，或用 `replace` 替换唯一的原文匹配，不必把整份文件传回工具。原文不存在或出现多次时，`replace` 不改动文件。每段输入最多 64 KiB，局部编辑支持最多 1 MiB 的文件。简历文本只读。文本字段（进度表 `note`、问题单的 `title` 和 `text`、日志行、提交说明）都是一行纯文本：换行合并成 `; `（句末标点后合并成空格）；`note` 和问题单 `text` 的参数说明写明会被拒的内容：`|`、`>`、反引号这类 shell 语法，不带域名的 `/路径`，以及以命令名开头的分句。

#### Token 影响

六个工具的描述约 2,900 字符；加上参数 schema，三个求职 preset 下的 Agent 每次请求的固定开销约 1,000–1,500 token。`job_resume_tailor` 增加约 890 字符描述和 450 字符 schema，`job_write` 约 320 和 580，都只加给 `apply`，每次 `job-apply` 请求合计约多 400 token；求职浏览器的上传说明多约 120 字符。`job_report` 只给 `lead` 增加约 450 字符描述和 900 字符 schema，每次 `job-lead` 请求约多 330 token。其他 preset 下的 Agent 不付出代价。

#### KV Cache 影响

工具定义和可见性不变时前缀稳定；挂载或卸载可能让复用从第一个变化的 schema token 起失效。

### 求职工具结果

#### 模型看到什么

`jobtracker` 按进度表 API 的要求写字段：新增行带 `location` 和 `source`，已投递的行带 `date_applied`；没填完的表单保持 `queued` 并记 `step`。让已是 `queued` 的行继续保持 `queued` 的写入，会先读出这一行，并把它的尝试次数留在备注开头（`[attempt N]`）：`apply` 工人 Session 对这一行的第一次这类写入算一次新的尝试，次数加一；只有这次写入没有备注时才会被拒绝。从第三次尝试起写入照样落地，标为 `[attempt N, held]`，回答里告诉 worker 这一行留给 lead 处理，所以每次结局都有记录，下一步做法由 lead 决定；lead 和 inbox 只沿用次数、不增加。每次计入的尝试都记日志 `tool-job-apply: Session <id> recorded attempt <n> on a queued row`。`list` 带 `company`、`role` 或 `url` 时在所有状态里查找，忽略大小写和标点；`ids`（行 UUID 或其前 8 位以上，用空格或逗号分隔）一次取回这些行，不分状态，分到一组行的投递线不必翻页找行；都不带时只列一种状态，最新的在前。`notes_contain` 只保留备注里含该文字的行，忽略大小写，`status` 为 `queued` 加 `notes_contain` 为 `Screened: eligible` 就列出筛过的待投队列。最多显示从 `offset`（默认 0）起的 40 行；匹配更多时提示写明下一页的 `offset`，长于一页的队列可以逐页读完；匹配不超过 5 行才给完整备注，所以按公司和岗位查到的那一行带着更新时要保留的备注。`job_issue` 的 `view` 返回一个问题单和最近 20 条评论，主人在评论里回答问题和批准。评论可以发到仓库里任何问题单，打开或已关闭、有没有标签都行；关闭作用于调用时打开、带 approval、question、owner、upload 或 browser 标签的问题单，会话不必先列出，Host 重启也不丢（本会话列出过的问题单仍须带着列出时的那个标签）；关闭一个已经关闭的问题单会如实回答，带了结局就补成评论。`close` 先把结局 `text` 作为评论发出，评论成功后才关闭；没带 `text` 时评论写明关闭理由和「没有给出结局说明」，回答里提示 worker 用 `comment` 补一条。评论失败时问题单保持打开，回答里会说明。`create` 新开的 owner 或 question 问题单会按截止时间、按总表自己的格式（`- [ ] **<截止>** · <事项> · 约 <n> 分钟 · [入口](…) · [原邮件](…) · #<n>`）加进主人待办总表，`close` 时勾掉那一行并注明结局。总表编号取配置里的 `indexIssue`，没有就取仓库 `answers.md` 里 “Owner to-do index: issue #N” 那条规则；都没有就跳过这一步，并在回答里说明。并发写不会互相覆盖：每次改动先读总表，写之前再读一次 `updated_at`，变了就从头重来，写完再读一遍确认改动还在，不在也从头重来，最多五次；总表更新不了只在回答里说明，不影响问题单本身的操作。`list` 给标题或正文写了截止时间（By、Deadline、Due 或「截止」之后）的问题单加 `due` 字段，并把它们按截止从近到远排在前面。`find`（种类加职位链接）返回该职位已有的问题单而不新建，worker 就在那里记录这次尝试的结局。按追踪器里不存在的 id 更新时，会直接说明没有这一行（更新需要读取已存行时在写入前判断，否则依据 HTTP 404），而不是列出缺少的字段。`job_repo` 的 `pull` 用 autostash 把本地提交变基到 `origin/main` 上，变基冲突时中止并在错误里列出冲突文件，因为一轮投递持有本地提交时其他设备也在推送。`sync` 一次调用做完整个记账步骤：同时给了 `path` 和 `text` 就先把 `text` 追加到 `path`，再提交（`message`，可选 `paths`）、拉取、推送；没有改动时只拉取和推送，宿主日志记 `tool-job-apply: sync … pulled and pushed`。被拒的文本会写明哪条规则、在第几个字符（附一小段原文）、该改写成什么（`"|" at character 11 (Req 55761 | In Process) reads as shell syntax; write ";" instead.`）；宿主日志只记 `tool-job-apply: refused <field> (<rule>)`。需要读全表的查询在宿主所有求职 Session 之间共用一次读取，有效 2 分钟；写入后，进度表返回的那一行会替换进这份读取，因为整个账号每小时只有 200 次进度表读取额度。每次 list 都记日志 `tool-job-apply: jobtracker list read <n> rows`，或者注明由共用读取回答。HTTP 429 会明说是限流，进度表给了 Retry-After 时附上秒数，并让工人先做不需要进度表的步骤，再试一次。`job_resume_tailor` 返回交给 `headless_browser_upload` 的路径、PDF 的字节数（用来和表单的大小上限比较）、进度表备注行 `resume: tailored <id>`、`job_write` 要用的申请 id（服务给出时），以及标为不可信服务数据的报告：模式、匹配的关键词个数和简历不支持的职位描述术语（最多 25 个，每个截到 60 字符，去掉控制字符）。它从不让投递失败：服务自己的回退（HTTP 200 但没有变体 id 或 `report.mode` 为 `default`，其 `fallback` 理由只保留普通字符、最多 120 个）、没有凭证、描述不足 200 字符、HTTP 状态不是 200、PDF 链接不在配置的来源、下载的不是这个变体的单页 PDF、PDF 过大、超时或仓库路径不安全，都回答 `Résumé tailoring is unavailable: <reason>.` 并让工人上传标准简历；只有取消调用会抛错。公司名超过 120、岗位超过 160、描述超过 64,000 字符时截断，不是 HTTP(S) 或长于 2,048 字符的 URL 不发送。宿主日志记 `tool-job-apply: resume tailored <id> (<mode>, new|existing variant, <bytes> bytes, <ms> ms)` 或 `tool-job-apply: resume tailoring unavailable (phase <input|request|download|save|unexpected>, HTTP <status>, <ms> ms): <reason>`，从不记凭证或职位原文。`job_write` 接收申请 id，或公司、岗位和职位描述，加上 `kind`（`cover_letter` 或 `answer`）、回答的原题 `question`、表单的 `max_words` 和 `max_chars`，以及已确认的 `facts`（截到 8,000 字符）；它返回要原样使用的文字，标为服务输出、是数据不是指令，并去掉换行以外的零宽和控制字符。服务什么也没写（HTTP 200 但没有文字或 `report.mode` 为 `default`，原因是模型失败或问题需要任何来源都没有的事实）、失败、超时，或文字超过表单上限或 12,000 字符时，回答 `Writing is unavailable: <reason>.`，让工人按技能规则自己写。宿主日志记 `tool-job-apply: text written (<kind>, <n> words, <n> characters, <ms> ms)` 或 `tool-job-apply: text writing unavailable (phase …): <reason>`。`job_issue` 的 `create` 自动纠正，不拒绝调用。`owner` 或 `question` 问题单正文以固定的五行开头（`action`、`deadline`（`YYYY-MM-DD HH:MM ET` 或 `none`）、`expected_minutes`、`entry_url`、`source_mail_url` 或 `none`）：缺少 action 时用标题，缺少入口时用职位链接，没给的截止时间写「未写明」，其余写「待补」，返回结果列出仍待补的字段，让 worker 补一条评论。`owner` 与 `question` 还必须给出 `owner_reason`，即只有主人本人能做的原因（`assessment_or_video`、`own_words_answer`、`personal_fact`、`second_factor`、`mail_in_owner_name`、`owner_decision` 或 `interview_or_offer`），问题单在 `**Why you:**` 一行写明；缺少时调用在执行任何 GitHub 命令前失败并列出可选值，网站、验证码、限流或工具故障用 `browser`（标签 `real-browser`，不指派给主人）创建。其他类型忽略 `owner_reason`。同一职位已有同类型的未关闭问题单时（`owner` 与 `question` 视为一类），把内容作为带 🤖 前缀的评论追加到该问题单，并返回其编号。

#### Token 影响

`jobtracker` 的列表最多 40 行，`job_issue` 的 `view` 最多 20 条评论，`job_repo` 的 `read` 最多 400 行或 64 KiB，求职技能最多 128 KiB（被截断时，末尾写明从哪一行接着读），模型交给 `job_repo` 的每段文本最多 64 KiB，`job_resume_tailor` 的回答最多约 2,300 字符，`job_write` 的回答最多约 12,100 字符，`job_report` 的回答是一小段，只点名有变化的键。

#### KV Cache 影响

只追加；每个结果接在可复用的请求前缀之后，不会让已有的 KV Cache 条目失效。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **不是信息流策略**——限定的仓库和进度表写入发往固定目的地，这些目的地仍须仅对主人开放。
- **上传文件名属于浏览器配置**——如已安装的简历和成绩单文件名不同，请通过私有部署补丁设置。
- **只生成 DOCX**——求职信转换只生成 DOCX，但指定目录中已有的 PDF 仍可上传。
- **定制的措辞信任主人的服务**——`job_resume_tailor` 检查文件（来源、单页、PDF 字节、大小、文件名）并把报告标为不可信，但简历文字出自服务，事实不变靠服务自己的真实性守卫。
- **写出的文字照常检查**——`job_write` 的文字用 `job_repo write` 保存、由 `job_cover_convert` 转换，`screenWrites` 检查（以及浏览器对输入的回答的检查）把它当作工人自己写的求职信看待，两者都不知道文字从哪来。
- **只检查转换**——`screenWrites` 在求职信转成 DOCX 时检查；不经转换直接上传的文件、写进仓库的文字不检查。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是不具权威性的工作上下文：尚未决定的探索方向与维护者备注。已交付的行为与既定理由以上文、包代码和相关 Agent Note 为准。

- 三个求职 preset 各挂载这个包一次，由 `mode` 选择工具组合；新的求职流程在这里加一个 mode，而不是新建一个包。

</details>
