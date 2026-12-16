---
description: "Nyx 桌面伴侣的 profile 层：Mac 应用接入的设备中枢，以及能在那里绑定的窗口上操作电脑的 `nyx` 预设。"
kind: "package-bundle"
---

# @deepseek-ai/nyx

[English](README.md) | 中文

## 概述

这一层挂载主人 Mac 上的 Nyx 桌面伴侣要连的东西。Mac 应用经 Remote API 接入设备中枢，声明自己服务哪些 Session；之后 `nyx` 预设里的 Agent 用官方 CUA 工具操作主人在 Nyx 里绑定的窗口，原生连接跑在那台 Mac 上。其他预设都拿不到电脑操作。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

### 装进 event profile

这一层随仓库发布：`fork/deploy/setup-profile.sh` 会把 `fork/bundles/` 下的每个目录链接进 `$DSH_HOME/profiles/event/node_modules/@deepseek-ai/`，并写好 profile 清单，所以部署时不用逐台改动。手动加入就自己建链接，把名字加到 `dsh.profile.bundles` 末尾。

### 这一层挂载什么

| 行 | 包 | 挂载什么 |
|---|---|---|
| `nyx-device` | `@deepseek-ai/dsh-nyx-device` | Nyx 应用连接的 Remote 命名空间 `nyx`（`attach`、`devices`） |
| `preset-nyx` | `@deepseek-ai/dsh-agent-preset` | 预设 `nyx`：`standard` 预设的各行，换成 Nyx 的人设，再加一个隔离 `computerUse` 和 `cuaAccess` 的 `cordis:group`，里面是电脑操作注册表和 `@deepseek-ai/dsh-nyx-device/cua` provider |

### 它依赖什么

骨架里的 agent 注册表和预设注册表，以及主人 Mac 上用主人浏览器 cookie 登录的 Nyx 应用。Linux Host 不启动 helper，也不需要任何 macOS 权限。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

这些行不依赖别的功能层，所以挂在最后。预设里的电脑操作行放进隔离的 group，因为一个预设版本是它所有 Agent 共用的一份常驻组合：group 把这个预设的注册表和 CUA 访问服务挡在根之外，provider 碰不到 `nyx` 以外的 Agent。`packages/fork/nyx-device/tests/bundle.spec.ts` 在所有 fork 层和 Web 预设上验证这一点，`tests/cua.spec.ts` 实际挂载预设并检查工具列表。挂载顺序写在 `fork/bundles/event/README.md`。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Nyx 设备包](../../../packages/fork/nyx-device/README.zh.md)
- [CUA 工具](../../../packages/experimental/cua/README.zh.md)

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- 预设复制了 `standard` 的各行；两份列表不一致时 `tests/bundle.spec.ts` 会失败。
