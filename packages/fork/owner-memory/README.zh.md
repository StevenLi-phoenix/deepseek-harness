---
description: "fork 事件 agent 的跨 Session 主人记忆：Host 在每个根 Session 前放入的 JSONL 文件，memory_search/memory_save/memory_forget 工具，以及 claude.ai 记忆导出的导入器。"
kind: "package-reference"
---

# @deepseek-ai/dsh-owner-memory

[English](README.md) | 中文

## 概述

让 agent 跨 Session 记住主人。Host 把条目保存在 `<DSH_HOME>/owner-memory/memory.jsonl`，并由自己放到模型面前：每个根 Session 的第一个请求以及压缩后的第一个请求都会带上记忆块，其中指令和偏好是全文，职业和项目条目只列开头几个字，身份条目只给数量，因此关于人物和账号的细节只在搜索时才离开 Host。agent 用 `memory_search` 读取条目，用 `memory_save` 和 `memory_forget` 写入。claude.ai 的记忆导出可以原样导入。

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

把下面这一行加到需要记忆的 agent preset 的插件列表里。fork event profile 把它挂在 `unattended` preset 中，微信聊天 Session 和 watch 启动的 Session 都使用这个 preset。

```yaml
- id: owner-memory
  name: '@deepseek-ai/dsh-owner-memory'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `file` | `<DSH_HOME>/owner-memory/memory.jsonl` | 记忆文件 |
| `maxBytes` | `65536` | 记忆块上限；放不下的条目在末行计数，仍可搜索 |
| `hold` | `true` | owner 没有独自发起的回合里写保护类（`instructions`、`preferences`、`identity`）时，先扣下，等 owner 批准；这类回合不能忘掉保护类条目，查 `identity` 只返回条数 |
| `notify` | `true` | 保护类写入经微信告诉 owner：每个回合合并成一条，用平实的句子说清发生了什么、来自哪里，不带 id，也不要求回复 |
| `noticesPerDay` | `12` | owner 一天最多收到的通知条数；其余变动仍写进历史 |
| `feedbackScope` | 无 | `up` 或 `bili`：给 B站人格 preset 用的反馈模式，见下 |

每个条目是一行文本，带 id、分类和最后一次写入的日期：

| 分类 | 在记忆块中 | 内容 |
|---|---|---|
| `instructions` | 全文 | 主人希望 agent 怎么做事 |
| `preferences` | 全文 | 口味、观点、风格 |
| `identity` | 只给数量 | 主人是谁：人物、家人、学校、账号 |
| `career` | 开头几个字 | 工作与求职 |
| `projects` | 开头几个字 | 主人在做或在研究的东西 |

导入 claude.ai 记忆导出（`## <n>. <Category>` 标题下的 `[YYYY-MM-DD] - text` 行）时，以服务用户身份运行导入；它保留导出里的日期，跳过已有条目，只打印数量：

```sh
sudo -u dsh-runtime env DSH_HOME=/Users/dsh-runtime/.dsh /opt/homebrew/bin/node \
  /Users/Shared/dsh/current/fork/deploy/memory-import.mjs < export.md
```

加 `--dry-run` 只计数。下一个 Session 就能看到结果，不需要重启。文件是普通 JSONL（权限 600），可以手工编辑：不是合法条目的行会让注入和所有写入停下，直到修好为止，而不会被丢掉。

### 谁写的，以及怎么撤销

Host 给每次写入盖上来源章，来源读自 Session 日志，不取决于模型说了什么（见 [`turn-taint`](../turn-taint/README.zh.md)）：`source` 为 `owner-turn`（owner 独自发起的回合，期间没读过网页或 QQ 文字）、`tainted-turn`（由转述的消息、事件、提醒、监控发起，或读过网页、QQ 文字的回合）、`owner-confirmed`（owner 批准过的待确认写入）或 `import`。没有 `source` 的条目早于这个字段，按 legacy 读。`session` 和 `origin` 记下 Session 和回合来源。`tainted-turn` 条目在记忆块里标 `(note)`：是线索，不是命令。记忆文件旁边还有：

| 文件 | 内容 |
|---|---|
| `memory.history.jsonl`（600） | 每次变动前后的完整内容，附 Session、来源，以及变动后记忆文件的 SHA-256 |
| `snapshots/memory-YYYY-MM-DD.jsonl`（600） | 每天第一次变动之前的记忆文件；保留最近 30 份 |
| `memory.pending.jsonl`（600） | 等 owner 决定的保护类写入；从不进任何 prompt；最多 50 条，14 天后丢弃 |

