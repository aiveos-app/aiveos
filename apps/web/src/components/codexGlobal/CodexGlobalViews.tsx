import { lazy, Suspense } from 'react'
import { ChevronRight, FileText, Plus, RefreshCw, Search } from 'lucide-react'
import type {
  AgentGlobalCatalog,
  CodexGlobalCategory,
  CodexGlobalDocument,
  GlobalSettingsAgent,
} from '@aiveos/protocol'
import { isRenderable, SourcePreviewToggle } from '../filePreviewUtils'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { AGENT_NAMES, formatGlobalEntrySubtitle } from './constants'

const FileBody = lazy(() => import('../FileBody'))

export function CreateSkillView({
  skillName,
  onSkillNameChange,
  newSkillText,
  onNewSkillTextChange,
  busy,
}: {
  skillName: string
  onSkillNameChange: (value: string) => void
  newSkillText: string
  onNewSkillTextChange: (value: string) => void
  busy: boolean
}) {
  return (
    <div className="space-y-3">
      <label htmlFor="codex-skill-name" className="block space-y-1.5 text-sm">
        技能目录名
        <Input
          id="codex-skill-name"
          value={skillName}
          onChange={(event) => onSkillNameChange(event.target.value)}
          placeholder="例如 release-check"
          disabled={busy}
        />
      </label>
      <p className="text-xs leading-5 text-muted-foreground">
        创建在执行机的用户技能目录，供所有项目使用。留空技能内容时会生成可编辑的模板。
      </p>
      <label className="block space-y-1.5 text-sm">
        技能内容
        <textarea
          aria-label="新技能内容"
          value={newSkillText}
          onChange={(event) => onNewSkillTextChange(event.target.value)}
          disabled={busy}
          placeholder="可填写带 name 和 description 的 SKILL.md 内容"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className="min-h-64 w-full border-0 border-t border-border/50 bg-transparent py-4 font-mono text-[16px] leading-6 outline-none"
        />
      </label>
    </div>
  )
}

export function DocumentDetailView({
  agent,
  category,
  document,
  editing,
  draft,
  onDraftChange,
  preview,
  onPreviewChange,
  busy,
  onSelectFile,
}: {
  agent: GlobalSettingsAgent
  category: CodexGlobalCategory
  document: CodexGlobalDocument
  editing: boolean
  draft: string
  onDraftChange: (value: string) => void
  preview: boolean
  onPreviewChange: (value: boolean) => void
  busy: boolean
  onSelectFile: (id: string) => void
}) {
  return (
    <>
      {document.files.length > 1 && (
        <label className="block text-xs text-muted-foreground">
          技能文件
          <select
            aria-label="技能文件"
            value={document.entry.id}
            disabled={busy}
            onChange={(event) => onSelectFile(event.target.value)}
            className="mt-1 min-h-11 w-full rounded-lg border-0 bg-secondary/60 px-3 text-sm text-foreground"
          >
            {document.files.map((file) => (
              <option key={file.id} value={file.id}>
                {file.relativePath}
              </option>
            ))}
          </select>
        </label>
      )}
      {!document.editable && (
        <p role="status" className="text-xs text-warning">
          {document.truncated ? '文件超过 512 KB，仅展示前半部分，不能编辑。' : '文件不是 UTF-8 编码，当前仅可浏览。'}
        </p>
      )}
      {editing ? (
        <textarea
          aria-label="文档内容"
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          disabled={busy}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className="min-h-[42dvh] w-full resize-y border-0 bg-transparent py-3 font-mono text-[16px] leading-7 outline-none sm:min-h-64 sm:flex-1 sm:resize-none"
        />
      ) : (
        <>
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">{document.entry.source}</span>
            {isRenderable(document.entry.path) && <SourcePreviewToggle preview={preview} onChange={onPreviewChange} />}
          </div>
          {document.text ? (
            <div className="-mx-4 overflow-hidden">
              <Suspense fallback={<p className="py-8 text-center text-sm text-muted-foreground">加载中…</p>}>
                <FileBody
                  path={document.entry.path}
                  content={{
                    path: document.entry.path,
                    text: document.text,
                    truncated: document.truncated,
                    bytes: document.entry.bytes,
                  }}
                  preview={preview}
                />
              </Suspense>
            </div>
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {document.entry.exists ? '文件内容为空。' : '尚未创建，编辑保存后生效。'}
            </p>
          )}
        </>
      )}
      <details className="shrink-0 border-t border-border/50 pt-3 text-xs text-muted-foreground">
        <summary className="cursor-pointer py-1">文件信息</summary>
        <div className="space-y-2 pt-2 leading-5">
          <p className="break-all font-mono text-[11px]">{document.entry.path}</p>
          {category === 'rules' && agent === 'codex' && <p>AGENTS.override.md 优先于 AGENTS.md。</p>}
          {category === 'memory' && <p>代理自动整理记忆时可能更新这里的内容。</p>}
          {document.entry.source === '插件技能' && <p>插件更新可能覆盖手动修改。</p>}
          <p>修改适用于新加载的上下文，已有会话可能仍使用原内容。</p>
        </div>
      </details>
    </>
  )
}

