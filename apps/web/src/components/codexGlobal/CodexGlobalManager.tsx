import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Save } from 'lucide-react'
import type {
  AgentGlobalCatalog,
  CodexGlobalCategory,
  CodexGlobalDocument,
  GlobalSettingsAgent,
} from '@aiveos/protocol'
import { ApiError, useRunnerApi } from '../../lib/api'
import Sheet from '../Sheet'
import { Button } from '../ui/button'
import { CATEGORIES, OPENCODE_HOOK_TEMPLATE, errorLabel } from './constants'
import { CatalogListView, CreateSkillView, DocumentDetailView } from './CodexGlobalViews'

export function CodexGlobalManager({
  agent = 'codex',
  category,
  onClose,
}: {
  agent?: GlobalSettingsAgent
  category: CodexGlobalCategory
  onClose: () => void
}) {
  const api = useRunnerApi().globalSettings[agent]
  const [catalog, setCatalog] = useState<AgentGlobalCatalog | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [document, setDocument] = useState<CodexGlobalDocument | null>(null)
  const [reading, setReading] = useState(false)
  const [readAttempt, setReadAttempt] = useState(0)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [preview, setPreview] = useState(true)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [creating, setCreating] = useState(false)
  const [skillName, setSkillName] = useState('')
  const [newSkillText, setNewSkillText] = useState('')
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setCatalog(await api.catalog())
      setError(null)
    } catch (err) {
      setError(errorLabel(err))
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (!selectedId) return
    let cancelled = false
    setReading(true)
    setError(null)
    setDocument(null)
    setEditing(false)
    setSaved(false)
    setConflict(false)
    api
      .document(selectedId)
      .then((result) => {
        if (cancelled) return
        setDocument(result)
        setDraft(result.text)
      })
      .catch((err) => {
        if (!cancelled) setError(errorLabel(err))
      })
      .finally(() => {
        if (!cancelled) setReading(false)
      })
    return () => {
      cancelled = true
    }
  }, [api, selectedId, readAttempt])

  const dirty = creating ? Boolean(skillName || newSkillText) : editing && draft !== document?.text
  function leave(action: () => void) {
    if (busy) return
    if (dirty) setDiscardAction(() => action)
    else {
      setError(null)
      action()
    }
  }
  function back() {
    leave(() => {
      setSelectedId(null)
      setDocument(null)
      setCreating(false)
      setEditing(false)
      setSaved(false)
      setSkillName('')
      setNewSkillText('')
    })
  }
  async function save() {
    if (!document || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.saveDocument({
        id: document.entry.id,
        text: draft,
        revision: document.revision,
      })
      setDocument(result)
      setDraft(result.text)
      setEditing(false)
      setSaved(true)
      setConflict(false)
      // Refresh metadata without clearing the file or its saved feedback.
      api
        .catalog()
        .then(setCatalog)
        .catch(() => undefined)
    } catch (err) {
      setError(errorLabel(err))
      setConflict(err instanceof ApiError && err.code === 'codex_global_changed')
    } finally {
      setBusy(false)
    }
  }
  async function create() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const text =
        newSkillText ||
        `---\nname: ${skillName.trim()}\ndescription: 在此描述技能的用途和触发条件。\n---\n\n# ${skillName.trim()}\n\n在此填写执行步骤。\n`
      const result = await api.createSkill({ name: skillName.trim(), text })
      setCreating(false)
      setSkillName('')
      setNewSkillText('')
      setSelectedId(result.entry.id)
      api
        .catalog()
        .then(setCatalog)
        .catch(() => undefined)
    } catch (err) {
      setError(errorLabel(err))
    } finally {
      setBusy(false)
    }
  }

  const title = CATEGORIES.find((item) => item.id === category)!.title
  const entries = (catalog?.entries ?? []).filter(
    (entry) =>
      entry.category === category &&
      `${entry.title} ${entry.relativePath} ${entry.source}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  )
  const hasFooter = Boolean(
    error ||
      saved ||
      discardAction ||
      creating ||
      editing ||
      document?.editable ||
      (selectedId && !reading && !document),
  )
  return (
    <Sheet
      title={creating ? '新建 Skill' : (document?.entry.title ?? title)}
      closeLabel="关闭"
      onClose={() => leave(onClose)}
      dismissable={!busy}
      className="sm:inset-x-6 sm:bottom-6 sm:h-[calc(100dvh-3rem)] sm:max-h-none sm:rounded-2xl sm:[&>.scroll-y]:max-h-none sm:[&>.scroll-y]:flex-1"
      footer={
        hasFooter ? (
          <div className="space-y-2">
            {error && (
              <p role="alert" className="break-words text-xs leading-5 text-destructive">
                {error}
              </p>
            )}
            {saved && (
              <p role="status" className="text-xs text-success">
                已保存到当前执行机。已有会话可能仍保留旧上下文。
              </p>
            )}
            {discardAction ? (
              <div className="space-y-2">
                <p className="text-sm">有未保存的内容，是否放弃？</p>
                <div className="flex gap-2">
                  <Button type="button" variant="secondary" onClick={() => setDiscardAction(null)}>
                    继续编辑
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={() => {
                      discardAction()
                      setDiscardAction(null)
                      setError(null)
                    }}
                  >
                    放弃更改
                  </Button>
                </div>
              </div>
            ) : creating ? (
              <Button
                type="button"
                className="min-h-11 w-full"
                onClick={() => void create()}
                disabled={busy || !skillName.trim()}
              >
                {busy ? '创建中…' : '创建技能'}
              </Button>
            ) : editing ? (
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => {
                    setDraft(document?.text ?? '')
                    setEditing(false)
                    setError(null)
                    setConflict(false)
                  }}
                >
                  取消编辑
                </Button>
                <Button
                  type="button"
                  className="min-h-11 flex-1"
                  onClick={() => void save()}
                  disabled={busy || !dirty || conflict}
                >
                  <Save aria-hidden="true" className="size-4" />
                  {busy ? '保存中…' : '保存'}
                </Button>
              </div>
            ) : document?.editable ? (
              <Button
                type="button"
                className="min-h-11 w-full"
                onClick={() => {
                  if (category === 'hooks' && !document.entry.exists) setDraft(OPENCODE_HOOK_TEMPLATE)
                  setEditing(true)
                  setSaved(false)
                }}
              >
                {document.entry.exists ? '编辑' : '创建并编辑'}
              </Button>
            ) : selectedId && !reading && !document ? (
              <Button type="button" variant="secondary" onClick={() => setReadAttempt((value) => value + 1)}>
                重试读取
              </Button>
            ) : null}
            {conflict && (
              <Button type="button" variant="outline" onClick={() => leave(() => setReadAttempt((value) => value + 1))}>
                放弃草稿并重新读取
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      <div
        className={`min-h-48 space-y-3 px-4 pt-2 pb-4 ${editing ? 'sm:flex sm:h-full sm:flex-col sm:gap-3 sm:space-y-0' : ''}`}
      >
        {(selectedId || creating) && (
          <Button
            type="button"
            variant="ghost"
            className="-ml-2 min-h-11 shrink-0 self-start"
            onClick={back}
            disabled={busy}
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            返回{title}
          </Button>
        )}
        {creating ? (
          <CreateSkillView
            skillName={skillName}
            onSkillNameChange={setSkillName}
            newSkillText={newSkillText}
            onNewSkillTextChange={setNewSkillText}
            busy={busy}
          />
        ) : selectedId ? (
          reading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">读取中…</p>
          ) : (
            document && (
              <DocumentDetailView
                agent={agent}
                category={category}
                document={document}
                editing={editing}
                draft={draft}
                onDraftChange={setDraft}
                preview={preview}
                onPreviewChange={setPreview}
                busy={busy}
                onSelectFile={(id) => leave(() => setSelectedId(id))}
              />
            )
          )
        ) : (
          <CatalogListView
            agent={agent}
            category={category}
            title={title}
            catalog={catalog}
            entries={entries}
            loading={loading}
            query={query}
            onQueryChange={setQuery}
            onRefresh={() => void load()}
            onStartCreate={() => {
              setError(null)
              setCreating(true)
            }}
            onSelectEntry={setSelectedId}
          />
        )}
      </div>
    </Sheet>
  )
}
