import type { MemoEnvelope, MemoChecklistStats, MemoItem, MemoPassphraseCheck, MemoSummary, MemoTarget } from './memos.js'

export declare function normalizeMemoPath(value: string): string
export declare function memoTargetKey(target: MemoTarget): string
export declare function extractMemoTags(content: string): string[]
export declare function deriveMemoTitle(content: string, explicitTitle?: string | null): string
export declare function memoChecklistStats(content: string): MemoChecklistStats
export declare function summarizeMemo(item: MemoItem): MemoSummary
export declare function toggleMarkdownTaskLine(content: string, taskIndex: number): string
export declare function evaluateMemoPassphrase(raw: string): MemoPassphraseCheck
export declare function memoProofMessage(nonce: string, next?: MemoEnvelope): string
