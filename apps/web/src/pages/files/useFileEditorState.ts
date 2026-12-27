import type { FileContent } from '@aiveos/protocol'
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { MAX_EDIT_LINES } from '../../components/FileEditor'
import { ApiError, useRunnerApi } from '../../lib/api'
import { useRunnerFileSnapshots } from '../../lib/fileSnapshots'
import { gitChanged } from '../../lib/gitReview'
import { parentPath } from '../../lib/workspace'
import type { FilesView } from './viewState'

export interface UseFileEditorStateOptions {
  runnerId: string
  browsingRoot: string
  embedded: boolean
  visible: boolean
  view: FilesView
  content: FileContent | null
  setContent: (next: FileContent | null) => void
}

export function useFileEditorState({
  runnerId,
  browsingRoot,
  embedded,
  visible,
  view,
  content,
  setContent,
}: UseFileEditorStateOptions) {
  const api = useRunnerApi()
  const cache = useRunnerFileSnapshots()
  const drafts = cache.fileDrafts

  const [editing, setEditing] = useState(() => view.kind === 'file' && drafts.has(view.path))
  const [draft, setDraft] = useState(() => (view.kind === 'file' ? (drafts.get(view.path)?.text ?? '') : ''))
  const [editBase, setEditBase] = useState(() => (view.kind === 'file' ? drafts.get(view.path)?.base : undefined))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [discardOpen, setDiscardOpen] = useState(false)

  useEffect(() => {
    if (!visible) setDiscardOpen(false)
  }, [visible])

  const dirty = editing && editBase !== undefined && draft !== editBase.text

  /** Files the editor will not open, with the reason to show instead of a button. */
  const editBlockedBy = useMemo(() => {
    if (!content) return null
    if (content.truncated) return embedded ? '文件过大，仅可预览' : '文件太大，无法在手机上编辑'
    if (content.text.split('\n').length > MAX_EDIT_LINES) {
      return embedded ? `文件超过 ${MAX_EDIT_LINES} 行，仅可预览` : `超过 ${MAX_EDIT_LINES} 行，请在电脑上编辑`
    }
    return null
  }, [content, embedded])

  useLayoutEffect(() => {
    if (view.kind !== 'file') return
    if (dirty && editBase) drafts.set(view.path, { text: draft, base: editBase })
    else drafts.delete(view.path)
  }, [dirty, draft, drafts, editBase, view])

  useEffect(() => {
    if (!dirty) return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])

  const syncForView = useCallback(
    (next: FilesView) => {
      const restoredDraft = next.kind === 'file' ? drafts.get(next.path) : undefined
      setEditing(Boolean(restoredDraft))
      setDraft(restoredDraft?.text ?? '')
      setEditBase(restoredDraft?.base)
      setSaveError(null)
    },
    [drafts],
  )

  function beginEdit() {
    if (!content) return
    setSaveError(null)
    setDraft(content.text)
    setEditBase(content)
    setEditing(true)
  }

  function discardEdit() {
    setDiscardOpen(false)
    setSaveError(null)
    setDraft(content?.text ?? '')
    setEditBase(undefined)
    setEditing(false)
  }

  function cancelEdit() {
    if (dirty) {
      setDiscardOpen(true)
      return
    }
    discardEdit()
  }

  async function save() {
    if (!editBase || view.kind !== 'file' || !dirty || saving || cache.isFileSaving(view.path)) return
    setSaving(true)
    cache.savingFiles.add(view.path)
    setSaveError(null)
    try {
      const saved = await api.saveFile(view.path, draft, editBase.rev)
      setContent(saved)
      gitChanged(runnerId, browsingRoot)
      setDraft(saved.text)
      setEditBase(undefined)
      cache.rememberFileSnapshot(view.path, saved)
      cache.invalidateDirectorySnapshot(parentPath(view.path))
      drafts.delete(view.path)
      setEditing(false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const fresh = await api.fileContent(view.path).catch(() => null)
        if (fresh) {
          setContent(fresh)
          setEditBase(fresh)
          cache.rememberFileSnapshot(view.path, fresh)
        }
        setSaveError('文件在磁盘上已被改动。你的草稿还在，再点一次保存会覆盖磁盘上的版本。')
      } else {
        setSaveError((err as Error).message)
      }
    } finally {
      cache.savingFiles.delete(view.path)
      setSaving(false)
    }
  }

  return {
    editing,
    draft,
    setDraft,
    editBase,
    saving,
    saveError,
    discardOpen,
    setDiscardOpen,
    dirty,
    editBlockedBy,
    syncForView,
    beginEdit,
    cancelEdit,
    discardEdit,
    save,
  }
}
