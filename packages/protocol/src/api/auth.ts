/** Authentication, pairing, QR login, push token, and session DTOs. */

export interface LoginRequest {
  pin: string
}

export interface LoginResponse {
  ok: true
  expiresAt: number
  /** Returned only when the client requests Bearer token auth (`X-AiveOS-Auth: bearer`). */
  token?: string
}

export interface MediaTicketResponse {
  ticket: string
  expiresAt: number
}

export interface PairingCodeResponse {
  code: string
  expiresAt: number
}

export interface PairingExchangeRequest {
  code: string
}

export interface QrLoginChallengeResponse {
  id: string
  secret: string
  expiresAt: number
}

export interface QrLoginPollResponse {
  status: 'pending' | 'approved' | 'expired'
  expiresAt?: number
}

export interface PushTokenRequest {
  platform: 'android' | 'ios'
  token: string
  deviceId?: string
}

export type AuthSessionVia = 'pin' | 'pairing' | 'qr'

export interface AuthSessionInfo {
  id: string
  /** Friendly device label derived from client header or User-Agent. */
  label: string
  via: AuthSessionVia
  ip?: string
  createdAt: number
  lastSeenAt: number
  expiresAt: number
  current: boolean
}

export interface AuthSessionsResponse {
  data: AuthSessionInfo[]
}

export interface MeResponse {
  authenticated: boolean
  sessionId?: string
  sessionVia?: AuthSessionVia
}
