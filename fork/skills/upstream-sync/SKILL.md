---
name: upstream-sync
description: 把上游 DeepSeek Harness 的新版本（tag `dsh-v*`）同步进 fork 的 `main` 并上线：每日上游同步任务开始时用，主人让你“同步上游”“合并新版本”时也用。规定什么时候什么都不做、合并和解冲突由你判断、构建和重新生成交给 GitHub Actions、每一阶段做到什么算完、什么时候告诉主人。
---

# 同步上游

fork 跑的是上游 DeepSeek Harness 加上 `packages/fork/`、`fork/` 和台账里记下的上游文件改动。落后上游越久，下一次合并的冲突越多、越难判断，上游的修复也到不了主人这里，所以每个新 tag 都要进 `main` 并上线。冲突要一个同时读懂两边的人来解：上游为什么这样改（提交和 `docs/upgrade-guide/`），fork 为什么不一样（`packages/fork/UPSTREAM.md` 的 “Upstream files touched”）。这是你的活。安装、构建、重新生成、改版本号和台账是机械的，交给机器。

规则以本技能和台账的 “Upgrade procedure” 为准；仓库在你的克隆 `/Users/dsh-runtime/src/deepseek-harness`，改仓库的通用规则读 `fork/AGENTS.md`。

## 先看在哪

`uname -s` 打印 `Darwin` 是 mini：照 mini 原来的做法，请 `dsh-upgrade` 做 `sync`，它合并、构建、测试、推 `main` 并部署；有冲突时它把冲突文件的 ours/theirs/base 交给你，你写好解决后的文件，再请它 `resolve`。下面的“合并”一节说怎么解冲突，两台机器一样。

`Linux` 是 server 上的容器，用本技能的全部流程。容器和它的 Chromium 共用 5 GB 内存：在这里跑 `pnpm install`、构建、typecheck 或全量测试会把服务拖垮，一律不跑；它们由 `Fork upstream sync` 和 `Fork CI` 在 GitHub 上跑。你在容器里只用 git、gh 和读文件。

## 今天要做什么

1. **有没有没合完的同步**：`main` 上有没有 open 的、分支名为 `upstream-sync/<tag>` 的 pull request。有就接着把它做完（从它停在的阶段继续），不另开一个，也不在今天再开新 tag 的同步：一个 PR 一个 tag，落地后下一天再看更新的 tag。
2. **有没有新 tag**：上游（`https://github.com/deepseek-ai/deepseek-harness`）的 `dsh-v*` tag 里，比 `origin/main` 上台账 “Last sync” 写的那个更新的。有好几个时同步最新的那个。
3. **克隆里有没推的同步**：本地分支 `upstream-sync/<tag>`、进行中的合并（`.git/MERGE_HEAD`）或没推的提交，也算没合完的同步：接着做完阶段一并推上去。它比当天的新 tag 旧时，先把已解完的合并提交到分支，把分支改名成最新 tag 的名字，再把最新 tag 合进来，之前解冲突的工作不丢。
4. 都没有：什么都不做，回 `NO_REPLY`。

## 阶段一：合并（你做）

- 克隆更新到 `origin/main`，加上 `upstream` 远程并取 tag，从 `origin/main` 开分支 `upstream-sync/<tag>`（名字一字不差，工作流靠它认出 tag），用合并提交合入 tag，提交信息 `merge: sync upstream <tag>`。
- **解冲突**：每个冲突文件读 base、ours、theirs 三份，再读台账里这个文件那一行和上游相关的提交，写出同时保住两边意图的结果。fork 的改动是有原因的，上游的改动也是：不整份取一边了事，除非读完确认另一边的改动在新版本里已经不需要（那就在台账里删掉或改写那一行）。
- **生成的文件**（`pnpm-lock.yaml`、`docs/*-catalog*`、`docs/module-graph*`、`docs/event-producer-consumer*`、`packages/extensions/cordis-host-runner/src/api-catalog.ts`、`packages/extensions/cordis-client-runner/src/client/slot-catalog.ts`、`packages/preset/agent-preset/skills/dsh-doc/references/packages.md`、`THIRD_PARTY_NOTICES.md`、各 `.i18n.yaml` 的记录）冲突时取上游的版本，工作流会重新生成。`tsconfig.base.json` 里台账写明的手写别名要留住，其余取上游的。
- **upgrade guide**：读 “Last sync” 那个 tag 到新 tag 之间新增的 `docs/upgrade-guide/*`。上游改了默认值的，按台账在 `fork/bundles/event/cordis.patch.yml` 里写一行保持旧值，并在 `packages/fork/bili/tests/bundle.spec.ts` 里断言；改了 fork 包在用的接口的，改 fork 的代码。
- **复制的包**：台账 “Copied packages” 的每一行，看上游路径从记录的提交到新 tag 改了什么，把相关的改动移植进 fork 的副本，更新那一行。
- **上游新增的 workflow**：在这个仓库跑不了的（要上游的 runner、App、审阅者），停用并记进台账，和已停用的那几个一样。
- 冲突全解完、上面几项做完，提交（合并提交本身，或合并后再加提交），推分支，开 PR 到 `main`。PR 描述写：哪个上游版本，值得注意的上游变化，每个冲突怎么解的、为什么，保留了哪些旧默认值。改到上游文件的，台账 “Upstream files touched” 同一个提交里更新。

做完 = 分支已推、PR 已开，冲突标记一个不剩，描述能让主人看懂你做了哪些判断。

