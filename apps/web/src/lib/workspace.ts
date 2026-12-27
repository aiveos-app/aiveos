import { createStore, useStore } from 'zustand'
import type { Project, ProjectName } from '@aiveos/protocol'
import { getRunnerApi } from './api'
import { runnerStorageKey } from './runner'
import { useRunnerId } from './runnerScope'
import { registerLogoutCleanup } from './runtime'
import { filePathKey } from './fileLink'

function comparablePath(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!normalized && value.startsWith('/')) return '/'
  // The UI may run on a phone while the server runs on Windows. Comparing
  // case-insensitively keeps a persisted Windows path valid across reloads.
  return normalized.toLocaleLowerCase('en-US')
}

export function isPathInside(candidate: string, root: string): boolean {
  const child = comparablePath(candidate)
  const parent = comparablePath(root)
  if (!child || !parent) return false
  if (child === parent) return true
  if (parent === '/') return child.startsWith('/')
  return child.startsWith(`${parent}/`)
}

export function workspaceRootFor(projects: Project[], candidate: string): Project | undefined {
  return projects
    .filter((project) => isPathInside(candidate, project.path))
    .sort((a, b) => comparablePath(b.path).length - comparablePath(a.path).length)[0]
}

export function parentPath(value: string): string {
  const uncRoot = /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+[\\/]*$/.test(value)
  if (uncRoot) return value
  const trimmed = value.replace(/[\\/]+$/, '')
  const separator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (separator < 0) return value
  if (separator === 0) return trimmed.slice(0, 1)
  // Preserve the separator in a Windows drive root (`D:\\`).
  if (separator === 2 && /^[a-z]:/i.test(trimmed)) return trimmed.slice(0, 3)
  return trimmed.slice(0, separator)
}

export function chooseDefaultCwd(
  projects: Project[],
  preferred: string,
  configured = '',
  mountedAccess = false,
): string {
  if (preferred && (mountedAccess || workspaceRootFor(projects, preferred))) return preferred
  if (configured && (mountedAccess || workspaceRootFor(projects, configured))) return configured
  return projects[0]?.path ?? ''
}

function readStoredDirectory(key: string): string {
  try {
    return globalThis.localStorage?.getItem(key) ?? ''
  } catch {
    return ''
  }
}

function persistDirectory(key: string, cwd: string): void {
  try {
    globalThis.localStorage?.setItem(key, cwd)
  } catch {
    // Private browsing and locked-down WebViews may reject storage writes.
  }
}

interface WorkspaceState {
  projects: Project[]
  projectNames: ProjectName[]
  mountedAccess: boolean
  defaultCwd: string
  lastSessionCwd: string
  loading: boolean
  loaded: boolean
  error: string | null
  load: () => Promise<void>
  renameProject: (path: string, name: string) => Promise<void>
  setDefaultCwd: (cwd: string) => void
  setLastSessionCwd: (cwd: string) => void
}

function createWorkspaceStore(scope: string) {
  const defaultCwdKey = runnerStorageKey('aiveos.defaultCwd', scope)
  const lastSessionCwdKey = runnerStorageKey('aiveos.lastSessionCwd', scope)
  let pendingLoad: Promise<void> | null = null

  return createStore<WorkspaceState>((set, get) => ({
    projects: [],
    projectNames: [],
    mountedAccess: false,
    defaultCwd: readStoredDirectory(defaultCwdKey),
    lastSessionCwd: readStoredDirectory(lastSessionCwdKey),
    loading: false,
    loaded: false,
    error: null,

    async load() {
      if (get().loaded) return
      if (pendingLoad) return pendingLoad

      pendingLoad = getRunnerApi(scope)
        .projects()
        .then(({ data, names = [], defaultCwd: configuredDefault, mountedAccess = false }) => {
          const defaultCwd = chooseDefaultCwd(
            data,
            get().defaultCwd || readStoredDirectory(defaultCwdKey),
            configuredDefault,
            mountedAccess,
          )
          const lastSessionCwd = chooseDefaultCwd(
            data,
            get().lastSessionCwd || readStoredDirectory(lastSessionCwdKey),
            defaultCwd,
            mountedAccess,
          )
          set({ projects: data, projectNames: names, mountedAccess, defaultCwd, lastSessionCwd, loaded: true })
        })
        .catch((err) => {
          set({ error: (err as Error).message })
        })
        .finally(() => {
          pendingLoad = null
          set({ loading: false })
        })
      set({ loading: true, error: null })
      return pendingLoad
    },

    async renameProject(path, name) {
      await get().load()
      const renamed = await getRunnerApi(scope).renameProject(path, name)
      const key = filePathKey(renamed.path)
      set((state) => ({
        projectNames: [...state.projectNames.filter((item) => filePathKey(item.path) !== key), renamed],
        projects: state.projects.map((item) =>
          filePathKey(item.path) === key ? { ...item, name: renamed.name } : item,
        ),
      }))
    },

    setDefaultCwd(cwd) {
      const next = chooseDefaultCwd(get().projects, cwd, get().defaultCwd, get().mountedAccess)
      persistDirectory(defaultCwdKey, next)
      const lastSessionCwd = chooseDefaultCwd(
        get().projects,
        readStoredDirectory(lastSessionCwdKey),
        next,
        get().mountedAccess,
      )
      set({ defaultCwd: next, lastSessionCwd })
    },

    setLastSessionCwd(cwd) {
      const next = chooseDefaultCwd(get().projects, cwd, get().defaultCwd, get().mountedAccess)
      persistDirectory(lastSessionCwdKey, next)
      set({ lastSessionCwd: next })
    },
  }))
}

const stores = new Map<string, ReturnType<typeof createWorkspaceStore>>()

export function getRunnerWorkspaceStore(scope: string) {
  let store = stores.get(scope)
  if (!store) {
    store = createWorkspaceStore(scope)
    stores.set(scope, store)
  }
  return store
}

export function useWorkspaceStore<T>(selector: (state: WorkspaceState) => T) {
  return useStore(getRunnerWorkspaceStore(useRunnerId()), selector)
}

export function clearWorkspaceStores() {
  for (const store of stores.values()) {
    store.setState({
      projects: [],
      projectNames: [],
      mountedAccess: false,
      loading: false,
      loaded: false,
      error: null,
    })
  }
  stores.clear()
}

registerLogoutCleanup(clearWorkspaceStores)
