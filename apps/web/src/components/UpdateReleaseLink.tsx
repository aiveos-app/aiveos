import type { UpdateReleaseInfo } from '@aiveos/protocol'
import { ExternalLink } from 'lucide-react'

export default function UpdateReleaseLink({
  release,
  className = '',
}: {
  release: UpdateReleaseInfo | null | undefined
  className?: string
}) {
  if (!release || typeof release.detailsUrl !== 'string' || !release.detailsUrl.startsWith('https://github.com/'))
    return null

  return (
    <a
      href={release.detailsUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-1 rounded text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring ${className}`}
    >
      {release.channel === 'latest' ? '查看构建提交' : '查看更新说明'}
      <ExternalLink aria-hidden="true" className="size-3" />
    </a>
  )
}
