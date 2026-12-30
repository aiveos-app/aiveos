import { SessionPalette } from '../SessionColors'
import { X } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import type {
  MemoTarget,
  MemoTargetSnapshot,
  SessionFavorite,
  SessionFavoriteInput,
  SessionSummary,
} from '@aiveos/protocol'
import { ApiError, getRunnerApi } from '../../lib/api'
import { useWorkbenchStore } from '../../lib/workbench'
import { workbenchNamespace } from '../../lib/runtime'
import { useSessionFavorites } from '../../lib/sessionFavorites'
import { notifySessionMutated, onSessionMutated, onSessionRenamed, type SessionMutation } from '../../lib/sessionLists'
import { useSessionUnread } from '../../lib/sessionUnread'
import { useRunnerId, RunnerScopeContext } from '../../lib/runnerScope'
import { useRenameWorkbenchSession } from '../../lib/workbenchRunners'
import { getRunnerSocket } from '../../lib/ws'
import SessionActions from '../SessionActions'
import { SheetPresentation } from '../Sheet'
import WorkbenchContextMenu, { MENU_ITEM } from './WorkbenchContextMenu'

interface SessionTarget {
  scope: string
  session: SessionSummary
}

type ActionMode = 'menu' | 'rename' | 'confirmDelete'

interface Actions {
  favorites: SessionTarget[]
  canSplit: boolean
  container: HTMLElement | null
  isOnline: (scope: string) => boolean
  open: (target: SessionTarget, mode?: ActionMode) => void
  split: (session: SessionSummary, scope: string) => void
  reveal: (session: SessionSummary, scope: string) => void
  memoList?: { target: MemoTarget; snapshot: MemoTargetSnapshot; seq: number }
  revealMemos: (target: MemoTarget, snapshot: MemoTargetSnapshot) => void
  toggleFavorite: (target: SessionTarget) => void
  save: (target: SessionTarget, change: NonNullable<SessionMutation>) => void
}

const DesktopActionsContext = createContext<Actions | null>(null)

export function useDesktopSessionActions() {
  const actions = useContext(DesktopActionsContext)
  if (!actions) throw new Error('Desktop session actions are unavailable')
  return actions
}

function readFavorites(key: string): SessionTarget[] {
  try {
    const entries = JSON.parse(localStorage.getItem(key) ?? '[]') as SessionTarget[]
    return Array.isArray(entries)
      ? entries
          .filter(({ scope, session }) => typeof scope === 'string' && typeof session?.id === 'string')
          .map(({ scope, session }) => ({ scope, session: { ...session, status: 'idle' } }))
      : []
  } catch {
    return []
  }
}

function toSessionSummary(fav: SessionFavorite): SessionSummary {
  return {
    id: fav.id,
    provider: fav.provider,
    title: fav.title,
    preview: '',
    cwd: fav.cwd ?? '',
    model: fav.model,
    status: 'idle',
    createdAt: fav.createdAt,
    updatedAt: fav.updatedAt,
    needsAttention: false,
  }
}

function toFavoriteInput(session: SessionSummary): SessionFavoriteInput {
  return {
    provider: session.provider,
    title: session.title,
    ...(session.cwd ? { cwd: session.cwd } : {}),
    ...(session.model ? { model: session.model } : {}),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  }
}

function readMigratedScopes(key: string): Set<string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown
    return Array.isArray(parsed) ? new Set(parsed.filter((s): s is string => typeof s === 'string')) : new Set()
  } catch {
    return new Set()
  }
}

function markScopeMigrated(key: string, scope: string) {
  try {
    const set = readMigratedScopes(key)
    set.add(scope)
    localStorage.setItem(key, JSON.stringify([...set]))
  } catch {
    // ignore storage errors
  }
}

