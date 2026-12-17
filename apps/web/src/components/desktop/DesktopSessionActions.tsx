import { SessionPalette } from '../SessionColors'
import { X } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import type { SessionSummary } from '@aiveos/protocol'
import { ApiError, getRunnerApi } from '../../lib/api'
import { workbenchNamespace } from '../../lib/runtime'
import { notifySessionMutated, onSessionMutated, onSessionRenamed, type SessionMutation } from '../../lib/sessionLists'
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

export function DesktopSessionActionsProvider({
  canSplit,
  container,
  isOnline,
  split,
  reveal,
  children,
}: Pick<Actions, 'canSplit' | 'container' | 'isOnline' | 'split' | 'reveal'> & { children: ReactNode }) {
  const storageKey = 'aiveos.workbench.favorites.v1.' + workbenchNamespace()
  const [favorites, setFavorites] = useState(() => readFavorites(storageKey))
  const [selected, setSelected] = useState<{ target: SessionTarget; mode: ActionMode }>()
  const [error, setError] = useState<string>()
  const pending = useRef(new Set<string>())
  const rename = useRenameWorkbenchSession()
  const favoriteScopes = JSON.stringify([...new Set(favorites.map(({ scope }) => scope))].sort())

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(favorites))
    } catch {
      // Favorites are still available for this visit when browser storage is unavailable.
    }
  }, [favorites, storageKey])

  useEffect(() => {
    const unsubscribe = (JSON.parse(favoriteScopes) as string[]).flatMap((scope) => {
      const update = (id: string, change: Partial<SessionSummary> | null) => {
        setFavorites((current) => {
          const entry = current.find((item) => item.scope === scope && item.session.id === id)
          if (!entry) return current
          if (change === null) return current.filter((item) => item !== entry)
          return current.map((item) => (item === entry ? { ...entry, session: { ...entry.session, ...change } } : item))
        })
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

  const toggleFavorite = useCallback(({ scope, session }: SessionTarget) => {
    setFavorites((current) => {
      const existing = current.find((item) => item.scope === scope && item.session.id === session.id)
      if (existing) return current.filter((item) => item !== existing)
      return [{ scope, session: { ...session, preview: '' } }, ...current]
    })
  }, [])

  const open = useCallback((target: SessionTarget, mode: ActionMode = 'menu') => {
    if (!pending.current.has(JSON.stringify([target.scope, target.session.id]))) setSelected({ target, mode })
  }, [])

  const mutate = useCallback(async ({ scope, session }: SessionTarget, change: SessionMutation) => {
    const key = JSON.stringify([scope, session.id])
    if (pending.current.has(key)) return
    pending.current.add(key)
    const api = getRunnerApi(scope)
    try {
      if (change === null) {
        await api.deleteSession(session.id).catch((err) => {
          if (!(err instanceof ApiError && err.status === 404)) throw err
        })
      } else if ('pinned' in change) {
        await api.pinSession(session.id, change.pinned)
      } else {
        await api.archiveSession(session.id, change.archived)
      }
      notifySessionMutated(scope, session, change)
    } finally {
      pending.current.delete(key)
    }
  }, [])

  const save = useCallback(
    (target: SessionTarget, change: NonNullable<SessionMutation>) => {
      setError(undefined)
      void mutate(target, change).catch((err: Error) => setError(err.message))
    },
    [mutate],
  )

  const actions = useMemo(
    () => ({ favorites, canSplit, container, isOnline, open, split, reveal, toggleFavorite, save }),
    [favorites, canSplit, container, isOnline, open, split, reveal, toggleFavorite, save],
  )
  const target = selected?.target
  return (
    <SheetPresentation centered container={container}>
      <DesktopActionsContext.Provider value={actions}>
        {children}
        {error && (
          <div
            role="alert"
            className="fixed bottom-10 left-1/2 z-30 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-md border border-destructive/30 bg-popover px-3 py-2 text-xs text-destructive shadow-md"
          >
            <span>{error}</span>
            <button type="button" aria-label="关闭错误提示" onClick={() => setError(undefined)}>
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
