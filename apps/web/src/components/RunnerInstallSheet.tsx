import { useEffect, useState } from 'react'
import { Copy, Download } from 'lucide-react'
import type { UpdateChannel } from '@aiveos/protocol'
import { api } from '../lib/api'
import { workbenchRuntime } from '../lib/runtime'
import { runnerConnectionToken, runnerEnvBlock } from '../lib/runnerAdmin'
import { runnerHubAddress, runnerInstallCommand, type RunnerInstallPlatform } from '../lib/runnerInstall'
import Field from './Field'
import Sheet from './Sheet'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

async function copyText(value: string, trigger: HTMLButtonElement) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch {
      // Local HTTP and browsers without clipboard permissions can still copy a selection.
    }
  }
  const selection = document.createElement('textarea')
  selection.value = value
  selection.readOnly = true
  selection.style.position = 'fixed'
  selection.style.opacity = '0'
  const container = trigger.closest('[role="dialog"]') ?? document.body
  container.append(selection)
  try {
    selection.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    selection.remove()
    trigger.focus({ preventScroll: true })
  }
}

export default function RunnerInstallSheet({
  id,
  name,
  token,
  rotated,
  onClose,
}: {
  id: string
  name: string
  token: string
  rotated: boolean
  onClose: () => void
}) {
  const { runnerInstallation } = workbenchRuntime()
  const [platform, setPlatform] = useState<RunnerInstallPlatform>('windows')
  const [address, setAddress] = useState(window.location.origin)
  const [selectedChannel, setSelectedChannel] = useState<UpdateChannel>()
  const [hubChannel, setHubChannel] = useState<UpdateChannel>('stable')
  const [caPath, setCaPath] = useState('')
  const [copyResult, setCopyResult] = useState<{ value: string; succeeded: boolean }>()
  useEffect(() => {
    if (runnerInstallation) return
    let active = true
    void api.hubSystemUpdate().then(
      ({ current }) => {
        if (active && current?.channel) setHubChannel(current.channel)
      },
      () => undefined,
    )
    return () => {
      active = false
    }
  }, [runnerInstallation])
  const channel = selectedChannel ?? hubChannel
  const hubAddress = runnerHubAddress(address)
  const credential = runnerConnectionToken(id, token)
  const env = runnerEnvBlock(id, token)
  const hasTls = hubAddress && /^(https|wss):/.test(hubAddress)
  const installOptions = hubAddress ? { platform, hubAddress, credential, channel } : undefined
  const command = installOptions
    ? runnerInstallation
      ? runnerInstallation.command(installOptions)
      : runnerInstallCommand({ ...installOptions, caPath: hasTls ? caPath.trim() : undefined })
    : ''
  const terminal = platform === 'windows' ? 'PowerShell' : '终端'
  const hubAddressHint = hubAddress && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(hubAddress).hostname)

  async function copy(value: string, trigger: HTMLButtonElement) {
    setCopyResult({ value, succeeded: await copyText(value, trigger) })
  }

  function download() {
    const windows = platform === 'windows'
    const script = windows ? '\uFEFF' + command.replaceAll('\n', '\r\n') + '\r\n' : '#!/bin/sh\n' + command + '\n'
    const url = URL.createObjectURL(new Blob([script], { type: 'application/octet-stream' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `aiveos-${id}-install.${windows ? 'ps1' : 'sh'}`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <Sheet
      title={rotated ? `令牌已刷新 · ${name}` : `执行机已添加 · ${name}`}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={!command}
            onClick={(event) => void copy(command, event.currentTarget)}
            className="tap min-h-10 flex-1"
          >
            <Copy aria-hidden="true" className="size-4" />
            {copyResult?.value === command && copyResult.succeeded ? '已复制' : '复制安装命令'}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!command}
            onClick={download}
            className="tap min-h-10 flex-1"
          >
            <Download aria-hidden="true" className="size-4" />
            下载脚本
          </Button>
        </div>
      }
    >
      <div className="space-y-4 px-4 pt-2 pb-4">
        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">目标平台</legend>
          <div className="flex gap-2">
            <Button
              type="button"
              variant={platform === 'windows' ? 'secondary' : 'outline'}
              aria-pressed={platform === 'windows'}
              onClick={() => setPlatform('windows')}
            >
              Windows
            </Button>
            <Button
              type="button"
              variant={platform === 'linux' ? 'secondary' : 'outline'}
              aria-pressed={platform === 'linux'}
              onClick={() => setPlatform('linux')}
            >
              Linux / macOS
            </Button>
          </div>
        </fieldset>
        <Field label={runnerInstallation?.addressLabel ?? 'Hub 地址'}>
          <Input
            aria-label={runnerInstallation?.addressLabel ?? 'Hub 地址'}
            readOnly={Boolean(runnerInstallation)}
            aria-invalid={!hubAddress}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="https://hub.example.com"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <p className={`mt-1.5 text-xs ${hubAddress ? 'text-muted-foreground' : 'text-destructive'}`}>
            {!hubAddress
              ? '请输入带协议的 Hub 地址，例如 https://hub.example.com。'
              : hubAddressHint
                ? '如果部署到另一台机器，请填写它能访问的 Hub IP 或域名。'
                : '请使用目标机器可以访问的地址。'}
          </p>
        </Field>
        <details className="space-y-2 text-xs">
          <summary className="cursor-pointer text-muted-foreground">安装选项</summary>
          <Field label="发布渠道">
            <Select value={channel} onValueChange={(value: UpdateChannel) => setSelectedChannel(value)}>
              <SelectTrigger aria-label="发布渠道">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="stable">正式版</SelectItem>
                <SelectItem value="latest">最新开发版</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {hasTls && !runnerInstallation && (
            <Field label="私有 CA 证书路径">
              <Input
                aria-label="私有 CA 证书路径"
                value={caPath}
                onChange={(event) => setCaPath(event.target.value)}
                placeholder="目标机器上的证书路径，公开 CA 留空"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Field>
          )}
        </details>
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">在目标机器的项目目录中打开{terminal}，粘贴完整命令并运行。</p>
          <textarea
            aria-label="安装命令"
            className="block h-32 w-full resize-y whitespace-pre rounded-lg border border-border bg-secondary/60 p-3 font-mono text-xs"
            readOnly
            spellCheck={false}
            value={command}
            wrap="off"
          />
          <p className="text-xs text-warning">
            {runnerInstallation?.credentialNote ?? '命令和脚本含连接令牌。令牌只显示一次，请妥善保管。'}
          </p>
          {copyResult && !copyResult.succeeded && (
            <p role="alert" className="text-xs text-destructive">
              复制失败，请手动选中文本复制。
            </p>
          )}
        </div>
        {!runnerInstallation && (
          <details className="space-y-3 text-xs text-muted-foreground">
            <summary className="cursor-pointer">Docker / 手动配置</summary>
            <pre className="scroll-x rounded-lg bg-secondary/60 p-3 text-foreground/90">
              <code>{env}</code>
            </pre>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={(event) => void copy(credential, event.currentTarget)}>
                {copyResult?.value === credential && copyResult.succeeded ? '已复制' : '复制连接令牌'}
              </Button>
              <Button type="button" variant="outline" onClick={(event) => void copy(env, event.currentTarget)}>
                {copyResult?.value === env && copyResult.succeeded ? '已复制' : '复制环境变量'}
              </Button>
            </div>
            <p>
              Docker 部署请将变量写入 .env.runner 后运行 <code>docker compose -f docker-compose.runner.yml up -d</code>
              。
            </p>
          </details>
        )}
      </div>
    </Sheet>
  )
}