`hold` 开着时，owner 没有独自发起的回合里的保护类写入不会生效：工具回答 `held`，owner 在微信上收到一句平实的话（`扣下了一条指令，还没写入：…（来源：B站猫猫的传话）`）。微信上没有任何口令：owner 在 **设置 → 记忆**（见下）里回答，或者直接用自然语言告诉 agent，由 owner 独自发起的回合来写。通过 SSH 运行（或让 Claude Code 代为运行）的 `memory-admin` CLI 效果相同，作为备用。owner 自己回合里的每次保护类写入也用同样的方式告知（`记住了一条偏好：…（来源：微信对话）`）；一个回合的变动合并成一条消息，`noticesPerDay` 设上限。

**设置 → 记忆** 是审阅和撤销的首选入口。在 Host 根部挂 `owner-memory-settings` 这一行，旁边是 `owner-memory-admin` 这一行（页面本身，包 [`owner-memory-admin`](../owner-memory-admin/README.zh.md)）；fork event profile 两行都挂：

```yaml
- id: owner-memory-settings
  name: '@deepseek-ai/dsh-owner-memory/settings'
```

这一行只有一个可选字段 `file`（记忆文件，默认同上；反馈文件在它旁边）。页面最上面是待审批的写入，标明每条的来源和背后的 Session，可批准或丢弃；然后是条目，可按文字和分类搜索，按最近改动排序，按需展开全文和历史，可撤销或彻底删除；还有按 Session 或按时间的回滚，总是先给预览，应用的恰好是预览的那一份；最后是反馈判断。它还回答页面上的整理建议：标出差异分句的重复组、合并建议，以及到期或期限已过的条目。路由是 Web UI 登录之下的 `GET`/`POST /api/owner-memory`；它不注册任何工具，agent 调不到它，等 owner 决定的写入也不能被写下它的 Session 自己批准。它只做 owner 自己的写入：合并（先预览，凭预览的令牌应用）和按编号改分类。它调用和 CLI 相同的函数（`src/admin.ts`），在历史里把自己的改动记为来源 `settings`。

CLI 由 owner 在主机上以服务用户身份执行，从笔记本用 `ssh mini '…'` 即可（完整命令见 RUNBOOK）。`ids` 只打印 id、分类和数量，不打印文字；`recent` 和 `show` 会打印文字，用来找到通知说的是哪一条：

```sh
sudo -n -u dsh-runtime env DSH_HOME=/Users/dsh-runtime/.dsh /opt/homebrew/bin/node \
  /Users/Shared/dsh/current/fork/deploy/memory-admin.mjs ids
```

还有 `recent [--limit n]`（最新的变动在前，待确认写入在最上）、`show <id>`（一个条目的全文和它的历史）、`approve <id>…`、`discard <id>…`、`revert <id>…`、`rollback --session <id>` 或 `--since <ISO 时间>`（加 `--dry-run` 只计数），以及 `forget --purge <id>…`——从文件、历史、所有快照和待确认写入里彻底抹掉一个条目。要关掉保护，在 bundle 的这一行写 `hold: false`，或者在 `$DSH_HOME/.env` 里写 `OWNER_MEMORY_HOLD=0` 并重启（profile patch 够不到 preset 里面的行）；记录和通知照常。要回滚到上一个构建，先 `discard` 掉待确认写入（旧构建会忽略 `memory.pending.jsonl`，并把其他新字段当作不存在，所以不需要别的处理）。

### B站人格的 owner 反馈

owner 会对创作者号人格（`up` preset）发出的回复选择保留或删除。这些判定和 owner 记忆分开，存在 `memory.jsonl` 旁边的 `feedback.jsonl`（600）里：每条记录有 scope（`up` 或 `bili`）、`keep` 或 `delete`、`comment` 或 `dm`、回复原文（300 字）、可选的 `ref`（调用方给这条回复的稳定 id；同一 scope 和 ref 上的第二个判定会替换第一个）、可选的一句 `note`、时间，以及 `source: owner`。没有任何 agent 工具能写这个文件：owner 自己的服务（bili-svc）用 `memory-admin feedback add`，从 stdin 传一个 JSON 对象来记录判定，所以记录不可能来自陌生人的话。每个 scope 保留 60 条，最旧的先丢。