export function DesktopSessionActionsProvider({
  canSplit,
  container,
  isOnline,
  split,
  reveal,
  onDeleted,
  children,
}: Pick<Actions, 'canSplit' | 'container' | 'isOnline' | 'split' | 'reveal'> & {
  onDeleted?: (session: SessionSummary, scope: string) => void
  children: ReactNode
}) {
  const ns = workbenchNamespace()
  const storageKey = 'aiveos.workbench.favorites.v1.' + ns
  const migratedKey = 'aiveos.workbench.favorites.migrated.v1.' + ns
  const [localFavorites, setLocalFavorites] = useState(() => readFavorites(storageKey))
  const loadedKeyRef = useRef(storageKey)
  const [liveOverrides, setLiveOverrides] = useState<Map<string, Partial<SessionSummary>>>(() => new Map())
  const [selected, setSelected] = useState<{ target: SessionTarget; mode: ActionMode }>()
  const [error, setError] = useState<string>()
  const pending = useRef(new Set<string>())
  const rename = useRenameWorkbenchSession()
  const setSidebarTab = useWorkbenchStore((s) => s.setSidebarTab)
  const [memoList, setMemoList] = useState<Actions['memoList']>()
  const revealMemos = useCallback(
    (target: MemoTarget, snapshot: MemoTargetSnapshot) => {
      setMemoList((prev) => ({ target, snapshot, seq: (prev?.seq ?? 0) + 1 }))
      setSidebarTab('memos')
    },
    [setSidebarTab],
  )

  const serverSaved = useSessionFavorites((s) => s.saved)
  const serverSupported = useSessionFavorites((s) => s.supported)
  const serverPending = useSessionFavorites((s) => s.pending)
  const favoriteError = useSessionFavorites((s) => s.error)

  // Re-read localStorage when namespace changes instead of overwriting the new key with stale state.
  useEffect(() => {
    if (loadedKeyRef.current === storageKey) return
    loadedKeyRef.current = storageKey
    setLocalFavorites(readFavorites(storageKey))
  }, [storageKey])

  // One-time migration: push any legacy browser-only favorites up to Runners that now support server persistence.
  useEffect(() => {
    const migrated = readMigratedScopes(migratedKey)
    for (const scope of serverSupported) {
      if (migrated.has(scope)) continue
      markScopeMigrated(migratedKey, scope)
      const existingIds = new Set((serverSaved.get(scope) ?? []).map((f) => f.id))
      const legacy = localFavorites.filter((item) => item.scope === scope && !existingIds.has(item.session.id))
      for (const item of legacy) {
        void getRunnerSocket(scope).setSessionFavorite(item.session.id, toFavoriteInput(item.session))
      }
    }
  }, [localFavorites, migratedKey, serverSaved, serverSupported])

  const favorites = useMemo<SessionTarget[]>(() => {
    const byKey = new Map<string, { target: SessionTarget; order: number }>()
    let fallbackOrder = 0
    for (const scope of serverSupported) {
      for (const fav of serverSaved.get(scope) ?? []) {
        const key = JSON.stringify([scope, fav.id])
        const patch = liveOverrides.get(key)
        byKey.set(key, {
          target: { scope, session: { ...toSessionSummary(fav), ...patch } },
          order: fav.favoritedAt,
        })
      }
    }
    for (const item of localFavorites) {
      if (serverSupported.has(item.scope)) continue
      const key = JSON.stringify([item.scope, item.session.id])
      if (byKey.has(key)) continue
      const patch = liveOverrides.get(key)
      byKey.set(key, {
        target: { scope: item.scope, session: { ...item.session, ...patch } },
        order: fallbackOrder--,
      })
    }
    for (const [key, fav] of serverPending) {
      if (fav === null) {
        byKey.delete(key)
      } else {
        const [scope] = JSON.parse(key) as [string, string]
        const patch = liveOverrides.get(key)
        byKey.set(key, {
          target: { scope, session: { ...toSessionSummary(fav), ...patch } },
          order: fav.favoritedAt,
        })
      }
    }
    return [...byKey.values()].sort((a, b) => b.order - a.order).map((v) => v.target)
  }, [liveOverrides, localFavorites, serverPending, serverSaved, serverSupported])

  const favoriteScopes = JSON.stringify([...new Set(favorites.map(({ scope }) => scope))].sort())

  // Mirror unified favorites into localStorage as an offline cache, only when storageKey matches loaded state.
  useEffect(() => {
    if (loadedKeyRef.current !== storageKey) return
    try {
      localStorage.setItem(storageKey, JSON.stringify(favorites))
    } catch {
      // Favorites are still available for this visit when browser storage is unavailable.
    }
  }, [favorites, storageKey])

  useEffect(() => {
    const unsubscribe = (JSON.parse(favoriteScopes) as string[]).flatMap((scope) => {
      const update = (id: string, change: Partial<SessionSummary> | null) => {
        const key = JSON.stringify([scope, id])
        if (change === null) {
          setLocalFavorites((current) => current.filter((item) => !(item.scope === scope && item.session.id === id)))
          setLiveOverrides((current) => {
            if (!current.has(key)) return current
            const next = new Map(current)
            next.delete(key)
            return next
          })
          return
        }
        setLocalFavorites((current) =>
          current.map((item) =>
            item.scope === scope && item.session.id === id
              ? { ...item, session: { ...item.session, ...change } }
              : item,
          ),
        )
        setLiveOverrides((current) => new Map(current).set(key, { ...current.get(key), ...change }))
      }
      return [
        onSessionRenamed(scope, (id, title) => update(id, { title })),
        onSessionMutated(scope, (session, change) => update(session.id, change)),
        getRunnerSocket(scope).onEvent((event) => {
          if (event.kind === 'session.status') update(event.threadId, { status: event.status })
          if (event.kind === 'conversation.agentChanged')
            update(event.threadId, { provider: event.to.provider, model: event.to.model, updatedAt: event.at })
        }),
      ]
    })
    return () => {
      for (const stop of unsubscribe) stop()
    }
  }, [favoriteScopes])

  const toggleFavorite = useCallback(
    ({ scope, session }: SessionTarget) => {
      const isFav = favorites.some((item) => item.scope === scope && item.session.id === session.id)
      if (serverSupported.has(scope)) {
        void getRunnerSocket(scope).setSessionFavorite(session.id, isFav ? null : toFavoriteInput(session))
      }
      setLocalFavorites((current) => {
        const existing = current.find((item) => item.scope === scope && item.session.id === session.id)
        if (isFav) return existing ? current.filter((item) => item !== existing) : current
        if (existing) return current
        return [{ scope, session: { ...session, preview: '' } }, ...current]
      })
    },
    [favorites, serverSupported],
  )

  const open = useCallback((target: SessionTarget, mode: ActionMode = 'menu') => {
    if (!pending.current.has(JSON.stringify([target.scope, target.session.id]))) setSelected({ target, mode })
  }, [])

  const mutate = useCallback(
    async ({ scope, session }: SessionTarget, change: SessionMutation) => {
      const key = JSON.stringify([scope, session.id])
      if (pending.current.has(key)) return
      pending.current.add(key)
      const api = getRunnerApi(scope)
      try {
        if (change === null) {
          await api.deleteSession(session.id).catch((err) => {
            if (!(err instanceof ApiError && err.status === 404)) throw err
          })
          onDeleted?.(session, scope)
        } else if ('pinned' in change) {
          await api.pinSession(session.id, change.pinned)
        } else {
          await api.archiveSession(session.id, change.archived)
        }
        notifySessionMutated(scope, session, change)
      } finally {
        pending.current.delete(key)
      }
    },
    [onDeleted],
  )

  const save = useCallback(
    (target: SessionTarget, change: NonNullable<SessionMutation>) => {
      setError(undefined)
      void mutate(target, change).catch((err: Error) => setError(err.message))
    },
    [mutate],
  )

  const actions = useMemo(
    () => ({
      favorites,
      canSplit,
      container,
      isOnline,
      open,
      split,
      reveal,
      memoList,
      revealMemos,
      toggleFavorite,
      save,
    }),
    [favorites, canSplit, container, isOnline, open, split, reveal, memoList, revealMemos, toggleFavorite, save],
  )
  const target = selected?.target
  return (
    <SheetPresentation centered container={container}>
      <DesktopActionsContext.Provider value={actions}>
        {children}
        {(error || favoriteError) && (
          <div
            role="alert"
            className="fixed bottom-10 left-1/2 z-30 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-md border border-destructive/30 bg-popover px-3 py-2 text-xs text-destructive shadow-md"
          >
            <span>{error ?? favoriteError}</span>
            <button
              type="button"
              aria-label="关闭错误提示"
              onClick={() => {
                setError(undefined)
                useSessionFavorites.setState({ error: undefined })
              }}
            >
              <X className="size-4" />
            </button>
          </div>
        )}
        {selected && target && (
          <RunnerScopeContext.Provider value={target.scope}>
            <SessionActions
              session={target.session}
              initialMode={selected.mode}
              onClose={() => setSelected(undefined)}
              onRename={async (name) => {
                await rename(target.scope, target.session.id, name)
                setSelected(undefined)
              }}
              onDelete={async () => {
                await mutate(target, null)
                setSelected(undefined)
              }}
              onArchived={(archived) => {
                notifySessionMutated(target.scope, target.session, { archived })
                setSelected(undefined)
              }}
              onPinned={(pinned) => {
                notifySessionMutated(target.scope, target.session, { pinned })
                setSelected(undefined)
              }}
            />
          </RunnerScopeContext.Provider>
        )}
      </DesktopActionsContext.Provider>
    </SheetPresentation>
  )
}

