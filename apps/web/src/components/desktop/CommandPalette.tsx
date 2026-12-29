import { useEffect, useMemo, useState } from 'react'
import {
  Columns2,
  FileCode2,
  FolderOpen,
  GitBranch,
  MessageSquare,
  PanelLeft,
  PanelRight,
  Plus,
  Settings,
  StickyNote,
  Terminal,
} from 'lucide-react'
import { deriveMemoTitle, type FileFindEntry, type MemoItem, type RunnerInfo } from '@aiveos/protocol'
import { chatTabId, useWorkbenchStore } from '../../lib/workbench'
import { api, getRunnerApi } from '../../lib/api'
import { useMemoStore } from '../../lib/memos'
import { SessionMark } from '../SessionColors'
import { useRunnerId } from '../../lib/runnerScope'
import type { WorkbenchSession } from '../../lib/workbenchRunners'
import ProviderIcon from '../ProviderIcon'
import CommandPaletteDialog, { type CommandItem } from './CommandPaletteDialog'

export default function CommandPalette({
  sessions,
  sessionsLoading,
  sessionsError,
  runners,
  runnerId,
  terminalCwd,
  diffRunnerId,
  diffRoot,
  onSelectSession,
  onCreateSession,
  onFocusComposer,
  mod,
  container,
}: {
  sessions: WorkbenchSession[]
  sessionsLoading: boolean
  sessionsError: boolean
  runners?: RunnerInfo[]
  runnerId?: string
  terminalCwd?: string
  diffRunnerId?: string
  diffRoot: string
  onSelectSession: (session: WorkbenchSession) => void
  onCreateSession?: () => void
  onFocusComposer?: () => void
  mod: string
  container?: HTMLElement | null
}) {
  const open = useWorkbenchStore((s) => s.commandPaletteOpen)
  const setOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen)
  const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar)
  const setSidebarTab = useWorkbenchStore((s) => s.setSidebarTab)
  const toggleTerminal = useWorkbenchStore((s) => s.toggleTerminal)
  const addTerminal = useWorkbenchStore((s) => s.addTerminal)
  const toggleSplit = useWorkbenchStore((s) => s.toggleSplit)
  const toggleInspector = useWorkbenchStore((s) => s.toggleInspector)
  const openFileTab = useWorkbenchStore((s) => s.openFileTab)
  const openPreviewTab = useWorkbenchStore((s) => s.openPreviewTab)
  const openDiffTab = useWorkbenchStore((s) => s.openDiffTab)
  const openMemoTab = useWorkbenchStore((s) => s.openMemoTab)
  const openSettingsTab = useWorkbenchStore((s) => s.openSettingsTab)

  const [query, setQuery] = useState('')
  const [remote, setRemote] = useState<{ query: string; sessions: WorkbenchSession[]; error?: boolean } | null>(null)
  const [fileMatches, setFileMatches] = useState<{ query: string; files: FileFindEntry[] } | null>(null)
  const [memoMatches, setMemoMatches] = useState<{ query: string; memos: MemoItem[] } | null>(null)
  const needle = query.trim().toLocaleLowerCase()
  const scope = useRunnerId()
  const unified = Boolean(runners)
  const sources = JSON.stringify(
    runners ? runners.filter((runner) => runner.online).map((runner) => runner.id) : [scope],
  )

  useEffect(() => {
    if (!open || !needle) return
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      const ids = JSON.parse(sources) as string[]
      const results = new Map<string, WorkbenchSession[]>()
      let failures = 0
      const publish = () => {
        if (!controller.signal.aborted)
          setRemote({
            query: needle,
            sessions: ids.flatMap((id) => results.get(id) ?? []),
            error: ids.length > 0 && failures === ids.length,
          })
      }
      if (!ids.length) publish()
      for (const id of ids) {
        void getRunnerApi(id)
          .sessions({ provider: 'all', search: needle, limit: 30 }, controller.signal)
          .then(({ data }) =>
            results.set(
              id,
              data.map((session) => ({ ...session, runnerId: unified ? id : undefined })),
            ),
          )
          .catch(() => {
            failures++
          })
          .finally(publish)
      }
    }, 250)
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [open, needle, sources, unified])

  useEffect(() => {
    if (!open || !needle || !diffRoot) {
      setFileMatches(null)
      return
    }
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      void getRunnerApi(diffRunnerId ?? scope)
        .findFiles(diffRoot, needle, 12, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) setFileMatches({ query: needle, files: res.data })
        })
        .catch(() => {
          if (!controller.signal.aborted) setFileMatches({ query: needle, files: [] })
        })
    }, 200)
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [open, needle, diffRoot, diffRunnerId, scope])

  useEffect(() => {
    if (!open || !needle) {
      setMemoMatches(null)
      return
    }
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      void api
        .memos({ q: needle, limit: 10 }, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) setMemoMatches({ query: needle, memos: res.data })
        })
        .catch(() => {
          if (!controller.signal.aborted) setMemoMatches({ query: needle, memos: [] })
        })
    }, 200)
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [open, needle])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setRemote(null)
    setFileMatches(null)
    setMemoMatches(null)
  }, [open])

  const items = useMemo<CommandItem[]>(() => {
    const actions: CommandItem[] = [
      {
        id: 'cmd:toggle-sidebar',
        label: '切换左侧边栏',
        shortcut: mod + 'B',
        icon: <PanelLeft className="size-4 text-muted-foreground" strokeWidth={1.5} />,
        run: () => toggleSidebar(),
      },
      {
        id: 'cmd:files',
        label: '浏览工作区文件',
        icon: <FolderOpen className="size-4 text-muted-foreground" strokeWidth={1.5} />,
        run: () => setSidebarTab('files'),
      },
      {
        id: 'cmd:memos',
        label: '打开总备忘录',
        icon: <StickyNote className="size-4 text-amber-300" strokeWidth={1.6} />,
        run: () => setSidebarTab('memos'),
      },
      {
        id: 'cmd:new-memo',
        label: '新建备忘录',
        icon: <Plus className="size-4 text-amber-300" strokeWidth={1.7} />,
        run: () =>
          useMemoStore.getState().openCreateSheet({
            target: diffRoot
              ? { type: 'project', runnerId: diffRunnerId ?? scope, projectPath: diffRoot }
              : { type: 'runner', runnerId: runnerId ?? scope },
            targetSnapshot: diffRoot
              ? { projectPath: diffRoot, projectName: diffRoot.split(/[\\/]/).filter(Boolean).pop() }
              : undefined,
          }),
      },
      {
        id: 'cmd:toggle-terminal',
        label: '展开 / 收起终端',
        shortcut: mod + 'J',
        icon: <Terminal className="size-4 text-muted-foreground" strokeWidth={1.5} />,
        run: () => toggleTerminal(),
      },
      {
        id: 'cmd:new-terminal',
        label: '新建终端标签',
        icon: <Terminal className="size-4 text-muted-foreground" strokeWidth={1.5} />,
        run: () => addTerminal(terminalCwd, undefined, runnerId),
      },
      {
        id: 'cmd:toggle-split',
        label: '增加分屏',
        shortcut: mod + '\\',
        icon: <Columns2 className="size-4 text-muted-foreground" strokeWidth={1.5} />,
        run: () => toggleSplit(),
      },
      {
        id: 'cmd:toggle-inspector',
        label: '切换右侧检查器',
        shortcut: mod + 'I',
        icon: <PanelRight className="size-4 text-muted-foreground" strokeWidth={1.5} />,
        run: () => toggleInspector(),
      },
      {
        id: 'cmd:preview',
        label: '应用预览 · 开发服务端口',
        icon: <PanelRight className="size-4" />,
        run: () => openPreviewTab({ runnerId: diffRunnerId, cwd: diffRoot }, { inSecondary: true }),
      },
      ...(diffRoot
        ? [
            {
              id: 'cmd:diff',
              label: '查看工作区改动 (Git Diff)',
              icon: <GitBranch className="size-4 text-muted-foreground" strokeWidth={1.5} />,
              run: () => {
                setSidebarTab('git')
                openDiffTab(
                  { path: diffRoot, directory: true, runnerId: diffRunnerId, git: { repo: diffRoot } },
                  { inSecondary: true },
                )
              },
            },
          ]
        : []),
      {
        id: 'cmd:settings',
        label: '打开设置',
        icon: <Settings className="size-4 text-muted-foreground" strokeWidth={1.5} />,
        run: () => openSettingsTab(runnerId),
      },
    ]

    if (onCreateSession)
      actions.unshift({
        id: 'cmd:new-session',
        label: '新建会话',
        icon: <Plus className="size-4" />,
        run: onCreateSession,
      })
    if (onFocusComposer)
      actions.unshift({
        id: 'cmd:focus-chat',
        label: '聚焦会话输入框',
        shortcut: mod + 'Shift+L',
        icon: <MessageSquare className="size-4" />,
        run: onFocusComposer,
      })

    const sessionKey = (session: WorkbenchSession) => chatTabId(session.id, session.runnerId)
    const recentIds = new Set(sessions.map(sessionKey))
    const found =
      remote?.query === needle ? remote.sessions.filter((session) => !recentIds.has(sessionKey(session))) : []
    const sessionItems: CommandItem[] = [...sessions, ...found].map((session) => ({
      id: sessionKey(session),
      label: session.title || '未命名会话',
      hint: runners?.find((runner) => runner.id === session.runnerId)?.name ?? session.provider,
      icon: (
        <>
          <SessionMark id={session.id} scope={session.runnerId} />
          <ProviderIcon provider={session.provider} />
        </>
      ),
      run: () => onSelectSession(session),
    }))

    const fileItems: CommandItem[] =
      fileMatches?.query === needle
        ? fileMatches.files.map((entry) => ({
            id: `file:${entry.path}`,
            label: entry.name,
            hint: entry.relativePath,
            icon: <FileCode2 className="size-4 text-muted-foreground" strokeWidth={1.5} />,
            run: () => openFileTab({ path: entry.path, title: entry.name, runnerId: diffRunnerId }),
          }))
        : []

    const memoItems: CommandItem[] =
      memoMatches?.query === needle
        ? memoMatches.memos.map((entry) => {
            const title = deriveMemoTitle(entry.content, entry.title)
            return {
              id: `memo:${entry.id}`,
              label: title,
              hint: entry.tags.length ? `备忘 · ${entry.tags.map((t) => `#${t}`).join(' ')}` : '备忘录',
              icon: <StickyNote className="size-4 text-amber-300" strokeWidth={1.6} />,
              run: () => openMemoTab({ memoId: entry.id, title }),
            }
          })
        : []

    const all = [...sessionItems, ...memoItems, ...fileItems, ...actions]
    if (!needle) return [...actions.slice(0, 4), ...sessionItems.slice(0, 6), ...actions.slice(4)]
    return all
      .filter(
        (item) => item.label.toLocaleLowerCase().includes(needle) || item.hint?.toLocaleLowerCase().includes(needle),
      )
      .slice(0, 30)
  }, [
    sessions,
    needle,
    remote,
    fileMatches,
    memoMatches,
    mod,
    toggleSidebar,
    setSidebarTab,
    toggleTerminal,
    addTerminal,
    toggleSplit,
    toggleInspector,
    openFileTab,
    openDiffTab,
    openMemoTab,
    openPreviewTab,
    diffRoot,
    diffRunnerId,
    openSettingsTab,
    onSelectSession,
    onCreateSession,
    onFocusComposer,
    runners,
    runnerId,
    scope,
    terminalCwd,
  ])

  const searching = needle && remote?.query !== needle
  const resultError = needle ? remote?.query === needle && remote.error : sessionsError
  const loading = searching || (!needle && sessionsLoading)

  return (
    <CommandPaletteDialog
      open={open}
      setOpen={setOpen}
      query={query}
      onQueryChange={setQuery}
      items={items}
      loading={loading}
      resultError={resultError}
      container={container}
    />
  )
}
