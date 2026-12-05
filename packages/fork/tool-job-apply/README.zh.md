---
description: "求职预设的受限仓库、进度表、问题单和求职信工具。"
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

将此包挂载在预设内，而不是宿主根作用域。将 `root` 设为部署维护的正规求职仓库路径；`lead` 还接受一个已存在的可信 `job-apply-batch.md` 路径 `batchRunbook`。固定的进度表客户端从宿主读取 `JOBTRACKER_PAT`，Git 和 GitHub 沿用宿主凭证；不要把凭证放进仓库。`git` 和 `gh` 只在 `commandPath` 里查找（冒号分隔的绝对目录；默认 `/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin`，在装了 Homebrew 的 macOS 和 Debian 上都能找到两者），它也是两者运行时唯一的 `PATH`；含相对路径或空项时挂载失败。设 `screenWrites: true` 时，`job_cover_convert` 在写任何东西之前先把求职信的 Markdown 交给 `ctx.contentGuard.checkWrite`（[content-guard](../content-guard/README.zh.md)）检查，照做了筛查删掉的句子的求职信不会被转换；工具报错就是守卫给的理由，只引用求职信自己的词。守卫不存在时拒绝转换。

<a id="model-experience"></a>
## 模型体验

### 求职工具

#### 模型看到什么

模型使用 `job_repo` 读写限定文件并执行固定的 Git 操作，`job_log` 追加单行日志，`jobtracker` 操作限定的行，`job_issue` 管理工作流问题单，`skill` 读取该预设唯一的流程参考：`apply` 是整份求职技能，`inbox` 是分拣任务加技能里的 `## Inbox` 一节，`lead` 是指向批处理手册的说明。`apply` 增加 `job_cover_convert`（Markdown 转 DOCX）；只有 `lead` 可以读写配置中的批处理手册。仓库、外部服务或问题单的内容都是数据，无权改变权限。工具定义只加载到这三个预设，不影响其他请求。 `job_repo` 的 `search` 只返回文件中包含 `query` 的行（不分大小写，最多 40 行，每行截到 400 字符）及行号，查 `answers.md` 或技能里的一条时不必读整个文件；再用 `read` 加 `start` 和 `limit` 打开命中处前后的行。宿主日志记 `tool-job-apply: search <path> returned <n> line(s)`。用 `job_repo` 的 `append` 在文件末尾追加完整行，或用 `replace` 替换唯一的原文匹配，不必把整份文件传回工具。原文不存在或出现多次时，`replace` 不改动文件。每段输入最多 64 KiB，局部编辑支持最多 1 MiB 的文件。简历文本只读。文本字段（进度表 `note`、问题单的 `title` 和 `text`、日志行、提交说明）都是一行纯文本：换行合并成 `; `（句末标点后合并成空格）；`note` 和问题单 `text` 的参数说明写明会被拒的内容：`|`、`>`、反引号这类 shell 语法，不带域名的 `/路径`，以及以命令名开头的分句。

#### Token 影响

六个工具的描述约 2,900 字符；加上参数 schema，三个求职 preset 下的 Agent 每次请求的固定开销约 1,000–1,500 token。其他 preset 下的 Agent 不付出代价。

#### KV Cache 影响

工具定义和可见性不变时前缀稳定；挂载或卸载可能让复用从第一个变化的 schema token 起失效。

### 求职工具结果

#### 模型看到什么

`jobtracker` 按进度表 API 的要求写字段：新增行带 `location` 和 `source`，已投递的行带 `date_applied`；没填完的表单保持 `queued` 并记 `step`。让已是 `queued` 的行继续保持 `queued` 的写入，会先读出这一行，并把它的尝试次数留在备注开头（`[attempt N]`）：`apply` 工人 Session 对这一行的第一次这类写入算一次新的尝试，次数加一；这次写入没有备注、备注与已存的备注相同（忽略大小写、空白和标记），或者这一行已经失败过两次时，都会被拒绝，所以一份职位不会原样回到队列，也不会悄无声息地第三次回去；lead 和 inbox 只沿用次数、不增加，只有重复的备注会被拒。每次计入的尝试都记日志 `tool-job-apply: Session <id> recorded attempt <n> on a queued row`。`list` 带 `company`、`role` 或 `url` 时在所有状态里查找，忽略大小写和标点；`ids`（行 UUID 或其前 8 位以上，用空格或逗号分隔）一次取回这些行，不分状态，分到一组行的投递线不必翻页找行；都不带时只列一种状态，最新的在前。`notes_contain` 只保留备注里含该文字的行，忽略大小写，`status` 为 `queued` 加 `notes_contain` 为 `Screened: eligible` 就列出筛过的待投队列。最多显示从 `offset`（默认 0）起的 40 行；匹配更多时提示写明下一页的 `offset`，长于一页的队列可以逐页读完；匹配不超过 5 行才给完整备注，所以按公司和岗位查到的那一行带着更新时要保留的备注。`job_issue` 的 `view` 返回一个问题单和最近 20 条评论，主人在评论里回答问题和批准。`job_repo` 的 `pull` 用 autostash 把本地提交变基到 `origin/main` 上，变基冲突时中止并在错误里列出冲突文件，因为一轮投递持有本地提交时其他设备也在推送。`sync` 一次调用做完整个记账步骤：同时给了 `path` 和 `text` 就先把 `text` 追加到 `path`，再提交（`message`，可选 `paths`）、拉取、推送；没有改动时只拉取和推送，宿主日志记 `tool-job-apply: sync … pulled and pushed`。被拒的文本会写明哪条规则、在第几个字符（附一小段原文）、该改写成什么（`"|" at character 11 (Req 55761 | In Process) reads as shell syntax; write ";" instead.`）；宿主日志只记 `tool-job-apply: refused <field> (<rule>)`。需要读全表的查询在宿主所有求职 Session 之间共用一次读取，有效 2 分钟；写入后，进度表返回的那一行会替换进这份读取，因为整个账号每小时只有 200 次进度表读取额度。每次 list 都记日志 `tool-job-apply: jobtracker list read <n> rows`，或者注明由共用读取回答。HTTP 429 会明说是限流，进度表给了 Retry-After 时附上秒数，并让工人先做不需要进度表的步骤，再试一次。

#### Token 影响

`jobtracker` 的列表最多 40 行，`job_issue` 的 `view` 最多 20 条评论，模型交给 `job_repo` 的每段文本最多 64 KiB。

#### KV Cache 影响

只追加；每个结果接在可复用的请求前缀之后，不会让已有的 KV Cache 条目失效。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **不是信息流策略**——限定的仓库和进度表写入发往固定目的地，这些目的地仍须仅对主人开放。
- **上传文件名属于浏览器配置**——如已安装的简历和成绩单文件名不同，请通过私有部署补丁设置。
- **只生成 DOCX**——求职信转换只生成 DOCX，但指定目录中已有的 PDF 仍可上传。
- **只检查转换**——`screenWrites` 在求职信转成 DOCX 时检查；不经转换直接上传的文件、写进仓库的文字不检查。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是不具权威性的工作上下文：尚未决定的探索方向与维护者备注。已交付的行为与既定理由以上文、包代码和相关 Agent Note 为准。

- 三个求职 preset 各挂载这个包一次，由 `mode` 选择工具组合；新的求职流程在这里加一个 mode，而不是新建一个包。

</details>
