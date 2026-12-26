import type { ApprovalQuestion } from '@aiveos/protocol'
import { jsonObject } from '../agents/globalJson.js'

interface AgyQuestionField {
  key: string
  otherKey: string
  question: ApprovalQuestion
  optionIds: Map<string, string>
}

/** AGY pairs each numbered choice field with a separate optional text field. */
export function parseAgyQuestions(schema: unknown): AgyQuestionField[] | undefined {
  if (!jsonObject(schema) || !jsonObject(schema.properties)) return undefined
  const { properties } = schema
  const size = Object.keys(properties).length
  if (!size || size % 2 !== 0) return undefined

  const fields: AgyQuestionField[] = []
  for (let index = 1; index <= size / 2; index++) {
    const key = `q${index}`
    const otherKey = `${key}_other`
    const property = properties[key]
    const other = properties[otherKey]
    if (
      !jsonObject(property) ||
      typeof property.title !== 'string' ||
      !property.title.trim() ||
      !jsonObject(other) ||
      other.type !== 'string'
    )
      return undefined

    const multiSelect = property.type === 'array'
    const choices = multiSelect && jsonObject(property.items) ? property.items.anyOf : property.oneOf
    if ((!multiSelect && property.type !== 'string') || !Array.isArray(choices) || choices.length < 2) return undefined

    const options: ApprovalQuestion['options'] = []
    const optionIds = new Map<string, string>()
    for (const choice of choices) {
      if (!jsonObject(choice) || typeof choice.const !== 'string' || typeof choice.title !== 'string') return undefined
      const label = choice.title.trim()
      if (!label || optionIds.has(label)) return undefined
      optionIds.set(label, choice.const)
      const description = typeof choice.description === 'string' ? choice.description : undefined
      options.push({ label, description })
    }
    fields.push({ key, otherKey, question: { question: property.title.trim(), multiSelect, options }, optionIds })
  }
  return fields
}

export function encodeAgyAnswers(fields: AgyQuestionField[], answers: string[][] | undefined) {
  if (!Array.isArray(answers) || answers.length !== fields.length) return undefined
  const content: Record<string, string | string[]> = {}
  for (const [index, { key, otherKey, question, optionIds }] of fields.entries()) {
    const answer = answers[index]
    if (!Array.isArray(answer) || !answer.length || answer.some((value) => typeof value !== 'string' || !value.trim()))
      return undefined
    if (!question.multiSelect && answer.length !== 1) return undefined

    const values = answer.map((value) => value.trim())
    const ids = values.map((value) => optionIds.get(value))
    if (ids.every((id) => id !== undefined)) content[key] = question.multiSelect ? ids : ids[0]
    else if (values.length === 1) content[otherKey] = values[0]
    else return undefined
  }
  return content
}
