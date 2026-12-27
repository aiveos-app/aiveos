import type { FastifyInstance } from 'fastify'
import type { WebPushConfigResponse, WebPushPrefsUpdateRequest, WebPushSubscriptionInput } from '@aiveos/protocol'
import type { Config } from '../config.js'
import type { WebPushService } from '../push/webPushService.js'
import { requireAuth } from './guards.js'

export function registerWebPushRoutes(app: FastifyInstance, config: Config, pushService: WebPushService): void {
  const auth = { preHandler: requireAuth(config) }

  app.get('/api/push/config', auth, async (_req, reply): Promise<WebPushConfigResponse> => {
    reply.header('cache-control', 'no-store')
    return {
      supported: true,
      publicKey: pushService.getPublicKey(),
      subscriptionCount: pushService.subscriptionCount(),
    }
  })

  app.post<{ Body: Partial<WebPushSubscriptionInput> }>('/api/push/subscribe', auth, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    return pushService.subscribe(req.body ?? {})
  })

  app.delete<{ Body: { endpoint?: string } }>('/api/push/subscribe', auth, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    return pushService.unsubscribe(req.body?.endpoint ?? '')
  })

  app.patch<{ Body: Partial<WebPushPrefsUpdateRequest> }>('/api/push/prefs', auth, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    return pushService.updatePrefs(req.body?.endpoint ?? '', req.body?.prefs ?? {})
  })

  app.post('/api/push/test', auth, async (_req, reply) => {
    reply.header('cache-control', 'no-store')
    return pushService.notify({
      kind: 'test',
      title: 'AiveOS 推送测试',
      body: 'PWA Web Push 已连接，任务完成或待审批时会提醒你。',
      tag: `aiveos:test:${Date.now()}`,
      url: '/',
      ts: Date.now(),
    })
  })
}
