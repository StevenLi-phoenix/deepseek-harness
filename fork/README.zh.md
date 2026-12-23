# fork — 事件驱动的 agent 服务（fork 本地）

[English](README.md) | 中文

把这个 fork 作为常开、事件驱动的 agent 服务跑在 Mac mini 上的部署文件：主人在微信里和 agent 对话，agent 自己建监控和提醒，传感器轮询 GitHub，总线判断什么重要，再交给一次无人值守的 agent 运行或一条微信消息处理。代码在 [`packages/fork/`](../packages/fork/README.zh.md)；这个目录放 profile、服务定义和运维手册。

## 目录结构

| 路径 | 内容 |
|---|---|
| [`CHANGELOG.md`](CHANGELOG.md) | fork 本地变更（Keep a Changelog） |
| [`changelog.d/`](changelog.d/) | 每个 pull request 一个碎片文件，用 `node fork/ci/changelog.mjs fold` 汇总进 `CHANGELOG.md` |
| [`bundles/event/`](bundles/event/) | `@deepseek-ai/dsh-event-bundle`：以 bundle 层形式提供的事件服务骨架（webhook 运行时、owner relay、事件总线与其订阅、ingest、控制台和设置页的行，以及 `notify` 和 `unattended` 两个 preset；路由状态存在存储里，由 agent 的工具管理）。每个功能都是它旁边的独立 bundle，排在它之后挂载：`github`、`headless-browser`、`provider-balance`、`subagent-activity`、`sysmon`、`memory`、`presence`、`wechat`、`cc-admin`、`voice`、`bili`、`qq`、`courses`、`gmail`、`qqbot`、`voice-call`、`integrity`、`guard`、`style`、`restart-drain`、`nyx`（挂载顺序见 [`bundles/event/README.md`](bundles/event/README.zh.md)） |
| [`profiles/event/`](profiles/event/) | 事件 profile：`package.json`（Web bundle、骨架，然后按挂载顺序每个功能一个 bundle）与 `cordis.patch.yml`，即主人自己的空 patch 层，Web 设置页写入这里 |
| [`courses-collector/`](courses-collector/README.zh.md) | 每日课程同步用的 Python Brightspace 采集器（不是 workspace 包，用 `python3 -m courses_collector` 运行） |
| [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md) | DSH 所在的 Linux 容器主机上的部署；Mac mini 上以主人单一账号运行的 AMS 和服务；以及已停用、留作回退参考的 mini 安装（`dsh-runtime` 用户、LaunchDaemon） |
| [`deploy/container/`](deploy/container/) | Linux 镜像（`Dockerfile`，由 [`fork-image.yml`](../.github/workflows/fork-image.yml) 构建并推到 GHCR）、带各项上限的 `compose.yaml`、Chromium 的 seccomp 配置和入口脚本 |
| [`deploy/`](deploy/) | `install-app.sh`、`setup-profile.sh`（软链插件和每个 fork bundle，只在首次创建主人层）、`check-setup-profile.sh <installed prefix>`（检查全新、迁移过和重复运行的 home；`upgrade.sh` 在切换 `current` 前运行它）、`upgrade.sh`、`wechat-login.mjs`、`home.cordis.patch.yml`、LaunchDaemon 模板 |
| [`../packages/fork/UPSTREAM.md`](../packages/fork/UPSTREAM.md) | 上游基线、复制的包、改动过的上游文件、升级流程 |

## fork 组的检查

