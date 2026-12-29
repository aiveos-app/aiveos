export interface McpToolAnnotations {
  readOnlyHint: boolean
  destructiveHint: boolean
  idempotentHint: boolean
  openWorldHint: boolean
}

export interface McpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: McpToolAnnotations
}

const READ_ONLY: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}

const WRITE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
}

export const BOT_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'list_sessions',
    description:
      'List authorized AiveOS sessions across connected Runners with real-time status, allowedActions (observe, read, send, create), and authorizedProjects (directories where create_session is allowed). Supports keyword search and cursor pagination (limit/cursor -> total/hasMore/nextCursor). Check allowedActions and authorizedProjects before calling other tools.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        runnerId: { type: 'string', description: 'Optional Runner ID filter.' },
        status: {
          type: 'string',
          description: 'Optional status filter: idle | working | waitingApproval | waitingInput | error | unconfirmed.',
        },
        search: {
          type: 'string',
          description: 'Optional case-insensitive filter matching title, cwd, runner, or sessionId.',
        },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Page size (default 50, max 200).' },
        cursor: { type: 'string', description: 'Opaque nextCursor returned by the previous page.' },
        refresh: { type: 'boolean', description: 'Force a live refresh from target Runners before returning.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_session',
    description:
      'Fetch live status, pending approvals, and (when "read" is authorized) the latest turn summary for one specific authorized session. Prefer this over list_sessions when checking progress of a dispatched task.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      required: ['runnerId', 'sessionId'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID.' },
        sessionId: { type: 'string', description: 'Target session ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_session',
    description:
      'Read recent turns of an authorized session transcript (including messages, commands, tools, file changes, plans, and errors, compacted to token budget). Requires "read" permission.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      required: ['runnerId', 'sessionId'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID.' },
        sessionId: { type: 'string', description: 'Target session ID.' },
        tailTurns: { type: 'integer', minimum: 1, maximum: 20, description: 'Number of recent turns (default 3).' },
        maxChars: {
          type: 'integer',
          minimum: 500,
          maximum: 40000,
          description: 'Maximum text character budget (default 12000).',
        },
        cursor: { type: 'string', description: 'Optional pagination cursor for older turns.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_pending_approvals',
    description: 'List pending approval or user-input requests across authorized sessions.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        runnerId: { type: 'string', description: 'Optional Runner ID filter.' },
        sessionId: { type: 'string', description: 'Optional session ID filter.' },
        refresh: { type: 'boolean', description: 'Force a live refresh from target Runners.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_attention',
    description:
      'List prioritized items needing attention across all authorized sessions: pending approvals, waiting inputs, failed turns, offline runners, and recently completed turns ready for review.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'get_session_git_status',
    description:
      'Inspect read-only Git status (branch, ahead/behind, staged/unstaged/untracked files) in an authorized session repository. Requires "read" permission.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      required: ['runnerId', 'sessionId'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID.' },
        sessionId: { type: 'string', description: 'Target session ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_session_git_diff',
    description:
      'Inspect read-only Git diff in an authorized session repository for code review and acceptance checks. Requires "read" permission.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      required: ['runnerId', 'sessionId'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID.' },
        sessionId: { type: 'string', description: 'Target session ID.' },
        path: { type: 'string', description: 'Optional relative path inside the repository to scope the diff.' },
        staged: {
          type: 'boolean',
          description: 'If true, inspect staged changes; otherwise inspect working tree diff.',
        },
        maxChars: {
          type: 'integer',
          minimum: 500,
          maximum: 40000,
          description: 'Maximum diff character budget (default 12000).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'send_message',
    description:
      'Send a follow-up message to an authorized session. Respects anti-collision guards: refuses if waiting for human approval/input or if the human recently interacted (when mode=if_idle). Use mode=steer to interject mid-turn when a session is actively working.',
    annotations: WRITE,
    inputSchema: {
      type: 'object',
      required: ['runnerId', 'sessionId', 'text'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID.' },
        sessionId: { type: 'string', description: 'Target session ID.' },
        text: { type: 'string', description: 'Message text to send.' },
        mode: {
          type: 'string',
          enum: ['if_idle', 'queue', 'steer'],
          description:
            'if_idle (default) yields if human was recently active; queue enqueues; steer interjects into an actively running turn (or dispatches normally if idle).',
        },
        idempotencyKey: {
          type: 'string',
          description: 'Optional idempotency key to prevent duplicate delivery on retry.',
        },
        provider: { type: 'string', description: 'Optional provider override (from list_models) if supported.' },
        model: { type: 'string', description: 'Optional model override (from list_models).' },
        effort: { type: 'string', description: 'Optional reasoning effort override (from list_models).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'interrupt_session',
    description:
      'Interrupt an actively running turn in an authorized session (e.g. when a dispatched task went off-track or stalled). Requires "send" permission.',
    annotations: WRITE,
    inputSchema: {
      type: 'object',
      required: ['runnerId', 'sessionId'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID.' },
        sessionId: { type: 'string', description: 'Target session ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_models',
    description:
      'List available Agent providers (codex, claude, opencode, antigravity) and their selectable model IDs, default model, and supported reasoning effort values on a target Runner. Call this before passing provider/model/effort to create_session or send_message.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      required: ['runnerId'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID (from list_sessions or authorizedProjects).' },
        provider: {
          type: 'string',
          description: 'Optional provider filter (e.g. codex, claude, opencode, antigravity).',
        },
        refresh: { type: 'boolean', description: 'Force refresh model catalog cache (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_session',
    description:
      'Create a new session in an explicitly authorized project directory on a target Runner (check authorizedProjects in list_sessions first). Call list_models(runnerId) to discover valid provider, model, and effort values; omit them to use the Runner default.',
    annotations: WRITE,
    inputSchema: {
      type: 'object',
      required: ['runnerId', 'cwd'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID.' },
        cwd: { type: 'string', description: 'Authorized project directory path on the target Runner.' },
        provider: {
          type: 'string',
          description: 'Optional provider id from list_models (e.g. codex, claude, opencode, antigravity).',
        },
        model: { type: 'string', description: 'Optional exact model id from list_models (omit for provider default).' },
        effort: {
          type: 'string',
          description: 'Optional reasoning effort from list_models efforts (used when initialPrompt is sent).',
        },
        initialPrompt: { type: 'string', description: 'Optional first prompt to dispatch immediately.' },
      },
      additionalProperties: false,
    },
  },
]

export const BOT_MCP_RESOURCES = [
  {
    uri: 'aiveos://bot/sessions',
    name: 'Authorized Sessions',
    description: 'Live snapshot of authorized AiveOS sessions across Runners.',
    mimeType: 'application/json',
  },
  {
    uri: 'aiveos://bot/attention',
    name: 'Attention Queue',
    description: 'Prioritized pending approvals, errors, offline runners, and completed turns.',
    mimeType: 'application/json',
  },
  {
    uri: 'aiveos://bot/projects',
    name: 'Authorized Projects',
    description: 'Project directories authorized for create_session.',
    mimeType: 'application/json',
  },
] as const
