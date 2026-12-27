/**
 * Backward tail reader for Claude Code JSONL transcripts.
 *
 * Reads only as much of the file tail as needed to satisfy `neededPrompts` (or
 * reach `anchorUuid`), preserving segments across `compact_boundary` markers.
 */
import fs from 'node:fs'
import { retryDetails } from './retry.js'
import { isUserPrompt, orderTranscript } from './transcriptOrder.js'

/** First backward read; doubles until it holds enough turns. */
const TAIL_WINDOW_START = 512 * 1024

/** The SDK's final filter: only conversational entries the UI renders. */
function isTranscriptMessage(message: any): boolean {
  if (message?.type !== 'user' && message?.type !== 'assistant' && !retryDetails(message)) return false
  return !message.isSidechain && !message.isMeta && !message.teamName
}

function parseTranscriptChunk(text: string): any[] {
  const entries: any[] = []
  const lines = text.split('\n')
  for (const line of lines) {
    if (!line) continue
    let message: any
    try {
      message = JSON.parse(line)
    } catch {
      // A truncated or corrupt line is not worth failing the whole
      // transcript over; the next window (if any) only moves backwards.
      continue
    }
    if (
      typeof message?.uuid === 'string' &&
      (message.type === 'user' ||
        message.type === 'assistant' ||
        message.type === 'progress' ||
        message.type === 'system' ||
        message.type === 'attachment')
    ) {
      entries.push(message)
    }
  }
  return entries
}

/**
 * Read the newest `neededPrompts` turns off the end of a JSONL transcript,
 * including everything before earlier context compactions.
 *
 * Works backwards in a window that doubles until it holds enough prompts, so
 * the cost is proportional to the history actually returned, not to the file.
 * The window starts at an arbitrary byte, so when it does not begin at offset
 * 0 its first line is dropped (it is a fragment); that is also why the read is
 * done through a Buffer — a multi-byte character cut at the boundary is in the
 * dropped line, not in the JSON we parse.
 *
 * A `compact_boundary` is NOT a scope here. The SDK treats it that way (its
 * small-file chain walk never reaches the old roots, and its large-file path
 * explicitly returns the buffer after the last one), which is exactly why
 * pre-compaction turns were invisible. Instead, the entries between two
 * boundaries form one segment, each segment is ordered on its own — the parent
 * chain breaks at the boundary, whose `parentUuid` is null — and the segments
 * are concatenated oldest to newest. `orderTranscript` must run once per
 * segment: given all of them at once it walks only the newest leaf and drops
 * every older chain (measured: 55 prompts collapse to 4).
 *
 * The boundary entry is returned as a marker between segments and is never
 * passed to `orderTranscript`, so its preserved-message splice does not run.
 * That is deliberate: preserved uuids live in the PREVIOUS segment and are
 * already shown there; splicing them into this one would show them twice. Do
 * not add them back.
 *
 * `truncated` means content older than the returned messages exists, which is
 * the `Transcript.hasMore` signal. Returns raw JSONL entries in conversation
 * order: user/assistant frames filtered the way the SDK filters (no
 * sidechain/meta/team), plus the boundary markers `buildTurns` turns into
 * compaction items.
 */
