import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react'
import { deriveMemoTitle, type MemoItem } from '@aiveos/protocol'
import { Download, HardDriveDownload, RotateCcw, Trash2, Upload } from 'lucide-react'
import { api } from '../../lib/api'
import { relativeTime } from '../../lib/format'
import { downloadMemosJsonlExport, importMemosFromFile, type MemoImportProgress } from '../../lib/memoBackupIO'
import { formatMemoError, isMemoVaultLockedError, type MemoSecurityTab, useMemoStore } from '../../lib/memos'
import Sheet from '../Sheet'
import { MemoSecurityVaultTab } from './MemoSecurityVaultTab'
import { MemoVaultLockView } from './MemoVaultLockView'
import { MemoVaultRecoveryCard } from './MemoVaultRecoveryCard'

export function MemoSecuritySheet() {
  const activeTab = useMemoStore((s) => s.securitySheetTab)
  const pendingRecoveryKey = useMemoStore((s) => s.pendingRecoveryKey)
  const dismissRecoveryKey = useMemoStore((s) => s.dismissRecoveryKey)
  const openSecuritySheet = useMemoStore((s) => s.openSecuritySheet)
  const closeSecuritySheet = useMemoStore((s) => s.closeSecuritySheet)
  const vault = useMemoStore((s) => s.vault)
  const trashedCount = useMemoStore((s) => s.trashed)
  const restoreMemo = useMemoStore((s) => s.restoreMemo)
  const deleteMemo = useMemoStore((s) => s.deleteMemo)
  const emptyTrash = useMemoStore((s) => s.emptyTrash)
  const syncDelta = useMemoStore((s) => s.syncDelta)
  const markVaultLocked = useMemoStore((s) => s.markVaultLocked)

  const [trashItems, setTrashItems] = useState<MemoItem[]>([])
  const [trashLoading, setTrashLoading] = useState(false)
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [backupBusy, setBackupBusy] = useState(false)
  const [importProgress, setImportProgress] = useState<MemoImportProgress | null>(null)
  const [backupNotice, setBackupNotice] = useState<string | null>(null)
  const [backupError, setBackupError] = useState<string | null>(null)

  const loadTrash = useCallback(async () => {
    if (vault.locked) {
      setTrashItems([])
      return
    }
    setTrashLoading(true)
    try {
      const res = await api.memos({ trashed: true, limit: 200 })
      setTrashItems(res.data)
    } catch (err) {
      if (isMemoVaultLockedError(err)) markVaultLocked()
    } finally {
      setTrashLoading(false)
    }
  }, [markVaultLocked, vault.locked])

  useEffect(() => {
    if (activeTab === 'trash' && !vault.locked) {
      void loadTrash()
    }
  }, [activeTab, loadTrash, vault.locked])

  useEffect(() => {
    if (vault.locked || !activeTab) {
      setTrashItems([])
      setBackupError(null)
      setBackupNotice(null)
      setImportProgress(null)
      setConfirmEmptyTrash(false)
    }
  }, [activeTab, vault.locked])

  if (!activeTab && !pendingRecoveryKey) return null

  const handleExport = async () => {
    if (backupBusy) return
    setBackupBusy(true)
    setBackupError(null)
    setBackupNotice(null)
    try {
      await downloadMemosJsonlExport()
      setBackupNotice('已开始下载全部备忘录备份（.jsonl）')
    } catch (err) {
      if (isMemoVaultLockedError(err)) markVaultLocked()
      setBackupError(formatMemoError(err, '导出失败'))
    } finally {
      setBackupBusy(false)
    }
  }

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || backupBusy) return
    setBackupBusy(true)
    setBackupError(null)
    setBackupNotice(null)
    setImportProgress({ processed: 0, imported: 0, skipped: 0, percent: 0 })
    try {
      const res = await importMemosFromFile(
        file,
        (batch) => api.importMemos({ memos: batch }),
        (progress) => setImportProgress(progress),
      )
      await syncDelta()
      setBackupNotice(`导入完成：新增 ${res.imported} 条，跳过已存在/无效 ${res.skipped} 条`)
    } catch (err) {
      if (isMemoVaultLockedError(err)) markVaultLocked()
      setBackupError(formatMemoError(err, '导入失败，请检查备份文件格式'))
    } finally {
      setBackupBusy(false)
      setImportProgress(null)
    }
  }

  const tabs: { id: MemoSecurityTab; label: string }[] = [
    { id: 'vault', label: '密码与安全' },
    { id: 'trash', label: trashedCount > 0 ? `回收站 (${trashedCount})` : '回收站' },
    { id: 'backup', label: '导出与导入' },
  ]

  if (pendingRecoveryKey) {
    const recoveryTitle =
      pendingRecoveryKey.reason === 'setup'
        ? '加密保护已开启 · 请立即保存恢复密钥'
        : pendingRecoveryKey.reason === 'change'
          ? '口令已更新 · 请保存新的恢复密钥'
          : '口令已重设 · 请保存新的恢复密钥'
    return (
      <Sheet title="保存恢复密钥" closeLabel="关闭" onClose={dismissRecoveryKey}>
        <div className="p-4">
          <MemoVaultRecoveryCard
            recoveryKey={pendingRecoveryKey.key}
            title={recoveryTitle}
            requireConfirm
            onDone={dismissRecoveryKey}
          />
        </div>
      </Sheet>
    )
  }

  return (
    <Sheet title="备忘录安全与备份" closeLabel="关闭" onClose={closeSecuritySheet}>
      <div className="space-y-4 p-4">
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-border/70 bg-secondary/40 p-1">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => openSecuritySheet(tab.id)}
              className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                activeTab === tab.id
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'vault' && <MemoSecurityVaultTab />}

        {activeTab === 'trash' && (
          <div className="space-y-3">
            {vault.locked ? (
              <MemoVaultLockView compact />
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">已删除的备忘录将保留 30 天，到期后自动清理</span>
                  {trashItems.length > 0 &&
                    (confirmEmptyTrash ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            await emptyTrash()
                            setTrashItems([])
                            setConfirmEmptyTrash(false)
                          }}
                          className="rounded-md bg-destructive px-2 py-1 text-[11px] font-medium text-destructive-foreground hover:opacity-90"
                        >
                          确认清空
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmEmptyTrash(false)}
                          className="rounded-md border border-border bg-secondary px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmEmptyTrash(true)}
                        className="rounded-md border border-border bg-secondary/60 px-2 py-1 text-[11px] text-muted-foreground hover:text-destructive"
                      >
                        清空回收站
                      </button>
                    ))}
                </div>

                {trashLoading ? (
                  <p className="py-8 text-center text-xs text-muted-foreground">正在加载回收站…</p>
                ) : trashItems.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 py-8 text-center text-xs text-muted-foreground">
                    <Trash2 className="size-5 opacity-45" strokeWidth={1.5} />
                    <span>回收站为空</span>
                  </div>
                ) : (
                  <div className="max-h-[min(48dvh,22rem)] space-y-1.5 overflow-y-auto pr-0.5">
                    {trashItems.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-secondary/30 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium text-foreground">
                            {deriveMemoTitle(item.content, item.title)}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            删除于 {relativeTime(item.deletedAt ?? item.updatedAt) || '刚刚'}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={async () => {
                              await restoreMemo(item.id)
                              setTrashItems((prev) => prev.filter((m) => m.id !== item.id))
                            }}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/70 px-2 text-[11px] font-medium text-foreground hover:bg-secondary"
                          >
                            <RotateCcw className="size-3" />
                            恢复
                          </button>
                          <button
                            type="button"
                            title="彻底删除"
                            aria-label="彻底删除"
                            onClick={async () => {
                              await deleteMemo(item.id, true)
                              setTrashItems((prev) => prev.filter((m) => m.id !== item.id))
                            }}
                            className="flex size-7 items-center justify-center rounded-md text-xs text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {activeTab === 'backup' && (
          <div className="space-y-3">
            {backupError && (
              <div role="alert" className="rounded-md bg-destructive/12 px-3 py-2 text-xs text-destructive">
                {backupError}
              </div>
            )}
            {backupNotice && (
              <div className="rounded-md bg-emerald-500/12 px-3 py-2 text-xs text-emerald-300">{backupNotice}</div>
            )}

            {vault.locked ? (
              <MemoVaultLockView compact />
            ) : (
              <>
                <div className="rounded-xl border border-border/70 bg-secondary/35 p-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <HardDriveDownload className="size-4 text-emerald-400" />
                    每日自动备份已开启
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    服务端每天首次修改时自动生成加密备份，并滚动保留最近 7 天的数据快照。
                  </p>
                </div>

                {importProgress && (
                  <div className="space-y-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5">
                    <div className="flex items-center justify-between text-[11px] text-sky-200">
                      <span>
                        正在分批导入… 已处理 {importProgress.processed}
                        {importProgress.total ? ` / ${importProgress.total}` : ''} 条（新增 {importProgress.imported}
                        ，跳过 {importProgress.skipped}）
                      </span>
                      <span className="font-medium tabular-nums">{importProgress.percent}%</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                      <div
                        className="h-full rounded-full bg-sky-400 transition-all duration-150"
                        style={{ width: `${importProgress.percent}%` }}
                      />
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => void handleExport()}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border bg-secondary/60 px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary disabled:opacity-40"
                  >
                    <Download className="size-3.5" />
                    导出全部 (.jsonl)
                  </button>
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border bg-secondary/60 px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary disabled:opacity-40"
                  >
                    <Upload className="size-3.5" />
                    从备份导入
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".jsonl,.ndjson,.json,application/x-ndjson,application/json"
                    onChange={(e) => void handleImportFile(e)}
                    className="hidden"
                  />
                </div>
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  在本机导出 .jsonl 明文文件，请妥善保管。导入 .jsonl 或 .json
                  文件时会跳过重复条目，并在本机加密后上传。
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </Sheet>
  )
}
