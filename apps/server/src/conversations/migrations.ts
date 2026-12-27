import type { DatabaseSync } from 'node:sqlite'

const migrations = [
  `
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY NOT NULL,
    summary TEXT NOT NULL,
    active_binding_id TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE conversation_bindings (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    provider TEXT NOT NULL,
    native_session_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    covered_through INTEGER NOT NULL DEFAULT 0,
    last_used_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX conversation_binding_native ON conversation_bindings(provider, native_session_id, scope);
  CREATE INDEX conversation_binding_scope ON conversation_bindings(conversation_id, provider, scope);

  CREATE TABLE conversation_operations (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    input TEXT NOT NULL,
    target TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    binding_id TEXT REFERENCES conversation_bindings(id),
    native_turn_id TEXT,
    turn_id TEXT,
    error TEXT,
    handoff TEXT,
    handoff_through INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX conversation_operation_id ON conversation_operations(conversation_id, id);
  CREATE INDEX conversation_operation_order ON conversation_operations(conversation_id, seq);

  CREATE TABLE conversation_turns (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    binding_id TEXT REFERENCES conversation_bindings(id),
    native_turn_id TEXT,
    metadata TEXT NOT NULL
  );
  CREATE UNIQUE INDEX conversation_turn_id ON conversation_turns(conversation_id, id);
  CREATE UNIQUE INDEX conversation_turn_native ON conversation_turns(binding_id, native_turn_id);
  CREATE INDEX conversation_turn_order ON conversation_turns(conversation_id, seq);

  CREATE TABLE conversation_items (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_seq INTEGER NOT NULL REFERENCES conversation_turns(seq) ON DELETE CASCADE,
    id TEXT NOT NULL,
    value TEXT NOT NULL
  );
  CREATE UNIQUE INDEX conversation_item_id ON conversation_items(turn_seq, id);
  CREATE INDEX conversation_item_order ON conversation_items(turn_seq, seq);
  `,
  `ALTER TABLE conversation_operations ADD COLUMN retry_of TEXT;
   ALTER TABLE conversation_operations ADD COLUMN queue_position INTEGER;
   ALTER TABLE conversation_operations ADD COLUMN effective_model TEXT;
   CREATE UNIQUE INDEX conversation_operation_retry ON conversation_operations(conversation_id, retry_of);`,
  `CREATE INDEX IF NOT EXISTS conversation_binding_native_session ON conversation_bindings(native_session_id);
   CREATE INDEX IF NOT EXISTS conversation_deleted ON conversations(deleted);
   CREATE INDEX IF NOT EXISTS conversation_operation_status ON conversation_operations(conversation_id, status, seq);`,
]

export function migrateConversations(database: DatabaseSync): void {
  database.exec('BEGIN IMMEDIATE')
  try {
    const version = Number(database.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    if (version > migrations.length) throw new Error('Conversation database requires a newer Runner')
    for (const migration of migrations.slice(version)) database.exec(migration)
    if (version < migrations.length) database.exec(`PRAGMA user_version = ${migrations.length}`)
    database.exec('COMMIT')
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}