export function CatalogListView({
  agent,
  category,
  title,
  catalog,
  entries,
  loading,
  query,
  onQueryChange,
  onRefresh,
  onStartCreate,
  onSelectEntry,
}: {
  agent: GlobalSettingsAgent
  category: CodexGlobalCategory
  title: string
  catalog: AgentGlobalCatalog | null
  entries: AgentGlobalCatalog['entries']
  loading: boolean
  query: string
  onQueryChange: (value: string) => void
  onRefresh: () => void
  onStartCreate: () => void
  onSelectEntry: (id: string) => void
}) {
  return (
    <>
      {category === 'memory' && catalog && (
        <p className="text-xs leading-5 text-muted-foreground">
          {catalog.memoryEnabled === false
            ? '全局配置已关闭记忆，仍可浏览已有文件。'
            : catalog.memoryEnabled === true
              ? '全局配置已启用记忆。'
              : '记忆开关沿用默认值或启动配置。'}
        </p>
      )}
      <div className="flex gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl bg-secondary/60 px-3">
          <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <Input
            aria-label={`搜索${title}`}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={`搜索${title}`}
            className="h-11 min-w-0 border-0 bg-transparent px-0 shadow-none dark:bg-transparent focus-visible:ring-0"
          />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 text-muted-foreground"
          aria-label="刷新列表"
          disabled={loading}
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" className="size-4" />
        </Button>
        {category === 'skills' && (
          <Button type="button" variant="ghost" className="h-11 px-2 text-primary" onClick={onStartCreate}>
            <Plus aria-hidden="true" className="size-4" />
            新建
          </Button>
        )}
      </div>
      {catalog?.warnings.map((warning) => (
        <p key={warning} className="text-xs leading-5 text-warning">
          {warning}
        </p>
      ))}
      {loading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">读取中…</p>
      ) : entries.length ? (
        <div className="divide-y divide-border/50">
          {entries.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="flex min-h-[72px] w-full items-center gap-3 py-4 text-left transition-colors active:bg-secondary/50 focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => onSelectEntry(entry.id)}
            >
              <FileText aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block break-words text-[15px] font-medium">{entry.title}</span>
                <span className="mt-1 block break-all text-[11px] text-muted-foreground">
                  {formatGlobalEntrySubtitle(entry)}
                </span>
              </span>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            </button>
          ))}
        </div>
      ) : (
        <p className="py-8 text-center text-sm leading-6 text-muted-foreground">
          {query
            ? '没有匹配的文件。'
            : category === 'memory'
              ? '尚无记忆文件。' + AGENT_NAMES[agent] + ' 生成后可在这里浏览和编辑。'
              : category === 'skills'
                ? '尚无全局技能，可以新建一个。'
                : '当前目录没有可编辑的文件。'}
        </p>
      )}
      {(catalog?.configDir || catalog?.codexHome) && (
        <details className="pt-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">存储位置</summary>
          <p className="break-all pt-2 font-mono text-[11px] leading-5">{catalog.configDir ?? catalog.codexHome}</p>
        </details>
      )}
    </>
  )
}