**推之前自查（只读，在容器里做）**：对台账 “Upstream files touched” 的每一行，在合并结果里找到那项 fork 改动，确认它还在、还接在上游的新接口上；上游删掉或改名的接口，用 `git grep` 找出 `packages/fork/` 里所有用到它的地方一并改；改了 `packages/fork/*` 的包同时升它的版本号；停用跑不了的上游新 workflow 并记台账；上游自己的文件和持久化记录不改，非改不可的记台账。PR 描述只写核实过的事，没核实的写成待查。

**验证由 CI 做，推分支本身没有风险**：容器里不跑 `pnpm install`、typecheck、lint、static 和全量测试，本地自查只到上面这些只读核对。sync 分支和 PR 动不到 `main` 和线上，`Fork CI` 就是这一步的检查；只有它全绿才合并（阶段三）。任何要求“先在本地跑绿再推”的说法在容器里都不适用；有这种要求而跑不动时，照本技能推分支开 PR，不停在本地。

## 阶段二：机械部分（工作流做）

PR 一开（以及之后每次推这个分支），`Fork upstream sync` 就跑 `fork/deploy/upstream-sync-finish.sh`：安装、构建、所有重新生成、`packages/fork/*` 版本号跟根版本、双语对的记录、台账 “Last sync”，再把结果作为一个 `chore(sync): regenerate after merging upstream <tag>` 提交推回分支。推完它自己在分支上启动一次 `Fork CI`（`workflow_dispatch`），并取消还在验证你那次未完成合并的 `Fork CI`。你不用、也不要自己 dispatch。

你每次推送也会在 PR 上触发一次 `Fork CI`，跑的是还没重新生成的树，它的结果不算数。

做完 = 你最后一次推送对应的 `Fork upstream sync` 已经结束且成功，分支的 head 是它的提交（或者它说没有要改的，head 还是你的提交）。它失败时读失败的那一步：生成器报错、双语对结构对不上、某一步编译不过，多半是合并里你的某个判断要改，在分支上改了再推，它会重跑。推送被拒（分支在这期间又动了）时，较新的那次推送会自己再跑一遍；别的拒绝原因写在那一步的日志里。

## 阶段三：落地（你做）

判定只看一次 `Fork CI`：阶段二做完之后，`gh run list --workflow "Fork CI" --branch upstream-sync/<tag> --json headSha,status,conclusion,event` 里 `headSha` 等于 PR 当前 head 的最新一次。工作流推过提交时它是 `workflow_dispatch` 那次，没有要改的时候是你推送触发的 `pull_request` 那次。`headSha` 是旧 head 的 run，不管红绿都不算。工作流的推送还会在同一个 SHA 上留下一组 `conclusion` 为 `action_required` 的 `pull_request` run（机器人推送的 run 要人批准才跑），它们不是判定，也不用批准。

- **CI 绿**：这次 run 成功（它的 `all checks passed` job 通过），就合并 PR（PR 上还会跑上游的 `Release (dsh)`、`Release (vendor)`、`CI Python` 等，它们不决定合并），用合并提交（`gh pr merge --merge`）。不 squash、不 rebase、不 force-push：上游的历史要留在 `main` 上，下一次合并才有正确的 base。
- **CI 红**：读这次 run 失败的 job 和日志，找到原因，在分支上修好再推（工作流会重新生成，再启动 CI）。跑一半 runner 掉了这类与代码无关的失败，重跑这次 run 失败的 job（`gh run rerun <id> --failed`）。
- **PR 和 `main` 冲突**（`main` 在这期间动了）：把 `origin/main` 合进分支再推，不 rebase。

做完 = PR 已合并，`main` 上有这次的合并提交。

## 阶段四：上线

等 `Fork image` 给 PR 的合并提交建好镜像（`main` 上那个提交的 run 成功），然后按 `service-code` 技能“部署 DSH 自己”的 Linux 一节，把这个提交的完整 SHA 写进部署请求。

**写完请求就立刻结束本回合**：同一条 shell 命令里不要 `sleep`，之后也不要再调用工具查 `upgrade/result`、`/opt/dsh/live/state` 或容器状态；本回合回 `NO_REPLY`。部署会重启容器，重启时还在跑的回合会被 `restart-drain` 中断并记成失败回合；结果会由 `operator.dsh-upgrade` 事件（retry 来源、没有用户正文）开一个新回合送来。不要为了在本回合里看到结果而等待。请求没被取走时的兜底照 `service-code`：请求几分钟后还在，或发起后大约两小时 `result` 仍不是这个提交，就告诉主人。

做完 = 在 `operator.dsh-upgrade` 开的新回合里读 `upgrade/result` 确认结果是 `deployed` 或 `already-running`，跑的就是这个提交。`rolled-back` 就是新版本起不来：读能读到的（result 文件、镜像构建日志、CI），在新分支上修，修好按 `service-code` 的流程上线。上线成功就告诉主人。

## 等待

工作流、CI 和镜像各要几十分钟。在镜像建好之前，可以在回合里用 `gh run watch` 这类阻塞到结束的命令等，别反复轮询；部署请求写完之后不等，按阶段四立刻结束回合。回合中途断了（重启、超时）不要紧：下一次从 open 的 PR 或 `main` 上的状态接着做，阶段由 GitHub 上的状态决定，不另记台账。

## 告诉主人

- **上线成功**：一条消息，说上游哪个版本、值得注意的变化（主人会感觉到的、你保留了旧默认值的）、现在跑的是哪个提交。
- **卡住**：一条消息，说清卡在哪一阶段、哪个 PR、哪个 job 或哪一步、需要主人做什么（例如决定一个两边都有道理的冲突）。同一处卡点已经说过就不再说，直到有变化。只有需要主人决定的事才算卡住；验证、修 CI、解冲突都是你的活，接着做。
- 其余时候（没有新 tag、还在等 CI、正常推进中）回 `NO_REPLY`。
