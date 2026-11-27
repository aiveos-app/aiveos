import type { PlanStep } from '@aiveos/protocol'

/** Historical plans are often saved as Claude's bare checkboxes or Markdown tasks. */
export function parsePlanSteps(text: string): PlanStep[] | null {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim())
  if (!lines.length) return null
  const steps: PlanStep[] = []
  for (const line of lines) {
    const match = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?\[([ xX~])\]\s+(.+)$/.exec(line)
    if (!match) return null
    steps.push({
      step: match[2],
      status: match[1].toLowerCase() === 'x' ? 'completed' : match[1] === '~' ? 'inProgress' : 'pending',
    })
  }
  return steps
}
