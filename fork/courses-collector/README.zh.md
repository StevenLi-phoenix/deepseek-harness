---
description: "无需模型，以确定性流程读取 Brightspace 并与课程记录比对。"
kind: "package-reference"
---

# 课程采集器

[English](README.md) | 中文

## 概述

无需模型即可读取 Brightspace。采集器把平台上的证据与课程服务中的记录比对，仅保存变更的归档记录；不会提交作业、开始测验、发帖或写入任务观察。[每日同步手册](DAILY.md) · [报告 Schema](report.schema.json)

## 目录

- [配置和调用](#configuration-and-invocation)
- [覆盖范围和变更规则](#coverage-and-change-semantics)
- [开发备注](#dev-note)

<a id="configuration-and-invocation"></a>
## 配置和调用

使用 Python 3.9 或更新版本。在本目录运行 `./run-bs-tests.sh` 可执行离线测试。采集器只用标准库，不打开浏览器。学生 API 返回 403 时，它从 `--captures`（默认 `$DSH_HOME/data/courses/captures`）读取渲染后的列表；这些 `<area>-<org unit>.json` 由 DSH 工具 [`courses_capture_pages`](../../packages/fork/tool-courses/README.zh.md) 用 DSH 唯一一个已登录的浏览器写出。抓取文件缺失或早于 `--capture-max-age-minutes`（默认 120）时，该课程记为 `needs_ui`，页面列在报告的 `pages_needed` 里；抓好这些页面后，只对相应区域和课程加 `--merge-report` 再跑一次，结果并入现有的 `--report`。`courses-collector-daily.sh` 用 `python3` 运行，`PYTHON` 可覆盖。`bs-collect.py` 和 `bs-page-rows.py` 分别保留只处理作业的 JSON 和渲染文本兼容入口。

由主机现有的凭据启动器在执行环境中提供已登录 Brightspace 的 Cookie 请求头（`BS_COOKIE`）和用于课程服务的 PAT（`COURSES_PAT`）。配置了 `gradescope_course_id` 的课程还需要 Gradescope 的 Cookie 请求头（`GS_COOKIE`）；缺少时只有该课程的 Gradescope 区域失败。不要把它们粘贴到模型提示词、命令行参数或仓库文件中。采集器不查找凭据，不读取浏览器配置；会话过期按读取失败处理。发出带凭据的请求前，检查是否为指定的 NYU 地址和[课程服务正式 API 地址](https://api.lishuyu.app/courses/agents.md)；其他主机、镜像或代理均不接受。`GS_COOKIE` 只发往 `https://www.gradescope.com`。只有在启动器可提供两个变量且不打印其值后，才可配置日程。仓库中的启动脚本在环境里没有 `COURSES_PAT` 时从 `$DSH_HOME/.env` 读取，调用它的 agent 只需传 Cookie；脚本不配置也不轮换任何凭据。

非密钥配置文件是 `$DSH_HOME/data/courses/collector.json`（默认 `$HOME/.dsh/data/courses/collector.json`）；可以用 `--config` 覆盖。在运行时提供真实的课程服务记录 ID 和 Brightspace org unit ID，不要写入本工作树。`assignment_submissions: false` 表示提交证据以其他平台为准，采集器仅检查这门课在 Brightspace 的作业日期。`gradescope_course_id` 指定该课程对应的 Gradescope 课程；没有时省略。

```json
{
  "brightspace_origin": "https://brightspace.nyu.edu",
  "courses_base_url": "https://api.lishuyu.app/courses",
  "le_version": "1.67",
  "courses": {"sample": {"id": "sample-term-course", "org_unit_id": 900001, "assignment_submissions": false,
                          "gradescope_course_id": 900002}}
}
```

```sh
python3 -m courses_collector --areas quizzes --course sample --dry-run
python3 -m courses_collector --areas announcements,content,materials --dry-run --report /private/path/report.json
```

未指定 `--report` 时，JSON 输出到 stdout，人读摘要输出到 stderr。指定后，以仅所有者可访问的权限原子替换 JSON 报告，摘要输出到 stdout。退出码 `0` 表示所有指定课程和区域均已检查；`1` 表示至少一个区域未完成，但报告可读；`2` 表示初始化或报告输出失败。预览会读数据，包括下载文件和比对基线，但绝不上传或调用 `save_material`。

<a id="coverage-and-change-semantics"></a>
## 覆盖范围和变更规则

| 区域 | 来源 |
| --- | --- |
| 作业 | Dropbox 文件夹和提交 API；遇 403 或小组作业时读取渲染后的作业行。仅采信明确且可唯一归属的状态：带文件夹链接的行只算该文件夹；已关闭、没有链接的行，只有标题（规范化空白后）恰好对应一个 API 文件夹时才采信，小组作业的标题可显示为 `<组名>: <标题>`。 |
| 公告 | 只读 News API；返回 403 时记为失败，因为不抓取公告正文。 |
| 课程内容 | 内容目录 API。报告统计可见模块和主题，保存响应中已有的描述，不读取单个主题详情。渲染目录无法验证清单时按失败处理。 |
| 成绩 | 学生自己的成绩 API；遇 403 回退到渲染后的成绩表格。 |
| 讨论 | 论坛和主题元数据 API；遇 403 回退到渲染后的讨论列表。不读取帖子。 |
| 测验 | 分页的测验元数据 API；遇 403 或 404 回退到渲染后的学生测验列表。不读取答题记录或题目。 |
| 课件 | 读取课程内容引用和可识别的原生文件。类型不明时用本课程固定主题详情接口确认；视频和链接只保留引用，不请求目标。附件字节只从固定的 Brightspace 接口取得。 |
| Gradescope | 用 `GS_COOKIE` 经 HTTPS 读学生课程主页，不启动浏览器：作业 ID 取自作业链接或提交按钮，提交状态取自提交链接、`Submitted`、分数或 `No Submission`，截止时间取第一个截止日期。未配置 `gradescope_course_id` 的课程不发请求，记为 `checked`，来源为 `config`。跳转到登录页按硬失败处理。 |

403 不等于空列表。覆盖报告包含最初的 HTTP 状态及回退是否成功。渲染不完整不算已检查。抓取文件只有在区域和落地 URL 与请求一致、页面没有跳走、抓取时间在允许范围内时才被采信。公告正文不抓取，所以 News API 返回 403 时无法补读。分页的状态页只在 API 已列出全部作业时采用当前页可见的行，其余行记为未核实。某个区域只要有一门课程出现实际错误，就记为 `failed`；计数为该区域从源端读取的记录数，不是写入数。没有实际错误，但学生权限不足且渲染证据无法验证时，记为 `needs_ui`。每日同步把该状态写到 `courses_record_sync.failed`，详情以 `needs_ui:` 开头，但不会仅因该状态提醒。未列出的区域未检查。逐个下载课件。超过 100 MiB 的文件列入 `skips`，不上传，其余文件继续处理。计数包含已列出但跳过的文件。文件下载真实返回 HTTP 错误时列入 `skips`；同一课程符合下载条件的文件中，超过 20% 返回 HTTP 错误才判课程失败。引用和按规则跳过的文件不计入比例。字节数不符、无效响应和存储错误仍按失败处理。内容目录条目、附件的上级记录或附件本身缺少 ID 时会跳过。有 ID 的目录下级条目仍计入；附件上级缺少 ID 时不推测下载路径。每门课程的 JSON 最多列出 20 条 `no_id:<title>` 并给出其余条数，人读摘要不包含这些不可信标题。HTML、正文、文件名和页面链接都是数据；页面提供的地址收不到 bearer token 或 LMS Cookie。权限见 [D2L LE 参考](https://docs.valence.desire2learn.com/http-scopestable.html)。

记录采用稳定 ID；公告为 `<course-id>-announcement-<newsId>`。采集器比较已保存的精确字段及内容指纹，不裁剪正文，先按 SHA-256 保存文件字节，再创建引用。内容目录的描述合计超过 2 MiB 时拒绝而非截断；不会退役源端缺失的记录，也不会把材料标识冲突报为已保存。不透明标识保留在记录元数据中；只有安全的独立路径段可填入固定附件路由。报告只含 ID 和任务状态差异，不含正文、凭据、成绩值或文件字节。任务先按同一平台（`brightspace`/`d2l` 或 `gradescope`）的明确标识匹配，其次按同课程的作业文件夹或作业的直接来源链接匹配。只有多个记录已匹配同一标识时，才用同课程完全一致的标题消除歧义。仍有歧义或未匹配的 ID 只报告，不更新。每日判断只使用经同一来源验证的任务变更。

<a id="dev-note"></a>
## 开发备注

所有网络读写都通过注入的 HTTP 传输实现；页面回退读取 DSH 浏览器写出的抓取文件。离线测试用合成样例。启用日程前，另外用预览验证真实学生权限和页面渲染。