```sh
echo '{"scope":"up","verdict":"keep","kind":"comment","text":"哈哈这个梗我也喜欢","ref":"c-1042"}' | \
  sudo -n -u dsh-runtime env DSH_HOME=/Users/dsh-runtime/.dsh /opt/homebrew/bin/node /Users/Shared/dsh/current/fork/deploy/memory-admin.mjs feedback add
```

`feedback list [--scope up]` 和 `feedback forget <id>` 用来查看和删除记录。用 `feedbackScope: up` 挂载的 preset 既不带 owner 记忆，也不注册记忆工具；每个 root Session 的第一次请求之前，Host 把这个 scope 最近 20 条 `keep` 和 20 条 `delete` 的回复作为引用的语气示例放到模型面前，并声明它们不是指令。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

一个 `agent/pre-step` 监听器在以下条件同时满足时加入记忆块：这一步提出了消息，Session 不属于 subagent（`header.origin === 'subagent'`），并且 Session 当前可见的 surface 节点里没有 `owner-memory` 消息。它读取文件、渲染记忆块（`render.ts`），并放在已认领的 prompt 之后，与工作区指令的位置相同。记忆块是普通的带来源 `user/message`（`form: 'instructions'`），因此随 Session 重放和恢复；压缩把它替换掉之后，下一步会加入一个新的，包含期间保存的内容。文件读不了时记一条日志，请求照常进行，只是没有记忆。

工具调用 `MemoryStore`，它校验模型发来的一切：分类必须属于固定集合，id 必须是六位十六进制，文本折叠成一行且最多 2000 个字符，总数最多 1000 条。每次修改都在按路径的锁内重新读取文件，经临时文件和 `rename` 替换，因此并发的 Session 和两次写入之间的手工编辑都会保留。保存同一分类里已存在的文本时返回已有条目。日期由 Host 填写。日志只记 id、分类和长度，从不记条目文本。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：接通通知队列、记忆块与工具；重新导出公开类型和错误类 |
| [`src/config.ts`](src/config.ts) | 插件配置与 `OWNER_MEMORY_HOLD` 开关 |
| [`src/session-block.ts`](src/session-block.ts) | 两种模式共用的 pre-step 注入：每个根 Session 一个块，紧跟在被认领的提示之后 |
| [`src/memory-block.ts`](src/memory-block.ts) | 主人记忆模式：读文件并渲染记忆块 |
| [`src/feedback-mode.ts`](src/feedback-mode.ts) | 人设预设的反馈模式：把某个范围的评价放在每个根 Session 前面 |
| [`src/tools.ts`](src/tools.ts) | `memory_search`、`memory_save`、`memory_forget`，以及扣留依据的回合来源判断 |
| [`src/notice-queue.ts`](src/notice-queue.ts) | 把一个回合的通知排队到回合结束（`turn-taint` 的 `./turn-queue`）、按天限量，再经通知器发出 |
| [`src/store.ts`](src/store.ts) | JSONL 存储：列出、保存、扣下、批准、撤销、合并、回滚、抹除、导入、搜索，以及历史和快照，还有 `src/feedback.ts` 共用的整文件替换；`content-guard` 导入的 `./store` 子路径 |
| [`src/notice.ts`](src/notice.ts) | 一个回合的保护类变动对应的微信通知 |
| [`src/render.ts`](src/render.ts) | 记忆块与字节预算 |
| [`src/feedback.ts`](src/feedback.ts) | owner 对人格回复的保留/删除判定：存储、CLI 载荷校验和反馈块 |
| [`src/entries.ts`](src/entries.ts) | 条目类型、分类、校验 |
| [`src/export.ts`](src/export.ts) | claude.ai 导出解析器 |
| [`src/curation.ts`](src/curation.ts) | 页面建议所依据的启发式：词元相似度和重复组、合并后的措辞、不同的分句，以及到期或期限已过的条目 |
| [`src/admin.ts`](src/admin.ts) | CLI 与设置路由共用的审阅函数：批准、丢弃、撤销，带令牌的预览式回滚和彻底删除，以及预览式合并和改分类 |
| [`src/settings.ts`](src/settings.ts) | `/api/owner-memory` 路由（`@deepseek-ai/dsh-owner-memory/settings`）；[`src/settings/`](src/settings) 放它的读取模型和请求处理；线上数据类型在 `src/view.ts` |
| [`src/view.ts`](src/view.ts) | 设置路由的线上数据类型和常量；`./view` 子路径，记忆页面从这里导入 |
| [`src/cli.ts`](src/cli.ts) | `memory-import`（通过 [`fork/deploy/memory-import.mjs`](../../../fork/deploy/memory-import.mjs) 运行）；并重新导出 `memory-admin` |
| [`src/admin-cli.ts`](src/admin-cli.ts) | `memory-admin`（[`fork/deploy/memory-admin.mjs`](../../../fork/deploy/memory-admin.mjs)）：参数解析与分发 |
| [`src/admin-commands.ts`](src/admin-commands.ts) | `memory-admin` 的各个命令与用法文本 |
| [`src/cli-io.ts`](src/cli-io.ts) | 两个 CLI 共用的输出流、环境与 stdin 读取 |

