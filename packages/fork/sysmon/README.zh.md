---
description: "设置里的一个分区，显示 Host 机器的 CPU、内存、功耗、温度和各卷磁盘用量，打开时每五秒刷新一次；macOS 读无需 sudo 的 macmon，Linux 读 /proc 和 /sys。"
kind: "package-reference"
---

# @deepseek-ai/dsh-sysmon

[English](README.md) | 中文

## 概述

不开终端，在任何浏览器里看运行 dsh 的这台机器状况如何。**设置 → 系统状态**显示服务与主机各自的运行时长、CPU 占用与负载、内存（附交换区和服务的控制组限额）、功耗与温度（或只有温度），以及每个卷一条用量条，用到 85% 变琥珀色，95% 变红。打开时每五秒刷新一次；Host 不再应答时保留上一次的读数。每个平台读自己的来源：macOS 读无需 sudo 的 macmon（没装时卡片会说明怎么安装），Linux 读 `/proc` 和 `/sys`。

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

把下面这一行挂在 Web bundles 旁边；fork event bundle 已经挂载了它。它需要设置外壳（`@deepseek-ai/dsh-client-ui-settings-general`，声明了 `settings.section` 列表），Host 上还需要 `connection` 服务，Web bundles 都已组合好。

```yaml
- id: sysmon
  name: '@deepseek-ai/dsh-sysmon'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `macmonPath` | 未设置：`<home>/bin/macmon` 存在时用它，否则 `/opt/homebrew/bin/macmon` | 仅 macOS：读取功耗、温度和内存的 [macmon](https://github.com/vladkens/macmon) 程序的绝对路径。Linux 忽略它并记一条警告 |
| `mounts` | macOS：`/System/Volumes/Data`（`Internal`）、`/Volumes/MiniSSD`（`MiniSSD`）；Linux：`/`（`System disk`） | 要显示的卷，按顺序：`mount`（挂载点）和 `label`。读不到的挂载点显示为不可用并附原因；与前面某个挂载点同一文件系统的挂载点并入那一行 |
| `cacheMs` | `2000` | Host 用缓存回答的时长；`?fresh=1` 可绕过缓存，但最多每 2 秒一次 |

插件加载时由 Host 的平台选择采样器；其他平台加载失败。在 macOS 上，给服务运行所用的用户安装 macmon：`brew install macmon`，或把发布版二进制放进该用户的 `~/bin`。没有它时，分区仍显示 CPU、磁盘和近似的内存数字（总量减空闲页，会把 macOS 的文件缓存算作已用）。Linux 不需要安装任何东西。

要核对页面显示的内容，读它轮询的路由：Web 服务器上的 `GET /api/sysmon`（加 `?fresh=1` 取新样本），登录方式与页面相同。`sources.platform` 说明用的是哪个采样器；在 Linux 上，`sources.cgroup`、`sources.temperature` 和 `sources.power` 说明读了哪些内核接口，`memory.limit` 是控制组的 `{ used, max }`，`temperature` 是 `{ name, celsius }` 列表，`uptime` 是以秒计的 `{ service, host }`，每个 `disks` 行在 `otherMounts` 里列出它所代表的其他挂载点。

页面末尾有这个插件 `sysmon` 条目的[全部设置](../plugin-config/README.zh.md)卡片，上面这些字段可以直接在页面里修改。

Host 还会在插件加载时和之后每五分钟把自身内存写进服务日志：`sysmon: service heap <used> MB used of <limit> MB limit (<share>%); <live> MB live after the last full collection (<n> s ago); outside the heap <external> MB (array buffers <n> MB); resident <rss> MB`（V8 还没做过完整回收时写 `no full collection yet`）。used 包含 V8 尚未回收的垃圾，堆上限有好几 GB 时它可能是实际存活量的两倍；最近一次完整（mark-compact）回收之后的堆才是服务真正持有的内存。用量达到 V8 堆上限的 85% 起这一行记为 warning，这样在 V8 以 `Reached heap limit` 停掉进程之前就能看到堆压力。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 部分在 connection 上注册 `GET /api/sysmon`，因此受 `/api` 的登录校验保护。它的 resolve 步骤把 `process.platform` 映射到一个平台采样器（`darwin` 对应 macOS，`linux` 对应 Linux），`mounts` 未设置时填入该平台的默认值。每次采样在平台采样器自己的读数前后读取 `os.cpus()` 的 tick、`os.loadavg()`、主机的 `os.uptime()` 与进程的 `process.uptime()`，并对每个挂载点调用 `fs.statfsSync()`。CPU 占用是自上一次采样以来 tick 中非空闲的比例（上一次采样不超过 30 秒时），否则取平台读数本身这一段；两种窗口都没有时为 `null`。Host 读不到的数一律是 `null` 或空列表，从不是 `0`。采样从不抛错：`statfs` 失败的挂载点进入 `skippedMounts`，原因为 `not found`、`not permitted` 或 `unreadable`，缺失的来源记在 `sources` 里。每种状态变化只记一次日志。快照缓存 `cacheMs`，进行中的采样共享。

- **macOS** 通过 `execFile` 以固定参数运行 `macmon pipe -s 1 -i 500`，超时 5 秒、输出上限 1 MiB（不经过 shell；请求里的任何内容都不会进入命令），只从它的 JSON 行里取有限数值：整机功耗及 CPU、GPU、ANE 各部分，CPU 与 GPU 芯片温度，以及内存。虚拟机里的零瓦会变成 `power: null`。macmon 的状态在 `sources.macmon`（`ok`、`missing`、`failed`）；没有读数时内存取总量减空闲页，标为 `estimate: no-macmon`。
- **Linux** 读取文本文件，只取其中的数字。内存已用是 `/proc/meminfo` 的 `MemTotal − MemAvailable`，是精确值；内核没有 `MemAvailable` 时取 `MemTotal − MemFree − Buffers − Cached`（`estimate: no-mem-available`），文件读不到时取 Node 的数字（`estimate: meminfo-unreadable`）。控制组来自 `/proc/self/cgroup`：cgroup v2 取从进程自身向上到根、`memory.max` 为数字的最近一级及其 `memory.current`；v1 取进程路径或控制器根下的 `memory.limit_in_bytes` 与 `memory.usage_in_bytes`，限额达到 2^62 及以上视为无限额。温度来自 `/sys/class/hwmon`：有 CPU 芯片（`coretemp`、`k10temp`、`zenpower`、`cpu_thermal`）报数时只取它们的传感器，否则取所有芯片，每个按 `temp<n>_label` 命名，没有标签时为 `<chip> temp<n>`，0–200 °C 以外的读数丢弃；一个都没有时取 `/sys/class/thermal` 的各区，按 `type` 命名。功耗是 `/sys/class/powercap` 中可读的 `package-*` RAPL 区之和，子区作为各部分；上一次采样的计数不超过 30 秒时以它为起点，否则测量 500 毫秒；只有 root 能读的计数器意味着没有功耗。

一个卷的 `used` 是 Host 用户不可用的全部空间（`total − bavail × bsize`），因此 `used + free = total`。在 APFS 上这是整个容器的用量，也就是真正会被占满的那部分。`statfs` 的块大小、块数和 inode 数全部相同的两个挂载点算同一文件系统，例如容器的 overlay 根目录和同一块主机磁盘上的卷：后一个挂载点并入前一行的 `otherMounts`。

浏览器部分通过 `ctx.slots.inject` 注册一个 `settings.section` 条目（`sysmon`，排在内置分区之后），与上游页面相同，因此跟随设置外壳的生命周期。外壳只挂载当前打开的分区，所以这个分区在打开且页面可见时每 5 秒请求一次相对于文档的 `api/sysmon`，关闭时停止。`@deepseek-ai/dsh-settings-kit` 的一个 `ResourceLoader` 共享进行中的请求；请求失败时保留上一次的快照，状态行会说明它的采样时间。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 部分：配置、带缓存的 `/api/sysmon` 路由 |
| [`src/resolve.ts`](src/resolve.ts) | resolve 步骤：平台、默认卷、路径检查，以及构建采样器 |
| [`src/sampler.ts`](src/sampler.ts) | 一次采样：平台采样器接口、CPU tick 差值、运行时长、磁盘、缓存与状态变化日志 |
| [`src/macos.ts`](src/macos.ts) | 基于 macmon 的 macOS 采样器，含按空闲页估算的内存 |
| [`src/linux.ts`](src/linux.ts) | 基于 `/proc/meminfo`、控制组、hwmon 或 thermal 区以及 RAPL 的 Linux 采样器 |
| [`src/macmon.ts`](src/macmon.ts) | 运行 macmon 并解析它的 JSON 行 |
| [`src/snapshot.ts`](src/snapshot.ts) | 两部分共用的快照类型与路由路径 |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口：词典、loader、设置分区注册 |
| [`src/client/sysmon.ts`](src/client/sysmon.ts) | 轮询周期和对路由回答的检查；store、loader、轮询和共享读取来自 `@deepseek-ai/dsh-settings-kit` |
| [`src/client/cards.ts`](src/client/cards.ts) | 由快照得出卡片内容、单位与阈值颜色 |
| [`src/client/SystemStatus.tsx`](src/client/SystemStatus.tsx) | 分区本身 |

这是 fork 本地包；见 [`../UPSTREAM.md`](../UPSTREAM.md)。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [设置领域](../../client/ui-settings/README.zh.md)——这个分区所填的 `settings.section` 插槽
- [provider-balance](../provider-balance/README.zh.md)——fork 的另一个浏览器包，本包的路由与卡片沿用它的做法

-----

<a id="model-experience"></a>
## 模型体验

无，这个分区属于浏览器界面，不会进入任何模型请求。

#### KV Cache 影响

无；这个包既不组装也不发送 provider 请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **功耗需要 Apple Silicon 上的 macmon，或 Linux 上可读的 RAPL 计数器**——多数内核只让 root 读 `energy_uj`，所以 Linux 主机通常只显示温度；没有传感器的主机会直接说明。
- **仅限 macOS 和 Linux**——其他平台上插件加载失败。
- **一模一样的双卷**——两个不同的文件系统若大小相同、空闲块与 inode 也完全相同（例如同型号、刚格式化的两块盘），会显示为一行。
- **容器用量，而非卷自身用量**——APFS 卷共享所在容器的空间，所以用量条显示的是容器有多满；`df` 显示的是每个卷自己的文件。
- **遗留的挂载点目录**——卸载后留在原路径的目录会报告它所在的文件系统；macOS 卸载时会删除 `/Volumes/<name>`，所以这种情况很少见。
- **只在打开时采样**——没人打开这个分区时，不采样、不保存、也不告警。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是不具权威性的工作上下文：尚未决定的探索方向与维护者备注。已交付的行为与既定理由以上文、包代码和相关 Agent Note 为准。

- 插件市场搜索（`dsh-plugin-sourcing`）找到 13 个以上的系统监视插件，都不合用：它们的路由没有登录校验，也都读不到 macOS 的分卷磁盘与功耗。
- 参考（只读未运行）：[MM998LI/dsh-dock-vitals](https://github.com/MM998LI/dsh-dock-vitals)（MIT）的固定参数 `execFile` 与按需采样；[weihaobin0818-lgtm/dsh-system-monitor](https://github.com/weihaobin0818-lgtm/dsh-system-monitor)（MIT）的逐挂载点 `statfs`；[vladkens/macmon](https://github.com/vladkens/macmon)（MIT）作为功耗来源。
- 在 Mac mini 上，macmon 0.10.0 已为 `dsh-runtime` 安装在 `/Users/dsh-runtime/bin/macmon`。
- Linux 容器主机没有 RAPL 区，cgroup v2 限额为 5 GiB；`fork/deploy/container/linux-overrides.yml` 只列出 home 卷，因为 overlay 根目录在同一块磁盘上。

</details>