export function DesktopSessionMenu({
  scope: runner,
  session,
  showReveal,
  trigger,
}: {
  scope?: string
  session: SessionSummary
  showReveal?: boolean
  trigger: ReactElement
}) {
  const currentScope = useRunnerId()
  const scope = runner ?? currentScope
  const actions = useDesktopSessionActions()
  const online = actions.isOnline(scope)
  const target = { scope, session }
  const favored = actions.favorites.some((item) => item.scope === scope && item.session.id === session.id)
  const unread = useSessionUnread(scope, session.id)
  return (
    <WorkbenchContextMenu label="会话操作" trigger={trigger} container={actions.container}>
      <ContextMenu.Item
        className={MENU_ITEM}
        disabled={!actions.canSplit}
        onSelect={() => actions.split(session, scope)}
      >
        分屏打开
      </ContextMenu.Item>
      {showReveal && (
        <ContextMenu.Item className={MENU_ITEM} onSelect={() => actions.reveal(session, scope)}>
          在左侧定位会话
        </ContextMenu.Item>
      )}
      <ContextMenu.Item
        className={MENU_ITEM}
        disabled={!online}
        onSelect={() => void getRunnerSocket(scope).setSessionUnread(session.id, !unread, { manual: !unread })}
      >
        {unread ? '标为已读' : '标为未读'}
      </ContextMenu.Item>
      <ContextMenu.Separator className="my-1 h-px bg-border" />
      <SessionPalette id={session.id} scope={scope} disabled={!online} />
      <ContextMenu.Separator className="my-1 h-px bg-border" />
      <ContextMenu.Item className={MENU_ITEM} disabled={!online} onSelect={() => actions.open(target, 'rename')}>
        重命名
      </ContextMenu.Item>
      <ContextMenu.Item className={MENU_ITEM} onSelect={() => actions.toggleFavorite(target)}>
        {favored ? '取消收藏' : '收藏'}
      </ContextMenu.Item>
      <ContextMenu.Item
        className={MENU_ITEM}
        onSelect={() =>
          actions.revealMemos(
            { type: 'session', runnerId: scope, sessionId: session.id },
            {
              sessionTitle: session.title || '未命名会话',
              projectPath: session.cwd || undefined,
              projectName: session.cwd ? session.cwd.split(/[\\/]/).filter(Boolean).pop() : undefined,
            },
          )
        }
      >
        备忘录
      </ContextMenu.Item>
      <ContextMenu.Item
        className={MENU_ITEM}
        disabled={!online}
        onSelect={() => actions.save(target, { pinned: !session.pinned })}
      >
        {session.pinned ? '取消置顶' : '置顶'}
      </ContextMenu.Item>
      <ContextMenu.Item
        className={MENU_ITEM}
        disabled={!online}
        onSelect={() => actions.save(target, { archived: !session.archived })}
      >
        {session.archived ? '取消归档' : '归档'}
      </ContextMenu.Item>
      {session.canDelete !== false && (
        <ContextMenu.Item
          className={MENU_ITEM + ' text-destructive'}
          disabled={!online}
          onSelect={() => actions.open(target, 'confirmDelete')}
        >
          删除会话
        </ContextMenu.Item>
      )}
    </WorkbenchContextMenu>
  )
}
