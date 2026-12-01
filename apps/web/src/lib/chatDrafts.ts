import type { PreparedImage } from './image'

// Session views can be evicted from the cache while a prompt is being edited.
export const chatDrafts = new Map<string, { text: string; images: PreparedImage[] }>()

export function clearChatDrafts() {
  chatDrafts.clear()
}
