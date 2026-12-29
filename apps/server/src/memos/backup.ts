import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

const MAX_DAILY_BACKUPS = 7
const BACKUP_FILE_RE = /^memos-\d{4}-\d{2}-\d{2}\.sqlite$/

export function tightenFilePermissions(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.chmodSync(filePath, 0o600)
  } catch {
    // chmod may be restricted on some Windows volumes; ignore non-fatal errors.
  }
}

function todayStamp(now = Date.now()): string {
  const date = new Date(now)
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Runs at most one SQLite hot backup (`VACUUM INTO`) per calendar day into
 * `<stateDir>/memo-backups/memos-YYYY-MM-DD.sqlite` and retains the latest 7 snapshots.
 * Backups preserve the wrapped vault keys, encrypted content and sync metadata.
 */
export function ensureDailyMemoBackup(
  sqlite: DatabaseSync,
  stateDir: string | undefined,
  lastBackupDay: string,
  forceOverwrite = false,
): string {
  if (!stateDir) return lastBackupDay
  const stamp = todayStamp()
  if (!forceOverwrite && stamp === lastBackupDay) return lastBackupDay

  const backupDir = path.join(stateDir, 'memo-backups')
  const dest = path.join(backupDir, `memos-${stamp}.sqlite`)
  try {
    fs.mkdirSync(backupDir, { recursive: true })
    if (forceOverwrite && fs.existsSync(dest)) fs.rmSync(dest, { force: true })
    if (!fs.existsSync(dest)) {
      const escaped = dest.replace(/'/g, "''")
      sqlite.exec(`VACUUM INTO '${escaped}'`)
      tightenFilePermissions(dest)
    }
    const entries = fs
      .readdirSync(backupDir)
      .filter((name) => BACKUP_FILE_RE.test(name))
      .sort()
    while (entries.length > MAX_DAILY_BACKUPS) {
      const oldest = entries.shift()
      if (oldest) fs.rmSync(path.join(backupDir, oldest), { force: true })
    }
    return stamp
  } catch {
    return lastBackupDay
  }
}
