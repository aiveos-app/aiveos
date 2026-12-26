import type { UpdateReleaseInfo } from '@aiveos/protocol'
import { ExternalLink } from 'lucide-react'

function releasePageUrl(release: UpdateReleaseInfo): string | null {
  if (typeof release.detailsUrl !== 'string' || !release.detailsUrl.startsWith('https://github.com/')) return null
  // Older servers pointed rolling `latest` updates at `/commit/<sha>`. Rewrite
  // those links to the GitHub Release page so users read release notes instead
  // of a raw code diff.
  const commitMatch = /^(https:\/\/github\.com\/[^/]+\/[^/]+)\/commit\/[0-9a-f]+(?:\/)?$/i.exec(release.detailsUrl)
  if (commitMatch) {
    const tag = release.tag || (release.channel === 'latest' ? 'latest' : '')
    return tag ? `${commitMatch[1]}/releases/tag/${encodeURIComponent(tag)}` : `${commitMatch[1]}/releases`
  }
  return release.detailsUrl
}

export default function UpdateReleaseLink({
  release,
  className = '',
}: {
  release: UpdateReleaseInfo | null | undefined
  className?: string
}) {
  const href = release ? releasePageUrl(release) : null
  if (!href) return null

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-1 rounded text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring ${className}`}
    >
      查看更新说明
      <ExternalLink aria-hidden="true" className="size-3" />
    </a>
  )
}
