import type { FormEvent, ReactNode } from 'react'

export function LoginForm({
  description,
  onSubmit,
  children,
}: {
  description: string
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  children: ReactNode
}) {
  return (
    <main className="app-height safe-top safe-bottom scroll-y px-5">
      <div className="mx-auto flex min-h-full w-full max-w-sm flex-col justify-center py-8">
        <div className="mb-8 text-center">
          <img
            src="/icon-192.png"
            alt=""
            width={64}
            height={64}
            className="mx-auto mb-5 size-16 rounded-2xl border border-border"
          />
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">AiveOS 灵舵</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{description}</p>
        </div>
        <form onSubmit={onSubmit} className="space-y-4 sm:rounded-2xl sm:border sm:border-border sm:bg-card/50 sm:p-6">
          {children}
        </form>
      </div>
    </main>
  )
}
