import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Config } from '../config.js'
import { requireAuth } from './guards.js'
import { workspaceAccessRoots, WorkspaceError } from '../files/workspace.js'
import {
  gitBranches,
  gitCheckout,
  gitCommit,
  gitCreateWorktree,
  gitDiscard,
  gitDiffSnapshot,
  gitFetch,
  gitPull,
  gitPush,
  gitRemoveWorktree,
  gitStage,
  gitStageHunk,
  gitWorktreeTarget,
  gitStatus,
  gitUnstage,
  gitWorktrees,
} from '../files/git.js'
import { gitCommitDiff, gitLog } from '../files/gitHistory.js'

export function registerGitRoutes(app: FastifyInstance, config: Config): void {
  const auth = { preHandler: requireAuth(config) }
  const accessRoots = () => workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess)
  const defaultRoot = () => config.workspaceDefaultCwd ?? config.workspaceRoots[0] ?? ''

  const wrap = async <T>(fn: () => Promise<T>, reply: FastifyReply): Promise<T | undefined> => {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof WorkspaceError) {
        reply.code(err.status).send(err.code ? { error: err.message, code: err.code } : { error: err.message })
        return undefined
      }
      throw err
    }
  }

  app.get<{ Querystring: { root?: string } }>('/api/git/status', auth, async (req, reply) => {
    const root = req.query.root || defaultRoot()
    return wrap(() => gitStatus(accessRoots(), root), reply)
  })

  app.get<{ Querystring: { root?: string; path?: string; staged?: string } }>(
    '/api/git/diff',
    auth,
    async (req, reply) => {
      const root = req.query.root || defaultRoot()
      const staged = req.query.staged === 'true' ? true : req.query.staged === 'false' ? false : undefined
      return wrap(
        () => gitDiffSnapshot(accessRoots(), root, { path: req.query.path, staged, includeUntracked: staged !== true }),
        reply,
      )
    },
  )

  app.get<{ Querystring: { root?: string; limit?: string; skip?: string; all?: string } }>(
    '/api/git/log',
    auth,
    async (req, reply) => {
      const root = req.query.root || defaultRoot()
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined
      const skip = req.query.skip !== undefined ? Number(req.query.skip) : undefined
      const all = req.query.all === 'true' || req.query.all === '1'
      return wrap(() => gitLog(accessRoots(), root, { limit, skip, all }), reply)
    },
  )

  app.get<{ Querystring: { root?: string; hash?: string; path?: string } }>(
    '/api/git/commit-diff',
    auth,
    async (req, reply) => {
      const root = req.query.root || defaultRoot()
      const hash = req.query.hash?.trim()
      if (!hash) return reply.code(400).send({ error: 'hash is required' })
      return wrap(() => gitCommitDiff(accessRoots(), root, hash, req.query.path), reply)
    },
  )

  app.post<{ Body: { root?: string; path: string; hunk: string } }>('/api/git/stage-hunk', auth, async (req, reply) => {
    const { root, path, hunk } = req.body ?? {}
    if (typeof path !== 'string' || typeof hunk !== 'string' || !hunk)
      return reply.code(400).send({ error: '请选择一个改动块' })
    return wrap(async () => {
      await gitStageHunk(accessRoots(), root || defaultRoot(), path, hunk)
      return { ok: true }
    }, reply)
  })
  app.get<{ Querystring: { root?: string; branch: string; path?: string } }>(
    '/api/git/worktree-target',
    auth,
    async (req, reply) => {
      const { root, branch, path } = req.query
      return wrap(() => gitWorktreeTarget(accessRoots(), root || defaultRoot(), branch || '', path), reply)
    },
  )
  app.post<{ Body: { root?: string; paths?: string[]; all?: boolean } }>('/api/git/stage', auth, async (req, reply) => {
    const root = req.body?.root || defaultRoot()
    const paths = Array.isArray(req.body?.paths)
      ? req.body.paths.filter((p): p is string => typeof p === 'string')
      : undefined
    return wrap(async () => {
      await gitStage(accessRoots(), root, paths, req.body?.all === true)
      return { ok: true }
    }, reply)
  })

  app.post<{ Body: { root?: string; paths?: string[]; all?: boolean } }>(
    '/api/git/unstage',
    auth,
    async (req, reply) => {
      const root = req.body?.root || defaultRoot()
      const paths = Array.isArray(req.body?.paths)
        ? req.body.paths.filter((p): p is string => typeof p === 'string')
        : undefined
      return wrap(async () => {
        await gitUnstage(accessRoots(), root, paths, req.body?.all === true)
        return { ok: true }
      }, reply)
    },
  )

  app.post<{ Body: { root?: string; paths?: string[] } }>('/api/git/discard', auth, async (req, reply) => {
    const root = req.body?.root || defaultRoot()
    const paths = Array.isArray(req.body?.paths) ? req.body.paths.filter((p): p is string => typeof p === 'string') : []
    if (!paths.length) return reply.code(400).send({ error: 'paths is required' })
    return wrap(async () => {
      await gitDiscard(accessRoots(), root, paths)
      return { ok: true }
    }, reply)
  })

  app.post<{ Body: { root?: string; message?: string; stagedRevision?: string } }>(
    '/api/git/commit',
    auth,
    async (req, reply) => {
      const root = req.body?.root || defaultRoot()
      if (typeof req.body?.message !== 'string' || !req.body.message.trim()) {
        return reply.code(400).send({ error: 'message is required' })
      }
      return wrap(() => gitCommit(accessRoots(), root, req.body.message!, req.body.stagedRevision), reply)
    },
  )

  app.post<{ Body: { root?: string } }>('/api/git/fetch', auth, async (req, reply) => {
    const root = req.body?.root || defaultRoot()
    return wrap(() => gitFetch(accessRoots(), root), reply)
  })

  app.post<{ Body: { root?: string } }>('/api/git/pull', auth, async (req, reply) => {
    const root = req.body?.root || defaultRoot()
    return wrap(() => gitPull(accessRoots(), root), reply)
  })

  app.post<{ Body: { root?: string } }>('/api/git/push', auth, async (req, reply) => {
    const root = req.body?.root || defaultRoot()
    return wrap(() => gitPush(accessRoots(), root), reply)
  })

  app.get<{ Querystring: { root?: string } }>('/api/git/branches', auth, async (req, reply) => {
    const root = req.query.root || defaultRoot()
    return wrap(() => gitBranches(accessRoots(), root), reply)
  })

  app.post<{ Body: { root?: string; branch?: string; create?: boolean } }>(
    '/api/git/checkout',
    auth,
    async (req, reply) => {
      const root = req.body?.root || defaultRoot()
      if (typeof req.body?.branch !== 'string' || !req.body.branch.trim()) {
        return reply.code(400).send({ error: 'branch is required' })
      }
      return wrap(async () => {
        await gitCheckout(accessRoots(), root, req.body.branch!, req.body.create === true)
        return { ok: true }
      }, reply)
    },
  )

  app.get<{ Querystring: { root?: string } }>('/api/git/worktrees', auth, async (req, reply) => {
    const root = req.query.root || defaultRoot()
    return wrap(() => gitWorktrees(accessRoots(), root), reply)
  })

  app.post<{ Body: { root?: string; branch?: string; path?: string; baseBranch?: string; createBranch?: boolean } }>(
    '/api/git/worktrees',
    auth,
    async (req, reply) => {
      const root = req.body?.root || defaultRoot()
      if (typeof req.body?.branch !== 'string' || !req.body.branch.trim()) {
        return reply.code(400).send({ error: 'branch is required' })
      }
      const worktree = await wrap(
        () =>
          gitCreateWorktree(accessRoots(), root, {
            branch: req.body.branch!,
            path: typeof req.body.path === 'string' ? req.body.path : undefined,
            baseBranch: typeof req.body.baseBranch === 'string' ? req.body.baseBranch : undefined,
            createBranch: typeof req.body.createBranch === 'boolean' ? req.body.createBranch : undefined,
          }),
        reply,
      )
      if (worktree) return reply.code(201).send({ worktree })
    },
  )

  app.delete<{ Body: { root?: string; path?: string; force?: boolean } }>(
    '/api/git/worktrees',
    auth,
    async (req, reply) => {
      const root = req.body?.root || defaultRoot()
      if (typeof req.body?.path !== 'string' || !req.body.path.trim()) {
        return reply.code(400).send({ error: 'path is required' })
      }
      return wrap(async () => {
        await gitRemoveWorktree(accessRoots(), root, req.body.path!, req.body.force === true)
        return { ok: true }
      }, reply)
    },
  )
}
