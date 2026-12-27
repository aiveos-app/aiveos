import { create } from 'zustand'
import type { ArtifactAnnotation, SessionArtifact } from './artifacts'
import { registerLogoutCleanup } from './runtime'

export type ArtifactApprovalState = 'pending' | 'approved' | 'changesRequested'

interface ArtifactEntryState {
  annotations: ArtifactAnnotation[]
  approvalState: ArtifactApprovalState
}

interface ArtifactReviewStore {
  entries: Record<string, ArtifactEntryState>
  snapshots: Record<string, SessionArtifact>
  setSnapshot: (key: string, artifact: SessionArtifact) => void
  addAnnotation: (key: string, annotation: Omit<ArtifactAnnotation, 'id' | 'createdAt'>) => void
  removeAnnotation: (key: string, annotationId: string) => void
  clearAnnotations: (key: string) => void
  setApprovalState: (key: string, state: ArtifactApprovalState) => void
}

const EMPTY_ENTRY: ArtifactEntryState = { annotations: [], approvalState: 'pending' }

export function artifactStoreKey(runnerId: string | undefined, threadId: string, artifactId: string): string {
  return JSON.stringify([runnerId ?? '', threadId, artifactId])
}

export const useArtifactReviewStore = create<ArtifactReviewStore>((set) => ({
  entries: {},
  snapshots: {},

  setSnapshot: (key, artifact) =>
    set((state) => {
      const prev = state.snapshots[key]
      if (prev && prev.latest.id === artifact.latest.id && prev.revisions.length === artifact.revisions.length) {
        return state
      }
      return { snapshots: { ...state.snapshots, [key]: artifact } }
    }),

  addAnnotation: (key, input) =>
    set((state) => {
      const current = state.entries[key] ?? EMPTY_ENTRY
      const annotation: ArtifactAnnotation = {
        ...input,
        id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: Date.now(),
      }
      return {
        entries: {
          ...state.entries,
          [key]: { ...current, annotations: [...current.annotations, annotation] },
        },
      }
    }),

  removeAnnotation: (key, annotationId) =>
    set((state) => {
      const current = state.entries[key]
      if (!current) return state
      return {
        entries: {
          ...state.entries,
          [key]: {
            ...current,
            annotations: current.annotations.filter((item) => item.id !== annotationId),
          },
        },
      }
    }),

  clearAnnotations: (key) =>
    set((state) => {
      const current = state.entries[key]
      if (!current || current.annotations.length === 0) return state
      return {
        entries: {
          ...state.entries,
          [key]: { ...current, annotations: [] },
        },
      }
    }),

  setApprovalState: (key, approvalState) =>
    set((state) => {
      const current = state.entries[key] ?? EMPTY_ENTRY
      return {
        entries: {
          ...state.entries,
          [key]: { ...current, approvalState },
        },
      }
    }),
}))

export function emptyArtifactEntry(): ArtifactEntryState {
  return EMPTY_ENTRY
}

registerLogoutCleanup(() => {
  useArtifactReviewStore.setState({ entries: {}, snapshots: {} })
})
