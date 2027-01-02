import { Fragment } from 'react'

/**
 * Renders `text` with case-insensitive occurrences of `query` softly highlighted.
 * Pure, regex-free (avoids escaping pitfalls and ReDoS on arbitrary user input).
 */
export default function HighlightText({ text, query }: { text: string; query?: string }) {
  const needle = query?.trim()
  if (!needle) return <>{text}</>

  const lowerText = text.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const parts: Array<{ value: string; match: boolean; offset: number }> = []
  let cursor = 0

  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerNeedle, cursor)
    if (idx === -1) {
      parts.push({ value: text.slice(cursor), match: false, offset: cursor })
      break
    }
    if (idx > cursor) {
      parts.push({ value: text.slice(cursor, idx), match: false, offset: cursor })
    }
    parts.push({ value: text.slice(idx, idx + needle.length), match: true, offset: idx })
    cursor = idx + needle.length
  }

  if (parts.length <= 1 && !parts[0]?.match) return <>{text}</>

  return (
    <>
      {parts.map((part) =>
        part.match ? (
          <mark key={part.offset} className="rounded-[3px] bg-unread/25 px-0.5 text-foreground">
            {part.value}
          </mark>
        ) : (
          <Fragment key={part.offset}>{part.value}</Fragment>
        ),
      )}
    </>
  )
}
