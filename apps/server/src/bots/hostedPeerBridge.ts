import type { Frame } from '../distributed/wire.js'

export interface HostedPeerChannel {
  send(frame: Frame): boolean
  close(): void
}

export type HostedPeerOpener = (
  targetRunnerId: string,
  callbacks: {
    onOpen: (channel: HostedPeerChannel) => void
    onFrame: (frame: Frame) => void
    onClose: (reason?: string) => void
  },
) => () => void

let activeOpener: HostedPeerOpener | undefined

export function registerHostedPeerOpener(opener?: HostedPeerOpener): void {
  activeOpener = opener
}

export function getHostedPeerOpener(): HostedPeerOpener | undefined {
  return activeOpener
}