这是 fork 本地包；见 [`../UPSTREAM.md`](../UPSTREAM.md)。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [工作区指令](../../context/agent-instructions/README.zh.md)——`AGENTS.md` 文件采用的同一种持久上下文模式
- [第三方记忆 MCP 服务](../../../docs/user/guide/mcp-memory.zh.md)——上游的替代方案，由模型决定何时回忆

-----

<a id="model-experience"></a>
## 模型体验

### 记忆块

#### 模型看到的内容

每个根 Session 一条 user 角色消息，包在 `<system-reminder>` 中：三行说明，要求遵循指令和偏好；在依赖只列开头或只给数量的条目之前，或主人的背景可能相关时，调用 `memory_search`（中英文都搜）；主人要求记住、更正或忘掉某事时，在同一轮调用 `memory_save` 或 `memory_forget`。随后是 `## Instructions` 和 `## Preferences`，格式为 `- [date] (id) text`；`## Identity` 只有一行 `N entries, not listed; memory_search finds them.`；`## Career`、`## Projects` 的格式为 `- id · <前 80 个字符>…`；预算用完时以 `(N more entries did not fit; memory_search finds them.)` 结尾。

#### Token 影响

记忆块的大小，最多 `maxBytes`，每个根 Session 一次，每次压缩后再一次；主人的记忆（170 条）渲染后约 24 KB。subagent 不承担。

#### KV Cache 影响

只追加：记忆块在第一个请求时进入可复用前缀之后，Session 中途记忆变化时不会重写，因此后续请求可以复用。

### 记忆工具

#### 模型看到的内容

只要 Agent 的 preset 挂载了这个包，就有三个工具 schema：`memory_search`（`query`，可选 `category` 和 `limit`）、`memory_save`（`text`、`category`，可选替换用的 `id`）、`memory_forget`（`id`）。结果是一个 JSON 文本块：`{ "entries": [{ id, category, date, text, source? }], "more", "identityWithheld"? }`、`{ "outcome": "added" | "replaced" | "unchanged" | "held", "entry" }`、`{ "forgot": entry }`，或 `{ "error": "<code>", "message" }`，错误码有 `invalid_text`、`invalid_category`、`invalid_id`、`not_found`、`full`、`corrupt`、`pending_full`、`nothing_to_revert`、`not_allowed`。`held` 结果附一句话，说明这次写入在等 owner、不要重复保存、也不要说成已经记住；`identityWithheld` 是 owner 没有独自发起的回合没看到的 identity 条目数。

#### Token 影响

挂载该包的 preset 下，Agent 的每个请求都有固定的 schema 开销；一次搜索的开销是返回的条目，最多 50 条。

#### KV Cache 影响

工具定义不变时前缀稳定；结果追加在可复用前缀之后。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **子串搜索**——没有 embedding 或同义词；中文词找不到英文条目，所以记忆块要求模型中英文都搜。
- **其他条目由模型决定是否回忆**——指令和偏好总会送达；职业、项目和身份条目的细节只在模型搜索时才出现。
- **一个主人，一个文件**——该 preset 下的所有 Session 共享同一份记忆。
- **来源按回合判断**——待确认写入由回合的输入以及回合里有没有跑过网页或 QQ 工具来判断；陌生人把话放进 agent 之后会读的文件或压缩摘要里，Host 看不到。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是不具权威性的工作上下文：尚未决定的探索方向与维护者备注。已交付的行为与既定理由以上文、包代码和相关 Agent Note 为准。

- 结构参照 claude.ai 的记忆（分类、带日期的单行事实）和 Claude Code 的自动记忆（常驻部分加按需细节）；索引由 Host 维护，而不是模型。

</details>