```sh
node fork/deploy/check-owner-names.mjs
pnpm exec vitest run packages/fork
pnpm exec vitest run packages/fork --coverage --coverage.include='packages/fork/*/src/**/*.ts'
pnpm exec tsc -b packages/fork/cc-bridge packages/fork/event-bus packages/fork/github-sensor packages/fork/tool-watch packages/fork/wechat packages/fork/wechat-guest packages/fork/qq packages/fork/qqbot packages/fork/tool-qq packages/fork/speaking-style packages/fork/content-guard packages/fork/provider-balance packages/fork/bili packages/fork/tool-bili
pnpm exec tsc -p tsconfig.host.json --noEmit   # also type-checks tests
pnpm exec tsx scripts/run-oxlint.ts packages/fork fork/deploy
pnpm run constraints && pnpm run verify-product-use && pnpm run verify-tsconfig-paths
pnpm run verify-translation-pairing packages/fork/README.md packages/fork/*/README.md fork/README.md docs/subsystems/fork.md
pnpm run verify-package-readme-model-experience && pnpm run verify-package-readme-summaries
pnpm run verify-config-catalog && pnpm run verify-cordis-catalog && pnpm run verify-md-links
```

`tsconfig.host.json` 不包含 `*.client.spec.*` 测试；它们在 Client 聚合 `tsconfig.client.json` 里做类型检查。

在 GitHub 上，[`.github/workflows/fork-ci.yml`](../.github/workflows/fork-ci.yml) 在每次推送 `main` 和每个 pull request 上用托管 runner 跑 `ci.yml` 的 pull request 门禁：静态门禁、fork 自己的脚本检查（主人姓名、部署脚本的离线检查、课程采集器的测试）、并行的 typecheck 与 lint、按记录的测试耗时分到十二片的覆盖率（每个文件 100%，[`ci/`](ci/refresh-coverage-times.mjs) 重建耗时表）和构建。每个 job 报告全部失败的门禁。`main` 上有更新的推送时，正在跑的一轮会被取消（部署取 main 上最新的全绿提交）；失败的一轮经 `ci` 路由告诉主人。`sandbox.yml` 在每次推送时跑 Linux 的隔离验证，Seatbelt 验证和 darwin 单元测试每晚跑一次（`gh workflow run Sandbox` 可手动启动）：GitHub 的托管 macOS runner 有时一直分配不到。仓库设置里停用了上游那些在这里跑不了的 workflow（`gh workflow enable <name>` 可重新启用）：`CI master`、`CI`、`CI Windows` 要等上游的 runner，`CI Python` 由 [`fork-python.yml`](../.github/workflows/fork-python.yml) 取代（只在可能破坏 Python 通道的 pull request 上跑），`Issue policy`、`Issue lifecycle` 和几个 `weighted-approval` workflow 需要上游的 App、Project 和审阅者。没有任何 workflow 对真实模型 API 跑测试：`e2e.yml` 和 `pi-ai-provider-e2e.yml` 的 job 保持关闭，这些套件在本地带密钥运行。每一项的原因见[上游台账](../packages/fork/UPSTREAM.md)。

[`.github/workflows/fork-upstream-sync.yml`](../.github/workflows/fork-upstream-sync.yml)（`Fork upstream sync`）在 `upstream-sync/<tag>` 分支发来的 pull request 上完成上游同步：它运行 `deploy/upstream-sync-finish.sh`（安装、构建、重新生成、fork 包的版本号、双语对记录、台账的 “Last sync”），用 `GITHUB_TOKEN` 把结果推回分支，再在分支上启动 `Fork CI`，因为这样的推送不会触发 pull request 上的运行。`deploy/check-upstream-sync.sh` 离线检查这一步。流程以台账的升级流程和 [`upstream-sync`](skills/upstream-sync/SKILL.md) 技能为准。

## 从源码运行事件 profile

```sh
export DSH_HOME=/path/to/test-home            # never the live ~/.dsh
fork/deploy/setup-profile.sh "$DSH_HOME" "$PWD" # links the plugins and every fork bundle
pnpm dsh event --dump-config | less            # composed tree, with the layer that set each row
pnpm dsh event --port 3092 --no-open           # Web UI + sensors + bus + WeChat channel
```

没有 `$DSH_HOME/wechat/account.json` 时，微信通道处于空闲状态并把通知排队。监控由使用 `unattended` preset 的 Session 创建（`watch_create`）；做实验时仍可以用 `$DSH_HOME/cordis.patch.yml` 覆盖任意一行。
