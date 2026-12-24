import { useId, useMemo, useState } from 'react'
import { QrCode } from 'lucide-react'
import CopyButton from './CopyButton'
import { InfoRow } from './InfoRow'
import { Input } from './ui/input'
import { encodeQr, qrSvgPath } from '../lib/qr'

function normalizeOrigin(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : ''
  } catch {
    return ''
  }
}

export default function MobilePairingRow({ defaultName }: { defaultName?: string }) {
  const urlId = useId()
  const nameId = useId()
  const initialOrigin = typeof location !== 'undefined' ? location.origin : ''
  const [serverUrl, setServerUrl] = useState(initialOrigin)
  const [name, setName] = useState(defaultName || (typeof location !== 'undefined' ? location.hostname : 'AiveOS'))

  const normalizedUrl = normalizeOrigin(serverUrl)
  const pairingUri = useMemo(() => {
    if (!normalizedUrl) return ''
    const params = new URLSearchParams({ url: normalizedUrl })
    if (name.trim()) params.set('name', name.trim().slice(0, 40))
    return `aiveos://connect?${params.toString()}`
  }, [normalizedUrl, name])

  const qr = useMemo(() => {
    if (!pairingUri) return null
    try {
      const matrix = encodeQr(pairingUri)
      return { size: matrix.size, path: qrSvgPath(matrix) }
    } catch {
      return null
    }
  }, [pairingUri])

  const isLoopback = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(normalizedUrl)

  return (
    <InfoRow
      label="手机客户端配对"
      value={
        <span className="inline-flex items-center gap-1.5 text-primary">
          <QrCode className="size-3.5" aria-hidden="true" />
          扫码连接
        </span>
      }
    >
      <div className="space-y-3">
        <p className="text-xs leading-5 text-muted-foreground">
          打开手机上的「AiveOS 灵舵」App，点击「扫码添加服务器」扫描下方二维码。二维码仅包含服务器地址，不含 PIN。
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1 text-xs">
            <label htmlFor={urlId} className="block text-muted-foreground">
              服务器地址（手机可访问的局域网或公网地址）
            </label>
            <Input
              id={urlId}
              value={serverUrl}
              onChange={(event) => setServerUrl(event.target.value)}
              placeholder="http://192.168.1.10:3000"
              className="h-9 font-mono text-xs"
            />
          </div>
          <div className="space-y-1 text-xs">
            <label htmlFor={nameId} className="block text-muted-foreground">
              显示名称
            </label>
            <Input
              id={nameId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：办公室电脑"
              className="h-9 text-xs"
            />
          </div>
        </div>
        {isLoopback && (
          <p className="text-xs text-warning">
            当前地址是本机回环（localhost），手机无法直接访问，请替换为电脑局域网 IP（如
            http://192.168.x.x:3000）或公网域名。
          </p>
        )}
        {qr ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-border bg-white p-4">
            <svg
              role="img"
              aria-label="AiveOS 手机客户端配对二维码"
              viewBox={`-4 -4 ${qr.size + 8} ${qr.size + 8}`}
              className="size-48 max-w-full"
              shapeRendering="crispEdges"
            >
              <rect x={-4} y={-4} width={qr.size + 8} height={qr.size + 8} fill="#ffffff" />
              <path d={qr.path} fill="#09090b" />
            </svg>
            <span className="break-all text-center font-mono text-[11px] text-zinc-600">{normalizedUrl}</span>
          </div>
        ) : (
          <p className="text-xs text-destructive">请输入有效的 http:// 或 https:// 服务器地址以生成二维码。</p>
        )}
        {pairingUri && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-secondary/40 px-3 py-2">
            <code className="min-w-0 truncate text-[11px] text-foreground/85">{pairingUri}</code>
            <CopyButton getText={() => pairingUri} label="复制配对链接" />
          </div>
        )}
      </div>
    </InfoRow>
  )
}
