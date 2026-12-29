import { evaluateMemoPassphrase, type MemoPassphraseIssue } from '@aiveos/protocol'

export function describePassphraseIssue(issue?: MemoPassphraseIssue): string {
  switch (issue) {
    case 'too_short':
      return '口令长度至少 8 位'
    case 'too_long':
      return '口令长度不能超过 256 位'
    case 'common_weak':
      return '该口令过于常见，请换一个更独特的口令'
    case 'too_repetitive':
      return '字符过于重复，请增加不同的字符'
    case 'sequential_pattern':
      return '不能使用连续数字、字母或键盘连打'
    case 'needs_variety':
      return '8～11 位需包含至少 2 类字符（如字母+数字），或设为 12 位以上'
    default:
      return '口令强度不足'
  }
}

const BAR_COLORS: Record<0 | 1 | 2 | 3, string> = {
  0: 'bg-destructive',
  1: 'bg-amber-400',
  2: 'bg-sky-400',
  3: 'bg-emerald-400',
}

const TEXT_COLORS: Record<0 | 1 | 2 | 3, string> = {
  0: 'text-destructive',
  1: 'text-amber-300',
  2: 'text-sky-300',
  3: 'text-emerald-300',
}

export function MemoPassphraseStrength({ value }: { value: string }) {
  if (!value) {
    return (
      <p className="text-[10px] leading-relaxed text-muted-foreground/80">
        至少 8 位（8～11 位需混合字母和数字等 2 类字符，12 位以上更安全）
      </p>
    )
  }

  const check = evaluateMemoPassphrase(value)
  const filled = check.ok ? check.score + 1 : 1
  const label = !check.ok
    ? `弱 · ${describePassphraseIssue(check.issue)}`
    : check.score === 1
      ? '一般 · 设为 12 位以上更安全'
      : check.score === 2
        ? '较强'
        : '强'

  return (
    <div className="space-y-1">
      <div className="grid grid-cols-4 gap-1" aria-hidden="true">
        {[0, 1, 2, 3].map((idx) => (
          <span
            key={idx}
            className={`h-1 rounded-full transition-colors duration-150 ${
              idx < filled ? BAR_COLORS[check.score] : 'bg-secondary'
            }`}
          />
        ))}
      </div>
      <p className={`text-[10px] leading-snug ${TEXT_COLORS[check.score]}`}>{label}</p>
    </div>
  )
}
