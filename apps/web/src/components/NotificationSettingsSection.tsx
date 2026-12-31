import { useCallback, useEffect, useState } from 'react'
import { Bell, BellOff, BellRing, Check, LoaderCircle, Smartphone, Volume2 } from 'lucide-react'
import { Button } from './ui/button'
import { useNotificationPrefs } from '../lib/notificationPrefs'
import { playNotificationTone } from '../lib/notificationSound'
import { workbenchRuntime } from '../lib/runtime'
import {
  desktopNotificationPermission,
  desktopNotificationSupported,
  requestDesktopNotificationPermission,
  sendTestDesktopNotification,
} from '../lib/notifications'
import {
  disableWebPush,
  enableWebPush,
  readWebPushState,
  sendTestWebPush,
  syncWebPushPrefs,
  type WebPushState,
} from '../lib/webPush'

const DURATION_OPTIONS = [
  { value: 0, label: '每次完成都提醒' },
  { value: 10, label: '耗时 ≥ 10 秒' },
  { value: 30, label: '耗时 ≥ 30 秒' },
  { value: 60, label: '耗时 ≥ 60 秒' },
]

function ToggleRow({
  label,
  description,
  checked,
  disabled,
  embedded,
  onToggle,
}: {
  label: string
  description?: string
  checked: boolean
  disabled?: boolean
  embedded: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className={`flex w-full items-center justify-between gap-3 text-left transition-colors hover:bg-secondary/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50 ${
        embedded ? 'min-h-11 px-3 py-2 text-[13px]' : 'min-h-14 px-4 py-3 text-sm'
      }`}
    >
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-foreground">{label}</span>
        {description && <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>}
      </span>
      <span
        className={`flex size-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
          checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background'
        }`}
      >
        {checked && <Check aria-hidden="true" className="size-3.5" strokeWidth={2.4} />}
      </span>
    </button>
  )
}

