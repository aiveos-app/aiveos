/**
 * Sync packaged AiveOS release assets to a Gitee Release via Gitee OpenAPI v5.
 *
 * Supports both immutable versioned releases (`v*`) and the rolling `latest`
 * prerelease while preserving the exact canonical `manifest.json` + `manifest.sig`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { sha256 } from '../deploy/lib/common.mjs'

const ARCHIVES = ['app', 'manager']
const INSTALLERS = ['hub-install.sh', 'runner-install.sh', 'hub-install.ps1', 'runner-install.ps1']
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

function readReleasePackage(dir, expectedTag) {
  const manifestPath = path.join(dir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (manifest?.format !== 2 || manifest.dirty !== false || typeof manifest.tag !== 'string') {
    throw new Error('Invalid release manifest in release directory.')
  }
  const tag = expectedTag || manifest.tag
  if (manifest.tag !== tag) {
    throw new Error(`Manifest tag ${manifest.tag} does not match requested tag ${tag}.`)
  }

  function verify(entry) {
    if (!entry?.file || path.basename(entry.file) !== entry.file) throw new Error('Invalid release asset name.')
    const file = path.join(dir, entry.file)
    if (!fs.existsSync(file)) throw new Error(`Missing release asset: ${entry.file}`)
    if (sha256(file) !== entry.sha256) throw new Error(`Checksum mismatch: ${entry.file}`)
    return { ...entry, path: file, size: fs.statSync(file).size }
  }

  const native = Object.entries(manifest.artifacts?.native ?? {})
  const archives = [
    ...ARCHIVES.map((kind) => [kind, manifest.artifacts?.[kind]]),
    ...native.map(([platform, entry]) => [`native-${platform}`, entry]),
  ].map(([, entry]) => verify(entry))

  const installers = INSTALLERS.filter((name) => manifest.installers?.[name]).map((name) =>
    verify(manifest.installers[name]),
  )

  const indexes = [
    'SHA256SUMS',
    ...(fs.existsSync(path.join(dir, 'manifest.sig')) ? ['manifest.sig'] : []),
    'manifest.json',
  ].map((file) => {
    const filePath = path.join(dir, file)
    return {
      file,
      path: filePath,
      size: fs.statSync(filePath).size,
      sha256: sha256(filePath),
    }
  })

  return { manifest, tag, archives, aliases: [...installers, ...indexes] }
}

function defaultReleaseNotes({ serverUrl, repository, tag, manifest, isLatest }) {
  const project = `${serverUrl.replace(/\/+$/, '')}/${repository}`
  const base = `${project}/releases/download/${tag}`
  const titleLine = isLatest
    ? 'Automatically synced development build from `main`.'
    : `Mirrored release \`${tag}\` (Server ${manifest.serverVersion} · Web ${manifest.webVersion}).`
  return [
    titleLine,
    '',
    `Commit: \`${manifest.commit.slice(0, 12)}\` · Server: ${manifest.serverVersion} · Web: ${manifest.webVersion}`,
    '',
    '## Install or upgrade (Gitee Mirror)',
    '',
    '### Hub',
    '',
    'Linux / macOS',
    '',
    '```sh',
    `curl -LsSf ${base}/hub-install.sh | sh`,
    '```',
    '',
    'Windows PowerShell',
    '',
    '```powershell',
    `& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing -Uri '${base}/hub-install.ps1').RawContentStream.ToArray())))`,
    '```',
    '',
    '### Runner',
    '',
    'Linux / macOS',
    '',
    '```sh',
    `curl -LsSf ${base}/runner-install.sh | sh`,
    '```',
    '',
    'Windows PowerShell',
    '',
    '```powershell',
    `& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing -Uri '${base}/runner-install.ps1').RawContentStream.ToArray())))`,
    '```',
    '',
  ].join('\n')
}

async function apiRequest(fetchImpl, url, options = {}) {
  const response = await fetchImpl(url, options)
  const text = await response.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  return { ok: response.ok, status: response.status, data, text }
}

function assertOk(result, action) {
  if (!result.ok) {
    const detail = typeof result.data === 'object' && result.data?.message ? result.data.message : result.text
    throw new Error(`Gitee ${action} failed (HTTP ${result.status}): ${String(detail).slice(0, 300)}`)
  }
  return result.data
}

export async function syncGiteeRelease({
  dir,
  repository,
  token,
  tag: requestedTag,
  notesFile,
  apiBase = 'https://gitee.com/api/v5',
  serverUrl = 'https://gitee.com',
  fetchImpl = globalThis.fetch,
}) {
  if (!REPO_RE.test(repository ?? '')) throw new Error(`Invalid Gitee repository: ${repository}`)
  if (!token) throw new Error('GITEE_TOKEN is required to sync Gitee releases.')
  const { manifest, tag, archives, aliases } = readReleasePackage(dir, requestedTag)
  const isLatest = tag === 'latest' || manifest.channel === 'latest'
  const apiRoot = `${apiBase.replace(/\/+$/, '')}/repos/${repository}`
  const tokenQuery = `access_token=${encodeURIComponent(token)}`
  const title = isLatest ? `Latest main build (${manifest.commit.slice(0, 12)})` : tag
  const notes =
    notesFile && fs.existsSync(notesFile)
      ? fs.readFileSync(notesFile, 'utf8')
      : defaultReleaseNotes({ serverUrl, repository, tag, manifest, isLatest })

  // 1. Find or create the release for this tag.
  // Gitee OpenAPI v5 returns HTTP 200 with body `null` (or 404) when no release exists for the tag.
  let release
  const lookup = await apiRequest(fetchImpl, `${apiRoot}/releases/tags/${encodeURIComponent(tag)}?${tokenQuery}`)
  if (lookup.status === 404 || (lookup.ok && !lookup.data?.id)) {
    const createRelease = (targetCommitish) =>
      apiRequest(fetchImpl, `${apiRoot}/releases`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          access_token: token,
          tag_name: tag,
          name: title,
          body: notes,
          prerelease: isLatest,
          target_commitish: targetCommitish,
        }),
      })
    let created = await createRelease(manifest.commit)
    if (!created.ok && (created.status === 400 || created.status === 422)) {
      created = await createRelease('main')
    }
    release = assertOk(created, `create release ${tag}`)
  } else {
    release = assertOk(lookup, `lookup release ${tag}`)
  }

  const releaseId = release?.id
  if (!releaseId) throw new Error(`Gitee release ${tag} did not return a release ID.`)

  const listAttachFiles = async () => {
    const res = await apiRequest(fetchImpl, `${apiRoot}/releases/${releaseId}/attach_files?${tokenQuery}&per_page=100`)
    const items = assertOk(res, `list attach_files for ${tag}`)
    return Array.isArray(items) ? items : []
  }

  const deleteAttachFile = async (attachId) => {
    const res = await apiRequest(fetchImpl, `${apiRoot}/releases/${releaseId}/attach_files/${attachId}?${tokenQuery}`, {
      method: 'DELETE',
    })
    assertOk(res, `delete attach_file ${attachId}`)
  }

  const uploadAttachFile = async (entry) => {
    const form = new FormData()
    form.append('access_token', token)
    form.append('file', new Blob([fs.readFileSync(entry.path)]), entry.file)
    const res = await apiRequest(fetchImpl, `${apiRoot}/releases/${releaseId}/attach_files`, {
      method: 'POST',
      body: form,
    })
    return assertOk(res, `upload ${entry.file}`)
  }

  const existing = await listAttachFiles()

  async function syncEntry(entry, mutable) {
    const matches = existing.filter((asset) => asset?.name === entry.file)
    if (!mutable && matches.length === 1 && (matches[0].size === undefined || Number(matches[0].size) === entry.size)) {
      return false
    }
    for (const old of matches) {
      if (old?.id !== undefined) await deleteAttachFile(old.id)
    }
    await uploadAttachFile(entry)
    return true
  }

  // 2. Upload unique archives before mutable aliases/manifests so clients never observe a broken manifest.
  for (const archive of archives) await syncEntry(archive, false)
  for (const alias of aliases) await syncEntry(alias, true)

  // 3. Update release metadata (name, body, prerelease flag).
  const patched = await apiRequest(fetchImpl, `${apiRoot}/releases/${releaseId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      access_token: token,
      tag_name: tag,
      name: title,
      body: notes,
      prerelease: isLatest,
    }),
  })
  assertOk(patched, `update release ${tag}`)

  // 4. Prune obsolete archives on the rolling `latest` release, keeping 1 previous archive per kind.
  if (isLatest) {
    const currentNames = new Set(archives.map(({ file }) => file))
    const published = await listAttachFiles()
    const archiveKinds = [
      ...ARCHIVES,
      ...Object.keys(manifest.artifacts?.native ?? {}).map((platform) => `native-${platform}`),
    ]
    for (const kind of archiveKinds) {
      const obsolete = published
        .filter(
          ({ name }) =>
            typeof name === 'string' &&
            name.startsWith(`aiveos-${kind}-`) &&
            name.endsWith('.tar.gz') &&
            !currentNames.has(name),
        )
        .sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0))
      for (const asset of obsolete.slice(1)) {
        if (asset?.id !== undefined) await deleteAttachFile(asset.id)
      }
    }
    for (const asset of published) {
      if (typeof asset?.name === 'string' && /^aiveos-(?:hub|runner|update)-.*\.tar\.gz$/.test(asset.name)) {
        if (asset?.id !== undefined) await deleteAttachFile(asset.id)
      }
    }
  }

  console.log(`Synced Gitee release ${tag} (${repository}) for commit ${manifest.commit.slice(0, 12)}.`)
  return { releaseId, tag }
}

function parseCliArgs(argv) {
  const values = {}
  for (const token of argv) {
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`)
    const eq = token.indexOf('=')
    values[token.slice(2, eq === -1 ? undefined : eq)] = eq === -1 ? true : token.slice(eq + 1)
  }
  return values
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const cli = parseCliArgs(process.argv.slice(2))
    await syncGiteeRelease({
      dir: path.resolve(String(cli.dir ?? 'release')),
      repository: String(cli.repository ?? process.env.GITEE_REPOSITORY ?? 'aiveos-app/aiveos'),
      token: process.env.GITEE_TOKEN,
      tag: cli.tag ? String(cli.tag) : process.env.RELEASE_TAG,
      notesFile: cli['notes-file'] ? path.resolve(String(cli['notes-file'])) : undefined,
      apiBase: String(cli['api-base'] ?? process.env.GITEE_API_BASE ?? 'https://gitee.com/api/v5'),
      serverUrl: String(cli['server-url'] ?? process.env.GITEE_SERVER_URL ?? 'https://gitee.com'),
    })
  } catch (error) {
    console.error(`sync-gitee-release: ${error.message}`)
    process.exitCode = 1
  }
}
