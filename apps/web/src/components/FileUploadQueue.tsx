import { useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { fileUploadQueue, type UploadJob, uploadIsFinished, useFileUploads } from '../lib/fileUploads'
import { formatBytes } from '../lib/format'
import Sheet from './Sheet'
import { Button } from './ui/button'

const LABELS: Record<UploadJob['phase'], string> = {
  checking: '正在检查目标',
  queued: '等待上传',
  sending: '上传中',
  retrying: '等待重新连接',
  saving: '正在写入',
  conflict: '同名冲突',
  needsFile: '请选择原文件',
  paused: '已暂停',
  failed: '上传失败',
  cancelling: '正在取消',
  cancelled: '已取消',
  skipped: '已跳过',
  complete: '已完成',
}

export default function FileUploadQueue({ scope, onLocate }: { scope?: string; onLocate: (job: UploadJob) => void }) {
  const jobs = useFileUploads().filter((job) => scope === undefined || job.runnerId === scope)
  const [open, setOpen] = useState(false)
  const [visibleCount, setVisibleCount] = useState(100)
  const source = useRef<HTMLInputElement>(null)
  const requestedSource = useRef<UploadJob>(null)
  const queue = fileUploadQueue()
  const pending = jobs.filter((job) => !uploadIsFinished(job))
  const jobsByBatch = new Map<string, UploadJob[]>()
  for (const job of [...pending, ...jobs.filter(uploadIsFinished)]) {
    const batch = jobsByBatch.get(job.batch) ?? []
    batch.push(job)
    jobsByBatch.set(job.batch, batch)
  }
  if (!jobs.length && !open) return null

  function resume(job: UploadJob) {
    if (job.phase === 'needsFile') {
      requestedSource.current = job
      if (source.current) {
        source.current.value = ''
        source.current.click()
      }
    } else queue.resume(job)
  }

  let remaining = visibleCount
  return (
    <>
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)} aria-label="上传队列">
        <Upload className="size-3.5" />
        上传{pending.length ? ' ' + pending.length : ''}
      </Button>
      {open && (
        <Sheet title="上传队列" closeLabel="关闭" onClose={() => setOpen(false)}>
          <div className="space-y-4 px-4 pb-4">
            <input
              ref={source}
              hidden
              type="file"
              aria-label="选择续传的原文件"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file && requestedSource.current) queue.resume(requestedSource.current, file)
                requestedSource.current = null
              }}
            />
            {!jobs.length && <p className="py-5 text-center text-sm text-muted-foreground">暂无上传任务</p>}
            {[...jobsByBatch].map(([id, batch]) => {
              if (remaining <= 0) return null
              const target = batch[0]
              const conflicts = batch.filter((job) => job.phase === 'conflict')
              const visible = batch.slice(0, remaining)
              remaining -= visible.length
              return (
                <section key={id} className="space-y-2">
                  <div className="min-w-0">
                    <h3 className="break-words text-sm font-medium">{target.runnerName}</h3>
                    <p className="break-all font-mono text-xs text-muted-foreground">{target.directory}</p>
                  </div>
                  {conflicts.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pb-1">
                      <span className="text-xs text-warning">{conflicts.length} 项冲突</span>
                      <Button size="sm" variant="secondary" onClick={() => queue.choose(conflicts, 'skip')}>
                        跳过同名
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={conflicts.every((job) => job.conflict?.reason === 'parent')}
                        onClick={() => queue.choose(conflicts, 'keepBoth')}
                      >
                        保留两份
                      </Button>
                      {conflicts.some((job) => job.conflict?.canReplace) && (
                        <Button size="sm" variant="outline" onClick={() => queue.choose(conflicts, 'replace')}>
                          替换同名文件
                        </Button>
                      )}
                    </div>
                  )}
                  <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
                    {visible.map((job) => (
                      <li key={job.id} className="space-y-1.5 px-3 py-2.5">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="break-all text-sm">{job.relativePath}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{LABELS[job.phase]}</span>
                        </div>
                        {job.type === 'file' && (
                          <div className="space-y-1">
                            {!uploadIsFinished(job) && job.size > 0 && (
                              <progress
                                aria-label={job.relativePath + ' 上传进度'}
                                className="block h-1.5 w-full accent-primary"
                                value={job.offset}
                                max={job.size}
                              />
                            )}
                            <p className="text-xs tabular-nums text-muted-foreground">
                              {formatBytes(job.offset) || '0 B'} / {formatBytes(job.size) || '0 B'}
                              {job.speed ? ' · ' + formatBytes(job.speed) + '/s' : ''}
                              {job.link ? ' · ' + (job.link === 'webrtc' ? 'WebRTC' : 'HTTP') : ''}
                            </p>
                          </div>
                        )}
                        {(job.error || job.conflict?.reason === 'parent') && (
                          <p className="text-xs text-destructive">{job.error || '上级目录与已有文件冲突'}</p>
                        )}
                        <div className="flex flex-wrap gap-1.5">
                          {job.entry && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setOpen(false)
                                onLocate(job)
                              }}
                            >
                              定位文件
                            </Button>
                          )}
                          {(job.phase === 'sending' || job.phase === 'retrying' || job.phase === 'queued') && (
                            <Button size="sm" variant="ghost" onClick={() => queue.pause(job)}>
                              暂停
                            </Button>
                          )}
                          {(job.phase === 'needsFile' || job.phase === 'paused' || job.phase === 'failed') && (
                            <Button size="sm" variant="outline" onClick={() => resume(job)}>
                              {job.phase === 'needsFile' ? '选择原文件' : job.phase === 'failed' ? '重试' : '继续'}
                            </Button>
                          )}
                          {job.phase === 'cancelling' && job.error && (
                            <Button size="sm" variant="ghost" onClick={() => void queue.cancel(job)}>
                              重试取消
                            </Button>
                          )}
                          {!uploadIsFinished(job) && job.phase !== 'cancelling' && (
                            <Button size="sm" variant="ghost" onClick={() => void queue.cancel(job)}>
                              取消
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )
            })}
            {jobs.length > visibleCount && (
              <Button variant="outline" size="sm" onClick={() => setVisibleCount((count) => count + 100)}>
                显示更多
              </Button>
            )}
            {jobs.some(uploadIsFinished) && (
              <Button type="button" variant="ghost" size="sm" onClick={() => queue.clearFinished()}>
                清除已结束任务
              </Button>
            )}
          </div>
        </Sheet>
      )}
    </>
  )
}