export default function NotificationSettingsSection({ embedded }: { embedded: boolean }) {
  const nativeNotifications = workbenchRuntime().nativeNotifications === true
  const prefs = useNotificationPrefs((s) => s.prefs)
  const update = useNotificationPrefs((s) => s.update)
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    desktopNotificationPermission(),
  )
  const [pushState, setPushState] = useState<WebPushState | null>(null)
  const [pushLoading, setPushLoading] = useState(!nativeNotifications)
  const [pushBusy, setPushBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)

  const refreshPush = useCallback(async () => {
    if (nativeNotifications) return
    setPushLoading(true)
    try {
      setPushState(await readWebPushState())
    } finally {
      setPushLoading(false)
    }
  }, [nativeNotifications])

  useEffect(() => {
    if (nativeNotifications) return
    setPermission(desktopNotificationPermission())
    void refreshPush()
  }, [nativeNotifications, refreshPush])

  async function toggleDesktop() {
    setFeedback(null)
    if (prefs.desktopEnabled) {
      update({ desktopEnabled: false })
      return
    }
    const perm = await requestDesktopNotificationPermission()
    setPermission(perm)
    if (perm === 'granted') {
      update({ desktopEnabled: true })
      setFeedback({ tone: 'info', text: '已开启桌面通知。' })
    } else if (perm === 'denied') {
      setFeedback({ tone: 'error', text: '浏览器已拦截通知权限，请在地址栏站点设置中手动允许。' })
    } else {
      setFeedback({ tone: 'error', text: '当前环境不支持或未授予桌面通知权限。' })
    }
  }

  async function toggleWebPush() {
    if (pushBusy) return
    setPushBusy(true)
    setFeedback(null)
    try {
      if (pushState?.subscribed) {
        const next = await disableWebPush()
        setPushState(next)
        setFeedback({ tone: 'info', text: '已取消本设备的 PWA Web Push 订阅。' })
      } else {
        const next = await enableWebPush()
        setPushState(next)
        setPermission(desktopNotificationPermission())
        setFeedback({ tone: 'info', text: '已开启 PWA Web Push 推送。' })
      }
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : '操作失败' })
    } finally {
      setPushBusy(false)
    }
  }

  async function handleTestPush() {
    if (pushBusy) return
    setPushBusy(true)
    setFeedback(null)
    try {
      const res = await sendTestWebPush()
      if (res.sent > 0) {
        setFeedback({ tone: 'info', text: `已向 ${res.sent} 台已订阅设备发送测试推送。` })
      } else {
        setFeedback({ tone: 'error', text: '当前没有可送达的推送订阅，请先在本设备开启 PWA 推送。' })
      }
      void refreshPush()
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : '发送测试推送失败' })
    } finally {
      setPushBusy(false)
    }
  }

  function handleTestDesktop() {
    setFeedback(null)
    const result = sendTestDesktopNotification()
    if (result.notified && result.sounded) setFeedback({ tone: 'info', text: '已触发桌面测试通知并播放提示音。' })
    else if (result.notified) setFeedback({ tone: 'info', text: '已触发桌面测试通知。' })
    else if (result.sounded) setFeedback({ tone: 'info', text: '已播放提示音（桌面通知未开启或未授权）。' })
    else setFeedback({ tone: 'error', text: '请先开启桌面通知或提示音后再测试。' })
  }

  const desktopSupported = desktopNotificationSupported()
  const permBadge =
    permission === 'granted'
      ? { label: '已授权', tone: 'text-success' }
      : permission === 'denied'
        ? { label: '已拦截', tone: 'text-destructive' }
        : permission === 'unsupported'
          ? { label: '不支持', tone: 'text-muted-foreground' }
          : { label: '未授权', tone: 'text-warning' }

  const canSubscribePush = Boolean(pushState?.browserSupported && pushState.secureContext && pushState.serverSupported)

  const updateEventPref = (
    patch: Partial<Pick<typeof prefs, 'onApproval' | 'onCompleted' | 'onError' | 'minDurationSec'>>,
  ) => {
    update(patch)
    const next = { ...prefs, ...patch }
    if (pushState?.subscribed) {
      void syncWebPushPrefs({
        onApproval: next.onApproval,
        onCompleted: next.onCompleted,
        onError: next.onError,
        minDurationSec: next.minDurationSec,
      })
    }
  }

  return (
    <div className="divide-y divide-border/70">
      <div className={`flex flex-wrap items-center justify-between gap-2 ${embedded ? 'px-3 py-2.5' : 'px-4 py-3'}`}>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {nativeNotifications ? (
            <>
              <BellRing aria-hidden="true" className="size-4 text-primary" />
              <span>系统通知已由原生客户端接管</span>
            </>
          ) : (
            <>
              {prefs.desktopEnabled ? (
                <BellRing aria-hidden="true" className="size-4 text-primary" />
              ) : (
                <BellOff aria-hidden="true" className="size-4" />
              )}
              <span>浏览器通知权限：</span>
              <span className={`font-medium ${permBadge.tone}`}>{permBadge.label}</span>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              playNotificationTone('test')
              setFeedback({ tone: 'info', text: '已试听提示音。' })
            }}
          >
            <Volume2 aria-hidden="true" className="size-3.5" />
            试听提示音
          </Button>
          {!nativeNotifications && (
            <Button type="button" variant="outline" size="sm" onClick={handleTestDesktop}>
              <Bell aria-hidden="true" className="size-3.5" />
              测试提醒
            </Button>
          )}
        </div>
      </div>

      {feedback && (
        <p
          role="status"
          className={`text-xs ${embedded ? 'px-3 py-2' : 'px-4 py-2.5'} ${
            feedback.tone === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-primary/8 text-primary'
          }`}
        >
          {feedback.text}
        </p>
      )}

      {!nativeNotifications && (
        <ToggleRow
          label="桌面通知"
          description={
            desktopSupported
              ? '在等待审批、任务完成或执行出错时弹出系统桌面通知，点击直达对应会话。'
              : '当前浏览器环境不支持桌面通知。'
          }
          checked={prefs.desktopEnabled && permission === 'granted'}
          disabled={!desktopSupported}
          embedded={embedded}
          onToggle={() => void toggleDesktop()}
        />
      )}

      <ToggleRow
        label="提示音"
        description="按事件类型播放轻柔提示音（待审批、任务完成、执行出错各有区分）。"
        checked={prefs.soundEnabled}
        embedded={embedded}
        onToggle={() => update({ soundEnabled: !prefs.soundEnabled })}
      />

      <ToggleRow
        label="仅在后台或非当前会话时提醒"
        description="正在查看该会话时不打扰；切到其他窗口、标签页或手机锁屏时才提醒。"
        checked={prefs.onlyWhenBackground}
        embedded={embedded}
        onToggle={() => update({ onlyWhenBackground: !prefs.onlyWhenBackground })}
      />

      {!nativeNotifications && (
        <div className={embedded ? 'px-3 py-2.5' : 'px-4 py-3'}>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Smartphone aria-hidden="true" className="size-4 text-muted-foreground" />
              <span
                className={
                  embedded ? 'text-[13px] font-medium text-foreground' : 'text-sm font-medium text-foreground'
                }
              >
                PWA 后台推送（Web Push）
              </span>
            </div>
            {pushLoading ? (
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin text-muted-foreground" />
            ) : (
              <span className="text-xs text-muted-foreground tabular-nums">
                已订阅设备：{pushState?.subscriptionCount ?? 0}
              </span>
            )}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {pushState?.reason ??
              '关闭浏览器或手机锁屏时仍能收到待审批与完成提醒；审批在电脑端处理后会自动撤回手机通知。'}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={pushState?.subscribed ? 'outline' : 'default'}
              disabled={pushBusy || pushLoading || !canSubscribePush}
              onClick={() => void toggleWebPush()}
            >
              {pushBusy ? '处理中…' : pushState?.subscribed ? '取消本设备订阅' : '在本设备开启推送'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                pushBusy || pushLoading || !pushState?.serverSupported || (pushState?.subscriptionCount ?? 0) === 0
              }
              onClick={() => void handleTestPush()}
            >
              发送测试推送
            </Button>
          </div>
        </div>
      )}

      <ToggleRow
        label="待审批与等待回答"
        description="Agent 请求命令/文件授权或提出问题时立即提醒（推荐开启）。"
        checked={prefs.onApproval}
        embedded={embedded}
        onToggle={() => updateEventPref({ onApproval: !prefs.onApproval })}
      />

      <ToggleRow
        label="任务完成"
        description="Agent 完成本轮执行后提醒查看结果。"
        checked={prefs.onCompleted}
        embedded={embedded}
        onToggle={() => updateEventPref({ onCompleted: !prefs.onCompleted })}
      />

      <ToggleRow
        label="执行出错"
        description="回合运行失败或异常中止时提醒。"
        checked={prefs.onError}
        embedded={embedded}
        onToggle={() => updateEventPref({ onError: !prefs.onError })}
      />

      {prefs.onCompleted && (
        <div className={`flex flex-wrap items-center justify-between gap-2 ${embedded ? 'px-3 py-2.5' : 'px-4 py-3'}`}>
          <div>
            <div
              className={embedded ? 'text-[13px] font-medium text-foreground' : 'text-sm font-medium text-foreground'}
            >
              完成提醒门槛
            </div>
            <div className="text-xs text-muted-foreground">过滤极短对话，仅在较长任务结束时提醒。</div>
          </div>
          <select
            aria-label="完成提醒门槛"
            value={prefs.minDurationSec}
            onChange={(event) => updateEventPref({ minDurationSec: Number(event.target.value) })}
            className="h-8 rounded-md border border-input bg-secondary px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {DURATION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  )
}
