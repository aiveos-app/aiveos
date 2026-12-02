import { useEffect, useRef, useState } from 'react'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { LoginForm } from '../components/LoginForm'
import { api, ApiError } from '../lib/api'

export default function Login({ onSuccess }: { onSuccess: () => void }) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) inputRef.current?.focus()
  }, [])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !pin) return
    setBusy(true)
    setError(null)
    try {
      await api.login(pin)
      onSuccess()
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError('尝试次数过多，请稍后再试')
      } else if (err instanceof ApiError && err.status === 401) {
        setError('PIN 不正确')
        setPin('')
      } else {
        setError('登录失败，请检查服务器状态')
      }
      inputRef.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <LoginForm description="输入启动日志中的 PIN，连接你的开发机。" onSubmit={submit}>
      <label htmlFor="login-pin" className="block text-sm font-medium text-foreground">
        连接 PIN
      </label>
      <Input
        ref={inputRef}
        id="login-pin"
        type="password"
        autoComplete="current-password"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={pin}
        onChange={(event) => {
          setPin(event.target.value)
          setError(null)
        }}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? 'login-error' : undefined}
        placeholder="PIN"
        className="h-14 rounded-xl bg-secondary px-4 text-center text-xl tracking-[0.24em] md:text-xl dark:bg-secondary"
      />
      {error && (
        <p id="login-error" role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy || !pin} className="tap h-12 w-full rounded-xl text-[15px] font-medium">
        {busy ? '验证中…' : '连接'}
      </Button>
    </LoginForm>
  )
}
