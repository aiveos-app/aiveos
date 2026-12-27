import { beforeEach, expect, it } from 'vitest'
import {
  applyLocalClearAllUnread,
  clearManuallyMarkedUnread,
  clearSessionUnreadStores,
  isManuallyMarkedUnread,
  isSessionUnread,
  receiveSessionUnread,
  receiveSessionUnreadSnapshot,
} from './sessionUnread'

beforeEach(clearSessionUnreadStores)

it('tracks unread state per runner scope and supports scoped clearAll', () => {
  receiveSessionUnreadSnapshot('runner-a', ['s1', 's2'])
  receiveSessionUnread('runner-b', 's1', true, { fromServer: true })

  expect(isSessionUnread('runner-a', 's1')).toBe(true)
  expect(isSessionUnread('runner-a', 's2')).toBe(true)
  expect(isSessionUnread('runner-b', 's1')).toBe(true)

  applyLocalClearAllUnread('runner-a', ['s1'])
  expect(isSessionUnread('runner-a', 's1')).toBe(false)
  expect(isSessionUnread('runner-a', 's2')).toBe(true)
  expect(isSessionUnread('runner-b', 's1')).toBe(true)

  applyLocalClearAllUnread('runner-a')
  expect(isSessionUnread('runner-a', 's2')).toBe(false)
  expect(isSessionUnread('runner-b', 's1')).toBe(true)
})

it('remembers manual mark-unread flags until cleared or marked read', () => {
  receiveSessionUnread('runner-a', 's1', true, { manual: true })
  expect(isSessionUnread('runner-a', 's1')).toBe(true)
  expect(isManuallyMarkedUnread('runner-a', 's1')).toBe(true)

  clearManuallyMarkedUnread('runner-a', 's1')
  expect(isManuallyMarkedUnread('runner-a', 's1')).toBe(false)
  expect(isSessionUnread('runner-a', 's1')).toBe(true)

  receiveSessionUnread('runner-a', 's1', true, { manual: true })
  receiveSessionUnread('runner-a', 's1', false, { fromServer: true })
  expect(isSessionUnread('runner-a', 's1')).toBe(false)
  expect(isManuallyMarkedUnread('runner-a', 's1')).toBe(false)
})
