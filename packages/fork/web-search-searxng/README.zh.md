---
description: "ctx.web 的自建 SearXNG 搜索后端：部署如何让 web_search 指向自己的元搜索实例，免费、无需账号、不限搜索次数。"
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-searxng

[English](README.md) | 中文

## 概述

用 `dsh-web-search-searxng`，模型的 `web_search` 会查询你自建的 SearXNG 实例：一次搜索不花模型请求，不需要 API Key，也不限制搜索次数。该提供者在 web 服务（`ctx.web`）中注册为 `searxng`，每个查询发一次 `GET /search?format=json`，把实例的结果作为可引用来源返回。所有引擎都失败的搜索会报告为失败并列出引擎和原因，不会当作空结果。

## 目录

- [使用这个包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用这个包

运行一个启用了 `json` 格式的 SearXNG 实例（其 `settings.yml` 中 `search.formats: [html, json]`），在加载了 web 服务的组合里挂载本提供者，并用 `searchProvider: searxng` 选中它。fork 的 event profile 在 `fork/bundles/event/cordis.patch.yml` 中把它挂到 AMS 在 Mac mini 上运行的实例。

```yaml
- id: web
  config:
    searchProvider: searxng
- id: web-search-searxng
  name: '@deepseek-ai/dsh-web-search-searxng'
  config:
    baseURL: http://127.0.0.1:8888
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `baseURL` | `http://127.0.0.1:8888` | 实例基础 URL，可带路径前缀；会在后面追加 `/search` |
| `count` | `10` | 每次搜索保留的结果数（1–50）；请求的 `maxResults` 更小时以它为准 |
| `categories` | `general` | SearXNG 分类，逗号分隔 |
| `language` | `auto` | 结果语言 |
| `safesearch` | `0` | `0` 关闭，`1` 中等，`2` 严格 |
| `engines` | 实例默认 | 要查询的引擎，逗号分隔 |
| `timeoutMs` | `15000` | 单次搜索的期限 |

一次请求是 `GET {baseURL}/search?q=…&format=json&categories=…&language=…&safesearch=…&pageno=1`，设置了 `engines` 时再加 `engines=…`。重定向视为错误，不会跟随。`baseURL` 是 http(s) URL 时提供者可用；判断可用不发任何请求。提供者不设速率限制，除 `count` 和请求的 `maxResults` 外也不设结果上限。

结果映射为来源 `{ url, title, snippet, publishedAt }`；没有 http(s) URL 的条目被丢弃，重复 URL 保留第一条。实例的即时答案 `answers` 放进结果的 `content`。

失败时抛出 `WebError`：`WEB_PROVIDER_ERROR`（HTTP 状态、不是 SearXNG JSON 的响应体、重定向、连接被拒、超时）或 `WEB_ABORTED`（调用方取消）。每次搜索在 `web-search-searxng` 下记一行 debug 日志：查询长度、结果数、未响应的引擎和延迟；查询原文从不写入日志。

<a id="model-experience"></a>
## 模型体验

### 搜索结果

#### 模型看到什么

模型通过 `dsh-tool-web` 读到结果，它渲染每个来源的标题、URL 和摘要（实例有即时答案时也包括答案）。实例因引擎没有响应而没有返回结果时，模型读到一条列出这些引擎的错误（`google: CAPTCHA; brave: HTTP error`），并被告知这是搜索失败，不是没有相关内容的证据。所有引擎都响应、只是没有匹配时，则是普通的空结果。

#### Token 影响

每次搜索最多 `count` 个来源，再受工具的 `searchMaxResults` 限制；除失败信息外，提供者不额外加文字。

#### KV Cache 影响

仅追加；每个结果跟在可复用的请求前缀之后，不会使已有的 KV Cache 条目失效。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **只读第一页** — 一次搜索只读实例结果的第 1 页。
- **搜索质量取决于实例** — 被引擎拦截（CAPTCHA、限流）会减少结果数；从这些引擎一无所获的搜索会带着引擎名失败。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

本开发备注是非权威的工作背景：未决的方向和给维护者的备注。已发布的行为和已接受的理由见上面各节、包代码和所链接的 Agent Notes。

- 实例本身是 mini 上的 AMS 服务，不是 DSH 进程；本包只通过回环 HTTP 与它通信。

</details>
