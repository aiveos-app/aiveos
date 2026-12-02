export const HOSTED_VERSION: 1
export const HOSTED_CHANNEL: string
export const HOSTED_FRAME_LIMIT: number

export interface HostedIceServer {
  urls: string
  username?: string
  credential?: string
}

export interface HostedPairing {
  endpoint: string
  runnerId: string
  secret: string
}

export interface HostedOffer {
  type: 'offer'
  id: string
  sdp: string
  relay: boolean
  iceServers: HostedIceServer[]
}

export type HostedToRunner = HostedOffer | { type: 'close'; id: string } | { type: 'registered' }
export type HostedFromRunner =
  | { type: 'answer'; id: string; sdp: string }
  | { type: 'close'; id: string }

export interface ChannelAdapter {
  readonly readyState: string
  readonly bufferedAmount: number
  bufferedAmountLowThreshold: number
  send(message: ArrayBuffer): void
  close(): void
  onOpen(callback: () => void): void
  onClose(callback: () => void): void
  onDrain(callback: () => void): void
  onMessage(callback: (message: ArrayBuffer | Uint8Array) => void): void
}

export function connectFramedChannel(
  channel: ChannelAdapter,
  onFrame: (frame: string) => void,
  onClose: () => void,
): { send(frame: unknown): boolean; close(): void }

