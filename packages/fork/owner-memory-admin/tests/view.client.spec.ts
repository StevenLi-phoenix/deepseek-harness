import { CATEGORIES as SERVICE_CATEGORIES, GUARD_ROUTE as SERVICE_GUARD_ROUTE, MEMORY_ROUTE as SERVICE_MEMORY_ROUTE, PAGE_SIZE as SERVICE_PAGE_SIZE } from '@deepseek-ai/dsh-owner-memory/view'
import { describe, expect, it } from 'vitest'
import { CATEGORIES, GUARD_ROUTE, MEMORY_ROUTE, PAGE_SIZE } from '../src/view.ts'

describe('owner-memory-admin view constants', () => {
  it('equal the ones the service answers with', () => {
    expect(CATEGORIES).toEqual(SERVICE_CATEGORIES)
    expect(MEMORY_ROUTE).toBe(SERVICE_MEMORY_ROUTE)
    expect(GUARD_ROUTE).toBe(SERVICE_GUARD_ROUTE)
    expect(PAGE_SIZE).toBe(SERVICE_PAGE_SIZE)
  })
})
