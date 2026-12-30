import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const fixturePassword = 'Test-Backup-Forest-2026'

export async function checkMemoMarkdownExport(page, editor) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    editor.getByRole('button', { name: '导出 .md 文件' }).click(),
  ])
  assert.equal(file.suggestedFilename(), '整理回答.md')
  assert.equal(await page.getByRole('alertdialog').count(), 0)
}

async function setupVault(page, password, seed) {
  await page.evaluate(
    async ({ password, seed }) => {
      const { applyMemoPolicy, authorizeMemo, sealedApi } = await import('/src/lib/memoProtection.ts')
      applyMemoPolicy({ vault: { encryption: 'e2ee', locked: true, initialized: false } })
      window.backupWrites = 0
      const request = async (path, init) => {
        if (path.endsWith('/challenge')) return { nonce: 'test', envelope: null }
        if (path.endsWith('/authorize')) return { status: { encryption: 'e2ee', vaultEpoch: 'backup', locked: false } }
        if (path.includes('/sync?')) return { changes: [], latestSeq: 0, hasMore: false, vaultEpoch: 'backup' }
        if (path.endsWith('/write')) {
          return { saved: JSON.parse(init.body).rows.map(({ id }) => ({ id, syncSeq: ++window.backupWrites })) }
        }
        throw new Error('unexpected request')
      }
      await authorizeMemo(request, 'setup', '', password)
      if (seed)
        await sealedApi().createMemo({ target: { type: 'global' }, title: '备份测试', content: '# fixture 内容' })
    },
    { password, seed },
  )
}

export async function checkMemoBackup(page) {
  await setupVault(page, fixturePassword, true)
  await page.evaluate(async () =>
    (await import('/src/lib/memos.ts')).useMemoStore.getState().openSecuritySheet('backup'),
  )
  const sheet = page.getByRole('dialog', { name: '备忘录安全与备份' })
  const prompt = page.getByRole('alertdialog')
  const password = prompt.getByLabel('备忘录保险库口令')
  const exportAll = sheet.getByRole('button', { name: /导出全部/ })
  await exportAll.click()
  await password.fill('incorrect-password')
  await password.press('Enter')
  await prompt
    .getByRole('alert')
    .getByText(/口令不正确/)
    .waitFor()
  assert.equal(await password.inputValue(), '')
  await page.keyboard.press('Escape')
  await prompt.waitFor({ state: 'hidden' })
  await exportAll.click()
  assert.equal(await password.inputValue(), '')
  await password.fill(fixturePassword)
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    prompt.getByRole('button', { name: '验证并导出' }).click(),
  ])
  assert.match(file.suggestedFilename(), /^aiveos-memos-.*\.zip$/)
  await sheet.getByText(/已开始下载全部/).waitFor()
  await exportAll.click()
  assert.equal(await password.inputValue(), '')
  await prompt.getByRole('button', { name: '取消' }).click()
  await prompt.waitFor({ state: 'hidden' })
  const currentPassword = 'Backup-Second-Vault-2026'
  await setupVault(page, currentPassword, false)
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    sheet.getByRole('button', { name: '从备份导入' }).click(),
  ])
  await picker.setFiles({
    name: file.suggestedFilename(),
    mimeType: 'application/zip',
    buffer: await readFile(await file.path()),
  })
  const original = prompt.getByLabel('备份口令', { exact: true })
  await password.fill('wrong-password')
  await original.fill(fixturePassword)
  await prompt.getByRole('button', { name: '验证并导入' }).click()
  await prompt
    .getByRole('alert')
    .getByText(/口令不正确/)
    .waitFor()
  assert.equal(await password.inputValue(), '')
  assert.equal(await original.inputValue(), '')
  await password.fill(currentPassword)
  await password.press('Enter')
  await prompt
    .getByRole('alert')
    .getByText(/备份口令不正确/)
    .waitFor()
  assert.equal(await page.evaluate(() => window.backupWrites), 0)
  await password.fill(currentPassword)
  await original.fill(fixturePassword)
  await original.press('Enter')
  await sheet.getByText(/导入完成：新增 1 条/).waitFor()
  assert.equal(await page.evaluate(() => window.backupWrites), 1)
  const restored = await page.evaluate(
    async () => (await (await import('/src/lib/memoProtection.ts')).sealedApi().memos()).data[0],
  )
  assert.equal(restored.content, '# fixture 内容')
  assert.equal(restored.title, '备份测试')
  await sheet.getByRole('button', { name: '关闭' }).click()
  await sheet.waitFor({ state: 'hidden' })
  await page.evaluate(async () => (await import('/src/lib/memoProtection.ts')).clearMemoSecrets(true))
}
