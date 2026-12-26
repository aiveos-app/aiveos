import type { AgentNetworkProxyId, AgentNetworkProxyStatus } from '@aiveos/protocol'
import { ChevronRight } from 'lucide-react'
import { useEffect, useId, useState, type FormEvent } from 'react'
import { ApiError, useRunnerApi } from '../lib/api'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'

function errorMessage(error: unknown, fallback: string) {
  if (!(error instanceof ApiError)) return fallback
  if (error.status === 404) return '请更新当前执行机以使用此功能。'
  switch (error.code) {
    case 'invalid_network_proxy_url':
      return '请输入有效的 HTTP、HTTPS 或 SOCKS5 代理地址。'
    case 'invalid_network_proxy_bypass':
      return '请用逗号分隔直连域名或 IP 地址。'
    case 'agent_external':
      return '请在外部 Codex 服务上配置和重启。'
    case 'agent_unavailable':
      return '执行机上未找到 agy。'
    case 'agent_restart_running':
      return '正在重启，请稍候。'
    case 'agent_restart_failed':
      return '重启失败，请重试。'
    default:
      return fallback
  }
}

export default function AgentNetworkProxySection({
  agent,
  onRestart,
}: {
  agent: AgentNetworkProxyId
  onRestart: () => void
}) {
  const api = useRunnerApi()
  const fieldId = useId()
  const [status, setStatus] = useState<AgentNetworkProxyStatus>()
  const [url, setUrl] = useState('')
  const [noProxy, setNoProxy] = useState('')
  const [saving, setSaving] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [proxyError, setProxyError] = useState('')
  const [restartMessage, setRestartMessage] = useState<{ text: string; error?: boolean }>()
  const name = agent === 'codex' ? 'Codex' : 'agy'

  useEffect(() => {
    let cancelled = false
    void api.agentNetworkProxy(agent).then(
      (result) => {
        if (cancelled) return
        setStatus(result)
        setUrl(result.url)
        setNoProxy(result.noProxy)
      },
      (error) => {
        if (!cancelled) setProxyError(errorMessage(error, '暂时无法读取网络代理配置。'))
      },
    )
    return () => {
      cancelled = true
    }
  }, [api, agent])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!status || saving) return
    setSaving(true)
    setProxyError('')
    try {
      const address = url.trim()
      const result = await api.saveAgentNetworkProxy(agent, {
        ...(address !== status.url ? { url: address } : {}),
        noProxy,
      })
      setStatus(result)
      setUrl(result.url)
      setNoProxy(result.noProxy)
    } catch (error) {
      setProxyError(errorMessage(error, '保存失败，请重试。'))
    } finally {
      setSaving(false)
    }
  }

  async function restart() {
    if (restarting) return
    setRestarting(true)
    setRestartMessage(undefined)
    try {
      const result = await api.restartAgent(agent)
      setStatus(result)
      setRestartMessage({ text: `已重启 ${name}。` })
      onRestart()
    } catch (error) {
      setRestartMessage({ text: errorMessage(error, '重启失败，请重试。'), error: true })
    } finally {
      setRestarting(false)
    }
  }

  return (
    <>
      <details className="group border-t border-border/50 pt-4">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-[13px] [&::-webkit-details-marker]:hidden">
          <span className="shrink-0">网络代理</span>
          <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className="truncate">
              {status?.restartRequired
                ? '待重启'
                : status?.url || (status ? '继承执行机' : proxyError ? '不可用' : '加载中…')}
            </span>
            <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
          </span>
        </summary>
        {status?.managed && (
          <form className="space-y-3 pb-2 pt-2" onSubmit={(event) => void save(event)}>
            <div className="space-y-1.5">
              <label className="text-xs" htmlFor={`${fieldId}-url`}>
                代理地址
              </label>
              <Input
                id={`${fieldId}-url`}
                autoComplete="off"
                spellCheck={false}
                maxLength={2048}
                placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                value={url}
                disabled={saving}
                onChange={(event) => setUrl(event.target.value)}
              />
              {status.hasCredentials && <p className="text-xs text-muted-foreground">已保存代理凭据。</p>}
            </div>
            <div className="space-y-1.5">
              <label className="text-xs" htmlFor={`${fieldId}-bypass`}>
                额外直连地址（NO_PROXY）
              </label>
              <Input
                id={`${fieldId}-bypass`}
                spellCheck={false}
                maxLength={2048}
                placeholder=".example.internal,192.168.1.10"
                value={noProxy}
                disabled={saving}
                onChange={(event) => setNoProxy(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">本机回环地址自动直连。多个地址用逗号分隔。</p>
            </div>
            <div className="flex items-center justify-between gap-2">
              <p role="status" className="text-xs text-muted-foreground">
                {status.restartRequired
                  ? agent === 'antigravity'
                    ? 'Google 登录已可使用保存的代理。重启 agy 后应用到会话。'
                    : '已保存，重启后生效。'
                  : '代理地址留空可继承执行机配置。'}
              </p>
              <Button
                size="sm"
                type="submit"
                disabled={saving || (url.trim() === status.url && noProxy === status.noProxy)}
              >
                {saving ? '保存中…' : '保存'}
              </Button>
            </div>
          </form>
        )}
        {status && !status.managed && (
          <p className="py-2 text-xs text-muted-foreground">请在外部 Codex 服务上配置代理。</p>
        )}
        {proxyError && (
          <p role="alert" className="py-2 text-xs text-destructive">
            {proxyError}
          </p>
        )}
      </details>
      <div className="border-t border-border/50 pt-4">
        <div className="flex min-h-11 items-center justify-between gap-3 text-[13px]">
          <span>重启 {name}</span>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!status?.managed || !status.available || restarting}
              >
                {restarting ? '重启中…' : '重启'}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>重启 {name}？</AlertDialogTitle>
                <AlertDialogDescription>
                  正在执行的 {name} 任务会中断。{agent === 'codex' && '重启会释放 Codex 已加载的会话。'}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction onClick={() => void restart()}>重启 {name}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        {restartMessage && (
          <p
            role="status"
            className={`pb-2 text-xs ${restartMessage.error ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {restartMessage.text}
          </p>
        )}
      </div>
    </>
  )
}
