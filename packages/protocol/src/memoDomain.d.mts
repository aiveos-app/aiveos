import type { CascadeMemosQuery, ListMemosQuery, MemoItem, MemoTarget, MemoTargetSnapshot, MemoSummary } from './memos.js'

export declare class MemoStoreError extends Error {
  constructor(message:string,statusCode?:number,details?:Record<string,unknown>)
  readonly statusCode:number
  readonly details?:Record<string,unknown>
}
export declare function validateTarget(raw:unknown): MemoTarget
export declare function validateSnapshot(raw:unknown): MemoTargetSnapshot | undefined
export declare function validateTitle(raw:unknown): string | undefined
export declare function validateContent(raw:unknown): string
export declare function sortMemos(a: MemoItem | MemoSummary,b: MemoItem | MemoSummary): number
export declare function filterMemos<T extends MemoItem | MemoSummary>(items:Iterable<T>,query:ListMemosQuery):T[]
export declare function buildCascadeResult<T extends MemoItem | MemoSummary>(items:Iterable<T>,query:CascadeMemosQuery):Record<'session'|'project'|'runner',T[]>
