import { describe, expect, it } from 'vitest'
import { parsePlanSteps } from './plan'

describe('plan task statuses', () => {
  it('recognizes Markdown and recorded Claude checklists', () => {
    expect(parsePlanSteps('- [x] Read files\r\n[~] Fix issue\r\n- [ ] Verify tests')).toEqual([
      { step: 'Read files', status: 'completed' },
      { step: 'Fix issue', status: 'inProgress' },
      { step: 'Verify tests', status: 'pending' },
    ])
  })

  it('keeps arbitrary Markdown plans available for the full renderer', () => {
    expect(parsePlanSteps('## Implementation\n1. Read the source\n2. Apply the change')).toBeNull()
    expect(parsePlanSteps('')).toBeNull()
  })
})
