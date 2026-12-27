import { createContext } from 'react'
import type { FileRef } from '../lib/fileLink'

export interface MarkdownProps {
  text: string
  /**
   * The session's working directory — what the agent's relative links are
   * relative to. Without it they are not file links and are left alone.
   */
  cwd?: string | null
  /** Given, a file reference opens in the app instead of on the page's origin. */
  onOpenFile?: (ref: FileRef) => void
}

export const ImageScope = createContext<Omit<MarkdownProps, 'text'>>({})
export const InsideLink = createContext(false)
