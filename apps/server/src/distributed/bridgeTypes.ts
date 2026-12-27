export interface BridgeOptions {
  hubUrl: string
  runnerId: string
  token: string
  localUrl: string
  serviceToken: string
  /** Explicit trust anchors replace the connection's default public CA list. */
  ca?: Buffer
  onStatus?: (status: string) => void
}