export async function readTranscriptMessages(
  file: string,
  size: number,
  neededPrompts: number,
  anchorUuid?: string,
): Promise<{ messages: any[]; truncated: boolean }> {
  if (neededPrompts <= 0) return { messages: [], truncated: size > 0 }
  // A caller with no limit asks for the whole transcript. Starting at `size`
  // skips the doubling passes, which would otherwise parse most of the file
  // again on every step to answer the same question.
  let window = neededPrompts === Number.POSITIVE_INFINITY ? size : Math.min(size, TAIL_WINDOW_START)
  let prevStart = size
  let carry: Buffer | null = null
  let entries: any[] = []
  const handle = await fs.promises.open(file, 'r')
  try {
    for (;;) {
      const start = size - window
      const toRead = prevStart - start
      let chunk: Buffer
      if (toRead > 0) {
        const buffer = Buffer.allocUnsafe(toRead)
        let read = 0
        while (read < toRead) {
          const { bytesRead } = await handle.read(buffer, read, toRead - read, start + read)
          if (bytesRead === 0) break
          read += bytesRead
        }
        chunk = read === toRead ? buffer : buffer.subarray(0, read)
      } else {
        chunk = Buffer.alloc(0)
      }
      prevStart = start

      // Combine the newly read left range with any unfinished head line bytes
      // carried from the previous pass so split UTF-8 characters remain intact.
      const combined: Buffer = carry ? Buffer.concat([chunk, carry]) : chunk
      let completeBytes: Buffer
      if (start > 0) {
        const newline = combined.indexOf(0x0a)
        if (newline < 0) {
          // A single line longer than the whole window; hold raw bytes and widen.
          carry = combined
          window = Math.min(size, window * 2)
          continue
        }
        carry = combined.subarray(0, newline)
        completeBytes = combined.subarray(newline + 1)
      } else {
        carry = null
        completeBytes = combined
      }

      const prepended = parseTranscriptChunk(completeBytes.toString('utf8'))
      entries = entries.length > 0 ? prepended.concat(entries) : prepended

      // One segment per compact boundary: everything before the first
      // boundary, then everything after it up to the next one, and so on. The
      // boundary entry is NOT put in either segment — it is emitted as a
      // marker below. Passing it to `orderTranscript` would re-run its
      // preserved-message splice and show those entries a second time.
      const segments: any[][] = [[]]
      const boundaries: any[] = []
      for (const message of entries) {
        if (message.type === 'system' && message.subtype === 'compact_boundary') {
          boundaries.push(message)
          segments.push([])
        } else {
          segments[segments.length - 1].push(message)
        }
      }

      const messages: any[] = []
      for (let i = 0; i < segments.length; i++) {
        // The boundary happened before everything in this segment, so it is
        // emitted first. An empty segment (two boundaries in a row, or the
        // transcript starting with one) still contributes its marker.
        if (i > 0) messages.push(boundaries[i - 1])
        const segment = segments[i]
        const ordered = orderTranscript(segment)
        // A chain that cannot be reconstructed inside the window must not
        // blank the transcript; fall back to the entries themselves.
        const visible = ordered.length > 0 ? ordered.filter(isTranscriptMessage) : segment.filter(isTranscriptMessage)
        for (const entry of visible) messages.push(entry)
      }

      let prompts = 0
      for (const message of messages) if (isUserPrompt(message)) prompts++

      // Only "enough prompts" or "the window covers the whole file" ends the
      // read. A boundary no longer does — the history on the other side of it
      // is exactly what this reader exists to return.
      if (anchorUuid) {
        if (messages.some((message) => message.uuid === anchorUuid) || start === 0) {
          return { messages, truncated: start > 0 }
        }
      } else if (prompts >= neededPrompts || start === 0) {
        // Drop whole turns before the requested window so `buildTurns` yields
        // exactly what was asked for. Starting at a prompt (never inside a
        // turn) is what keeps the first returned turn complete.
        let cut = 0
        if (prompts > neededPrompts) {
          let skip = prompts - neededPrompts
          for (let i = 0; i < messages.length; i++) {
            if (!isUserPrompt(messages[i])) continue
            if (skip === 0) {
              cut = i
              break
            }
            skip--
          }
        } else if (start > 0) {
          // The window began inside a turn, leaving its head without a prompt.
          // Advance to the first prompt so `buildTurns` does not invent a
          // promptless turn and shift the cursor's turn count. (When the
          // window covers the file, a leading non-prompt frame is simply how
          // the transcript starts and must be kept.)
          const firstPrompt = messages.findIndex(isUserPrompt)
          if (firstPrompt > 0) cut = firstPrompt
        }
        return {
          messages: messages.slice(cut),
          truncated: prompts > neededPrompts || start > 0,
        }
      }

      window = Math.min(size, window * 2)
    }
  } finally {
    await handle.close()
  }
}
