import { Bot } from 'lucide-react'
import codex from '../assets/providers/codex.png'
import codexLight from '../assets/providers/codex-light.png'
import claude from '../assets/providers/claude.png'
import opencode from '../assets/providers/opencode.png'
import antigravity from '../assets/providers/antigravity.png'

const icons: Record<string, string> = { codex, claude, opencode, antigravity }

/**
 * Codex: official OpenAI.Codex Windows package, 96px unplated light/dark icons.
 * Claude: https://claude.com/icon.png
 * OpenCode: https://opencode.ai/favicon-96x96-v3.png
 * Antigravity: https://antigravity.google/assets/image/antigravity-logo.png
 */
export default function ProviderIcon({ provider, className = 'size-4' }: { provider?: string; className?: string }) {
  const src = provider ? icons[provider] : undefined
  if (!src)
    return <Bot aria-hidden="true" className={`${className} shrink-0 text-muted-foreground`} strokeWidth={1.6} />
  return (
    <span aria-hidden="true" className={`inline-flex shrink-0 items-center justify-center ${className}`}>
      {provider === 'codex' ? (
        <>
          <img src={codexLight} alt="" className="size-full object-contain dark:hidden" />
          <img src={src} alt="" className="hidden size-full object-contain dark:block" />
        </>
      ) : (
        <img src={src} alt="" className="size-full object-contain" />
      )}
    </span>
  )
}
