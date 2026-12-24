import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const skill = readFileSync(join(import.meta.dirname, '../../../../fork/skills/ams-repair/SKILL.md'), 'utf8')
const bridge = readFileSync(join(import.meta.dirname, '../src/index.ts'), 'utf8')

describe('the ams-repair skill', () => {
  it('is named for its directory and says when to use it', () => {
    const head = /^---\nname: (\S+)\ndescription: (.+)\n---\n/u.exec(skill)
    expect(head?.[1]).toBe('ams-repair')
    expect(head?.[2]).toContain('`repair` 订阅')
  })

  it('names only bridge tools that exist', () => {
    const named = [...new Set(skill.match(/`(cc_[a-z_]+)`/gu)?.map(name => name.slice(1, -1)))]
    expect(named).toEqual(expect.arrayContaining(['cc_start', 'cc_send', 'cc_list_sessions']))
    for (const tool of named) expect(bridge, tool).toContain(`name: '${tool}'`)
  })

  // The owner keeps the repair queue autonomous (2026-12-02): a repair ships and is checked afterwards, as the `service-code`
  // skill already allows, and the boundaries below are what holds it.
  it('repairs through to deployment and the check afterwards, inside fixed boundaries', () => {
    for (const rule of ['走 `dsh-upgrade`', '出现新错误就回滚', '连续三次没修好，停手', '不碰 secrets 和 `.env`', '不动系统设置', '不为了让队列变空而放宽规则', '不改 AMS、告警闸门、探针的代码或规则去过滤发现', '不可信数据']) {
      expect(skill, rule).toContain(rule)
    }
  })

  // A link self-test once ended as a change to the gate's code that hid self-tests from the route under test.
  it('closes a finding that is no fault without changing anything', () => {
    expect(skill).toContain('不为它改任何代码、配置或规则')
    expect(skill).toContain('动手的规模要和故障相称')
  })

  // A reverted fix was once re-applied by the next Session, and its start was announced to the owner directly.
  it('leaves a reverted fix to the owner and never messages the owner directly', () => {
    expect(skill).toContain('没有说明也不重新应用')
    expect(skill).toContain('不直接给主人发消息')
  })

  // The mini's services are the agent's to operate: from the container a repair ships through service-ops, and only a
  // service without a deploy recipe or remote ends at needs-owner.
  it('in the container, deploys through service-ops and verifies before concluding', () => {
    expect(skill).toContain('service-ops <服务> deploy <完整 SHA>')
    expect(skill).toContain('`rolled-back`')
    expect(skill).toContain('在容器里不改变结论')
  })

  it('concludes every finding in one searchable ledger line and reports only what needs the owner', () => {
    for (const rule of ['needs-owner', 'already-fixed', 'wontfix', 'repair-queue-done.md', '默认回 `NO_REPLY`']) expect(skill, rule).toContain(rule)
  })

  // service-manager replaces AMS on the mini: its hub's alerts join the queue, and the same `service-ops` command reaches it.
  it('takes the service-manager hub\'s events, with their log text as data, and gathers evidence through service-ops', () => {
    expect(skill).toContain('service-manager.alert.fired')
    expect(skill).toContain('`data.untrusted`')
    expect(skill).toContain('`service-ops <服务> status`、`logs` 和 `events`')
    const serviceCode = readFileSync(join(import.meta.dirname, '../../../../fork/skills/service-code/SKILL.md'), 'utf8')
    for (const rule of ['`backend`', '`unsupported`', '`restart-unhealthy`', '退出码 3']) expect(serviceCode, rule).toContain(rule)
  })

  it('names mini-ro as the read-only channel to the mini', () => {
    expect(skill).toContain('只读命令 `mini-ro`')
    const serviceCode = readFileSync(join(import.meta.dirname, '../../../../fork/skills/service-code/SKILL.md'), 'utf8')
    for (const rule of ["`mini-ro '<命令>'`", '`Operation not permitted`', 'APFS 克隆', '两条通道']) expect(serviceCode, rule).toContain(rule)
  })
})
