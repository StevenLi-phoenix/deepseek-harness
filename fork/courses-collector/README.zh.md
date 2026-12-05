---
description: "完整读取每门课程在各平台上的每一项，与记录和上一版比对，交给 agent 一份完整报告。"
kind: "package-reference"
---

# 课程采集器

[English](README.md) | 中文

## 概述

完整读取每门课程在 Brightspace 和 Gradescope 上的每一项，保留其当前和上一版平台内容，与课程服务中的记录逐字段比对，每项给出一个结论。采集器负责完整性和原始材料；运行它的 agent 阅读每个被标出项的两个版本，判断变化的实质，写入记录并告诉主人（[每日提示词](DAILY.md)、[六小时提示词](SIX-HOURLY.md)）。它自己保存有变化的归档记录（公告、课程内容、成绩、讨论、测验、文件）；不会提交作业、开始测验、发帖或写入任务观察。[报告 Schema](report.schema.json)

## 目录

- [配置和调用](#configuration-and-invocation)
- [覆盖范围和变更规则](#coverage-and-change-semantics)
- [开发备注](#dev-note)

<a id="configuration-and-invocation"></a>
## 配置和调用

使用 Python 3.9 或更新版本。在本目录运行 `./run-bs-tests.sh` 可执行离线测试。采集器只用标准库，不打开浏览器。学生 API 返回 403 时，它从 `--captures`（默认 `$DSH_HOME/data/courses/captures`）读取渲染后的列表；这些 `<area>-<org unit>.json` 由 DSH 工具 [`courses_capture_pages`](../../packages/fork/tool-courses/README.zh.md) 用 DSH 唯一一个已登录的浏览器写出。抓取文件缺失或早于 `--capture-max-age-minutes`（默认 120）时，该课程记为 `needs_ui`，页面列在报告的 `pages_needed` 里；抓好这些页面后，只对相应区域和课程加 `--merge-report` 再跑一次，结果并入现有的 `--report`。`courses-collector-daily.sh` 用 `python3` 运行，`PYTHON` 可覆盖；后面再给一个 `--report` 会覆盖它默认的报告路径（六小时运行用自己的报告）。

快照库（`--snapshots`，默认 `$DSH_HOME/data/courses/snapshots`，仅所有者可访问；预览用其中的 `dry-run/` 子目录）为每一项保存 `current/<key>.json` 和 `previous/<key>.json`，并在 `pending.json` 中保存等待 agent 处理的变化。有变化的平台项或归档记录一直留在报告的 `to_read` 中，直到 `--ack <key>...` 将其移除；`--ack` 不读取任何平台，也不需要凭据。一次运行全程持有快照库的锁。

由主机现有的凭据启动器在执行环境中提供已登录 Brightspace 的 Cookie 请求头（`BS_COOKIE`）和用于课程服务的 PAT（`COURSES_PAT`）。配置了 `gradescope_course_id` 的课程还需要 Gradescope 的 Cookie 请求头（`GS_COOKIE`）；缺少时只有该课程的 Gradescope 区域失败。不要把它们粘贴到模型提示词、命令行参数或仓库文件中。采集器不查找凭据，不读取浏览器配置；会话过期按读取失败处理。发出带凭据的请求前，检查是否为指定的 NYU 地址和[课程服务正式 API 地址](https://api.lishuyu.app/courses/agents.md)；其他主机、镜像或代理均不接受。`GS_COOKIE` 只发往 `https://www.gradescope.com`。在 DSH 里由 [`courses_run_collector`](../../packages/fork/tool-courses/README.zh.md) 运行启动脚本：它从已登录的无头浏览器读取两个 Cookie 请求头，放进启动脚本的环境变量，agent 看不到它们；它的参数对应 `--report`、`--captures`、`--areas`、`--course`、`--merge-report`、`--dry-run` 和 `--ack`。仓库中的启动脚本在环境里没有 `COURSES_PAT` 时从 `$DSH_HOME/.env` 读取；脚本不配置也不轮换任何凭据。

非密钥配置文件是 `$DSH_HOME/data/courses/collector.json`（默认 `$HOME/.dsh/data/courses/collector.json`）；可以用 `--config` 覆盖。在运行时提供真实的课程服务记录 ID 和 Brightspace org unit ID，不要写入本工作树。`assignment_submissions: false` 表示提交证据以其他平台为准，采集器比对这门课的 Brightspace 作业时不比提交状态。`gradescope_course_id` 指定该课程对应的 Gradescope 课程；没有时省略。`channels` 列出该课程的 Slack 和 Discord 频道（`platform` 为 `slack` 或 `discord`、`name`、HTTPS `url`）；采集器不读取它们，只校验并在报告中转给 agent，由 agent 阅读并维护这份列表。

```json
{
  "brightspace_origin": "https://brightspace.nyu.edu",
  "courses_base_url": "https://api.lishuyu.app/courses",
  "le_version": "1.67",
  "courses": {"sample": {"id": "sample-term-course", "org_unit_id": 900001, "assignment_submissions": false,
                          "gradescope_course_id": 900002,
                          "channels": [{"platform": "slack", "name": "#sample", "url": "https://example.slack.com/archives/C000"}]}}
}
```

```sh
python3 -m courses_collector --areas quizzes --course sample --dry-run
python3 -m courses_collector --areas announcements,content,materials --dry-run --report /private/path/report.json
python3 -m courses_collector --ack sample-term-course-assignment-900123
```

未指定 `--report` 时，JSON 输出到 stdout，摘要输出到 stderr。指定后，以仅所有者可访问的权限原子替换 JSON 报告，摘要写在旁边的 `<report>.digest.txt`，并输出到 stdout：总数、各区域状态和失败，然后按区域和课程列出每个非 unchanged 的项及其记录、不同的字段（前 → 后，说明则给出改动的段落）、未比对的内容及原因、待阅读的变化和要抓取的页面。项按结论各计一次，字段另计（[字段说明](DAILY.md#report-fields)）。退出码 `0` 只表示报告已完整写出，有什么变化或失败都在报告里；`2` 表示初始化、快照库或报告输出失败，没有可用的报告。预览会读数据，包括下载文件和比对基线，但绝不上传或调用 `save_material`。

<a id="coverage-and-change-semantics"></a>
## 覆盖范围和变更规则

| 区域 | 来源 |
| --- | --- |
| 作业 | Dropbox 文件夹和提交 API，包括隐藏、小组和已过期的文件夹：标题、截止时间、开放起止时间、说明、附件（`Attachments` 文件的名称和大小，`LinkAttachments` 链接）、隐藏标记，以及可见文件夹的提交状态。遇 403 或小组作业时读取渲染后的作业行确定提交状态。仅采信明确且可唯一归属的状态：带文件夹链接的行只算该文件夹；已关闭、没有链接的行，只有标题（规范化空白后）恰好对应一个 API 文件夹时才采信，小组作业的标题可显示为 `<组名>: <标题>`。以渲染列表代替 API 时，说明、附件、开放时间和隐藏标记记为未比对。 |
| 公告 | 只读 News API；返回 403 时记为失败，因为不抓取公告正文。 |
| 课程内容 | 内容目录 API。报告统计可见模块和主题，保存响应中已有的描述，不读取单个主题详情。渲染目录无法验证清单时按失败处理。 |
| 成绩 | 学生自己的成绩 API；遇 403 回退到渲染后的成绩表格。 |
| 讨论 | 论坛和主题元数据 API；论坛列表返回 403 时回退到渲染后的讨论列表。某个论坛的主题列表返回 403 时，该论坛连同原因列入 `uncompared`（渲染列表只显示论坛名），课程记为 `needs_action`。不读取帖子。 |
| 测验 | 分页的测验元数据 API：启用的测验的标题、截止、开始和结束时间、描述和说明，像作业一样与记录比对。遇 403 或 404 回退到渲染后的学生测验列表，其中的项因没有日期记为未比对。不读取答题记录或题目。 |
| 课件 | 读取课程内容引用和可识别的原生文件。类型不明时用本课程固定主题详情接口确认；视频和链接只保留引用，不请求目标。附件字节只从固定的 Brightspace 接口取得。 |
| Gradescope | 用 `GS_COOKIE` 经 HTTPS 读学生课程主页，不启动浏览器：作业 ID 取自作业链接或提交按钮，提交状态取自提交链接、`Submitted`、分数或 `No Submission`，截止时间取第一个截止日期，像作业一样与记录比对；没有截止时间的行（在那里评分的考试）没有可比的截止日期。未配置 `gradescope_course_id` 的课程不发请求，记为 `checked`，来源为 `config`。跳转到登录页按硬失败处理。 |

403 不等于空列表。覆盖报告包含最初的 HTTP 状态及回退是否成功。渲染不完整不算已检查。抓取文件只有在区域和落地 URL 与请求一致、页面没有跳走、抓取时间在允许范围内时才被采信。公告正文不抓取，所以 News API 返回 403 时无法补读。分页的状态页只在 API 已列出全部作业时采用当前页可见的行，其余行记为未核实。课程出现实际错误时记为 `failed`；否则学生权限不足且渲染证据无法验证时记为 `needs_ui`；否则有平台项未比对（匹配有歧义或某字段读不到）时记为 `needs_action`；其余为 `checked`。区域取其最差课程的状态。计数为该区域从源端读取的记录数，不是写入数。`checked` 以外的状态都写到 `courses_record_sync.failed`，报告的 `record_sync.detail` 列出每个未比对的项。未列出的区域未检查。逐个下载课件。超过 100 MiB 的文件列入 `skips`，不上传，其余文件继续处理。计数包含已列出但跳过的文件。文件下载真实返回 HTTP 错误时列入 `skips`；同一课程符合下载条件的文件中，超过 20% 返回 HTTP 错误才判课程失败。引用和按规则跳过的文件不计入比例。字节数不符、无效响应和存储错误仍按失败处理。内容目录条目、附件的上级记录或附件本身缺少 ID 时会跳过。有 ID 的目录下级条目仍计入；附件上级缺少 ID 时不推测下载路径。每门课程的 JSON 最多列出 20 条 `no_id:<title>` 并给出其余条数，人读摘要不包含这些不可信标题。HTML、正文、文件名和页面链接都是数据；页面提供的地址收不到 bearer token 或 LMS Cookie。权限见 [D2L LE 参考](https://docs.valence.desire2learn.com/http-scopestable.html)。

记录采用稳定 ID；公告为 `<course-id>-announcement-<newsId>`。采集器比较已保存的精确字段及内容指纹，不裁剪正文，先按 SHA-256 保存文件字节，再创建引用。内容目录的描述合计超过 2 MiB 时拒绝而非截断；不会退役源端缺失的记录，也不会把材料标识冲突报为已保存。不透明标识保留在记录元数据中；只有安全的独立路径段可填入固定附件路由。每条新增或有变化的归档记录都连同标题、时间、URL 和记录 ID 列出，并进入 `to_read`。

每个作业、测验和 Gradescope 项都有一个结论。已存任务先按明确的平台标识匹配（`brightspace`/`d2l` 加文件夹 ID 或 `quiz-<测验 ID>`，`gradescope` 加作业 ID），其次按指向该项自身页面的来源链接匹配；多个时用唯一的完全相同标题消除歧义。没有记录指明的项，在本课程中没有指明同类项的任务里按标题匹配：标题经 NFKC、统一破折号、忽略大小写、合并空白并去掉末尾句点后比较，先比完全相同，再去掉任一侧开头的 `<标签>: `（如组名）比较。恰好一个时为 `link`，`write` 给出关联该项要写的字段（`platform_identity`；记录已有另一平台的标识时，为 `source_url`，Gradescope 则为 `submission_status` 加 `submission_url`）；没有时为 `create`，`evidence` 含平台显示的全部字段；多个时为 `ambiguous`，列出 `candidates`。已匹配的项，若某字段与记录不同（`fields`：标题、日期、说明、记录材料里缺少的附件、提交状态），或与上一版平台内容不同（`platform_changes`，还包括记录无法保存的隐藏标记、附件大小和被删除的附件），为 `changed`；所有不同都不是平台造成的（记录从未保存的字段，或记录措辞不同的标题和说明），且平台显示的与上次运行相同（或该项首次出现）时为 `backfill`；平台不显示且并未删除的说明不算不同（记录里的文字来自别处，例如内容页，予以保留），平台上次运行显示过、这次不再显示的说明则是 `changed` 的删除；日期或提交状态不同一律为 `changed`；平台显示的某字段读不到时为 `not_compared`；否则为 `unchanged`，其记录 ID 进入 `checked_ids`。解析器不认识某字段的内容时只损失该字段：它列在 `not_compared` 中，原始形式保存在快照的 `unparsed` 里，该项的其他字段和课程照常比对。记录指明的项若在完整的 API 列表中已不存在，且记录链接到该项页面或快照库以前列出过它，列为 `vanished`；单凭一个标识可能指的是别类项目。日期按时刻比较；`added` 和 `removed` 标出原本为空的一侧。

平台 HTML 在比对和写入报告前先转成纯文本：去掉标记、脚本、样式、嵌入对象，以及抓取脚本视为不可见、且无需浏览器即可判断的元素（`hidden`、`inert`、`aria-hidden="true"`、内联的 `display:none`、`visibility:hidden`、`opacity:0`、`font-size:0`、尺寸为零且 `overflow:hidden`）；保留标题、列表项、表格行、粗体和斜体标记、图片的替代文字，以及 `文字 (URL)` 形式的链接，并去掉凭据和追踪查询参数。不计算基于 class 的样式。说明在此基础上再解析实体、做 NFKC、去掉软连字符和零宽字符、去掉提取时加的标记（行首的标题符号、列表符号和编号、`*`、`|`）并删去全部空白后比较，所以换行、空格、块之间缺的空格、列表和表格排版以及标记都不算变化，而任何改动的词都算；摘录按同样方式定位差异。有变化的说明字段带两份全文和差异处的摘录；有变化的公告和课程内容文本在快照文件里。报告中不含原始 HTML、API JSON、凭据、成绩值或文件字节。

<a id="dev-note"></a>
## 开发备注

所有网络读写都通过注入的 HTTP 传输实现；页面回退读取 DSH 浏览器写出的抓取文件。离线测试用合成样例。启用日程前，另外用预览验证真实学生权限和页面渲染。
