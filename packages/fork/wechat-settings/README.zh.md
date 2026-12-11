---
description: "设置 → 微信（扫码绑定主人的 bot、通道健康、回复窗口、解绑）、设置 → 勿扰（睡眠专注信号、每日时段、按钮）和设置 → 家人微信（绑定家人的 bot）的浏览器端；Host 路由由 wechat、presence 和 wechat-guest 提供。"
kind: "package-reference"
---

# @deepseek-ai/dsh-wechat-settings

[English](README.md) | 中文

## 概述

在任何浏览器里管理主人的微信通道、勿扰时段和家人微信通道。**设置 → 微信**扫码绑定 bot，显示绑定、长连接健康、回复窗口和发件箱，点两次解绑。**设置 → 勿扰**显示你是否被视为在睡觉及原因，把不紧急的消息留到你醒来，并显示 `focus-watch` 发来的最近一次睡眠专注信号。**设置 → 家人微信**是给家人 bot 用的同一个页面，家人用自己的微信扫它的二维码完成绑定。页面打开时每隔几秒轮询。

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

把下面这一行挂在 Web bundles 旁边；fork event bundle 已经挂载了它。它需要设置外壳（`@deepseek-ai/dsh-client-ui-settings-general`，声明了 `settings.section` 列表）。页面要等 Host 路由存在才有用：`/api/wechat` 来自 [`@deepseek-ai/dsh-wechat`](../wechat/README.zh.md#understand-the-implementation)，`/api/presence` 来自 [`@deepseek-ai/dsh-presence`](../presence/README.zh.md)，`/api/wechat-guest` 来自 [`@deepseek-ai/dsh-wechat-guest`](../wechat-guest/README.zh.md)，各有自己的挂载行。

```yaml
- id: wechat-settings
  name: '@deepseek-ai/dsh-wechat-settings'
```

这个包没有配置。它的分区是 `wechat`（顺序 52）、`presence`（顺序 53）和 `wechat-guest`（顺序 54），词典有八种语言；`wechat-guest` 的词典就是 `wechat` 的词典，只把对 owner 说的几行改成了说家人的 bot。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 一侧是个空的 `apply`，让插件出现在 Loader 里，浏览器端（`exports["./client"]`，经 `package.json` 里的 `dsh.client` 找到）得以送达。路由不在这里，因为它们需要运行中的通道和在线状态服务，而带浏览器面的包在运行时不能引入它们；Host 包保留路由，仍然只有 Host 面。路由回答的线上类型属于 Host 包（`@deepseek-ai/dsh-wechat` 和 `@deepseek-ai/dsh-presence` 的 `src/view.ts`，即它们的 `./view` 子路径），Host 包因此不依赖本包；页面通过 `src/view.ts` 以仅类型方式导入它们，该文件还声明页面读取的少量常量，因为打包的页面不能导入其他插件的值。

每页有一个 store 和一个 loader：它们共享进行中的请求，请求失败时保留上一次的视图，并把页面的动作 POST 到同一个路由。微信页还每 2 秒轮询进行中的二维码登录，用 Host 发来的模块行画出二维码（白底上的一条 SVG 路径，所以深色主题下也能扫），并且只在链接是微信域名下的 HTTPS 链接时才提供它。它显示这张码已经显示了几秒（iLink 在码出现约两分钟后让它失效），等扫码时提供一张新码，扫过的码在确认前失效时会说明。两页都不显示令牌或消息正文：Host 遮挡 id，只回答时间、数量和代码，页面上没有任何地方能带出 ingest 令牌。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Node 一侧：空的 `apply` |
| [`src/view.ts`](src/view.ts) | 路由的线上类型，仅类型地从 `@deepseek-ai/dsh-wechat/view` 和 `@deepseek-ai/dsh-presence/view` 重新导出，以及页面读取的常量（家人路由的名字对照 `@deepseek-ai/dsh-wechat-guest/view` 校验） |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口：注册三个分区 |
| [`src/client/wechat/`](src/client/wechat) | 微信和家人微信分区：各自一个 store 和 loader，走各自的路由；二维码绘制、分区本身、词典（家人的在 `guest-locales.ts`） |
| [`src/client/presence/`](src/client/presence) | 勿扰分区：store、loader、分区本身、词典 |
| [`src/client/SectionFrame.tsx`](src/client/SectionFrame.tsx)、[`action.ts`](src/client/action.ts)、[`ago.ts`](src/client/ago.ts) | 两个分区共用的部分：卡片外的状态行和错误、一次主人操作的忙碌与错误状态，以及多久以前的文字；轮询和共享读取来自 `@deepseek-ai/dsh-settings-kit` |

这是 fork 本地的包；见 [`../UPSTREAM.md`](../UPSTREAM.md)。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [wechat](../wechat/README.zh.md)——通道和 `/api/wechat` 路由
- [presence](../presence/README.zh.md)——在线状态和 `/api/presence` 路由
- [设置领域](../../client/ui-settings/README.zh.md)——这些分区填充的 `settings.section` 槽
- [owner-memory-admin](../owner-memory-admin/README.zh.md)——这个包沿用布局的纯浏览器端包

-----

<a id="model-experience"></a>
## 模型体验

无，因为这些分区属于浏览器界面；这里没有任何内容进入模型请求。

#### KV Cache 影响

无；这个包既不组装也不发送提供商请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **复制的常量**——Host `view.ts` 里的路由路径、登录阶段列表或输入格式改了，`src/view.ts` 里也要做同样的改动；改之前 `tests/view.spec.ts` 会失败。
- **只在打开时**——没人打开分区时不轮询。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是不具权威性的工作上下文：尚未决定的探索方向与维护者备注。已交付的行为与既定理由以上文、包代码和相关 Agent Note 为准。

- 两个页面共用一个包，因为它们很小而且一起发布；拆开就需要再建一个布局相同的包。

</details>
