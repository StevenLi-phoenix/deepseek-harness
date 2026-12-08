/**
 * The job browser's screenshot store: each Session sees only its own images, an identifier reads the same with or without
 * its `.png` suffix, each Session keeps its own sixteen newest images, and the oldest images of any Session go once the
 * total size passes its limit.
 */

import { describe, expect, it } from 'vitest'
import { JobSnapshots, MAX_SESSION_SNAPSHOTS, MAX_SNAPSHOT_BYTES } from '../src/job-snapshots.ts'

const MB = 1024 * 1024

describe('the job snapshot store', () => {
  it('shows an image only to the Session that stored it, until it is cleared', () => {
    const snapshots = new JobSnapshots()
    const image = Buffer.from('png')
    const id = snapshots.add('worker', image)
    expect(id).toMatch(/^job-snapshot:[\da-f-]+\.png$/u)
    expect(snapshots.get('worker', id)).toBe(image)
    expect(snapshots.get('other', id)).toBeUndefined()
    snapshots.clear()
    expect(snapshots.get('worker', id)).toBeUndefined()
  })

  it('reads an identifier without its .png suffix or with whitespace around it, as models write it', () => {
    const snapshots = new JobSnapshots()
    const image = Buffer.from('png')
    const id = snapshots.add('worker', image)
    expect(snapshots.get('worker', id.slice(0, -'.png'.length))).toBe(image)
    expect(snapshots.get('worker', ` ${id}\n`)).toBe(image)
    expect(snapshots.get('worker', id.replace('job-snapshot:', ''))).toBeUndefined()
    expect(snapshots.get('worker', '/tmp/page.png')).toBeUndefined()
  })

  it('keeps each Session\'s sixteen newest images, whatever other Sessions capture', () => {
    const snapshots = new JobSnapshots()
    const early = snapshots.add('lead', Buffer.from('lead'))
    const mine = snapshots.add('worker', Buffer.from('first'))
    const others = Array.from({ length: 40 }, (_, n) => snapshots.add(`lane-${String(n % 4)}`, Buffer.from([n])))
    expect(snapshots.get('worker', mine)?.toString()).toBe('first')
    // Each other lane kept its own newest sixteen of its ten.
    expect(others.every((id, n) => snapshots.get(`lane-${String(n % 4)}`, id) !== undefined)).toBe(true)
    const later = Array.from({ length: MAX_SESSION_SNAPSHOTS }, (_, n) => snapshots.add('worker', Buffer.from([n])))
    expect(snapshots.get('worker', mine)).toBeUndefined()
    expect(snapshots.get('lead', early)?.toString()).toBe('lead')
    expect(later.every(id => snapshots.get('worker', id) !== undefined)).toBe(true)
  })

  it('drops the oldest images of any Session past the total size', () => {
    const snapshots = new JobSnapshots()
    const first = snapshots.add('a', Buffer.alloc(30 * MB))
    const second = snapshots.add('b', Buffer.alloc(30 * MB))
    expect(MAX_SNAPSHOT_BYTES).toBe(64 * MB)
    const third = snapshots.add('c', Buffer.alloc(30 * MB))
    expect(snapshots.get('a', first)).toBeUndefined()
    expect(snapshots.get('b', second)?.length).toBe(30 * MB)
    expect(snapshots.get('c', third)?.length).toBe(30 * MB)
  })

  it('says why a read found nothing: not an identifier, dropped for room, or not this Session\'s', () => {
    const snapshots = new JobSnapshots()
    const first = snapshots.add('worker', Buffer.from('first'))
    for (let n = 0; n < MAX_SESSION_SNAPSHOTS; n++) snapshots.add('worker', Buffer.from([n]))
    expect(snapshots.get('worker', first)).toBeUndefined()
    expect(snapshots.miss('worker', first)).toBe('evicted')
    expect(snapshots.miss('worker', ` ${first.slice(0, -'.png'.length)} `)).toBe('evicted')
    // Another Session learns nothing about this one's images, evicted or not.
    expect(snapshots.miss('other', first)).toBe('unknown')
    expect(snapshots.miss('worker', 'job-snapshot:00000000-0000-4000-8000-000000000000.png')).toBe('unknown')
    expect(snapshots.miss('worker', '/tmp/page.png')).toBe('malformed')
    expect(snapshots.miss('worker', '')).toBe('malformed')
    snapshots.clear()
    expect(snapshots.miss('worker', first)).toBe('unknown')
  })

  it('remembers only its most recent evictions', () => {
    const snapshots = new JobSnapshots()
    const ids = Array.from({ length: 400 }, (_, n) => snapshots.add('worker', Buffer.from([n % 256])))
    // The oldest 384 were evicted; only the newest 256 of those are still named.
    expect(snapshots.miss('worker', ids[0] as string)).toBe('unknown')
    expect(snapshots.miss('worker', ids[383] as string)).toBe('evicted')
    expect(snapshots.miss('worker', ids[128] as string)).toBe('evicted')
    expect(snapshots.miss('worker', ids[127] as string)).toBe('unknown')
    expect(snapshots.get('worker', ids[399] as string)).toBeDefined()
  })

  it('refuses one image larger than 32 MB', () => {
    expect(() => new JobSnapshots().add('worker', Buffer.alloc(32 * MB + 1))).toThrow('The browser snapshot is too large; capture the viewport instead.')
  })
})
