import { useState, useEffect } from 'react'
import { workbenchNamespace } from './runtime'
import type { PreviewSource } from './preview'
type Service = { port: number; name: string; pinned: boolean; ipv6: boolean }
export function serviceKey(runner: string, source: PreviewSource) {
  return (
    'aiveos.preview.services.' +
    JSON.stringify([workbenchNamespace(), runner, source.cwd ? 'cwd' : 'chat', source.cwd || source.threadId || ''])
  )
}
function read(key: string): Service[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(value))
      return value
        .filter(
          (s) =>
            s &&
            Number.isInteger(s.port) &&
            s.port >= 1024 &&
            s.port <= 65535 &&
            typeof s.name === 'string' &&
            typeof s.pinned === 'boolean' &&
            typeof s.ipv6 === 'boolean',
        )
        .slice(0, 50)
  } catch {}
  return []
}
const changed = new EventTarget()
export function usePreviewServices(key: string) {
  const [list, setList] = useState(() => read(key))
  useEffect(() => {
    const update = () => setList(read(key))
    update()
    changed.addEventListener(key, update)
    window.addEventListener('storage', update)
    return () => {
      changed.removeEventListener(key, update)
      window.removeEventListener('storage', update)
    }
  }, [key])
  function save(port: number, patch: Partial<Omit<Service, 'port'>>) {
    const prior = list.find((s) => s.port === port)
    const entry = { port, name: '', pinned: false, ipv6: false, ...prior, ...patch }
    const next = [entry, ...list.filter((s) => s.port !== port)].filter((s) => s.name || s.pinned).slice(0, 50)
    setList(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
      changed.dispatchEvent(new Event(key))
    } catch {
      /* session only */
    }
  }
  return { list, save }
}
