import assert from 'node:assert/strict'

const fixturePassword = 'Test-Backup-Forest-2026'

export async function checkMemoMarkdownExport(page, editor) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    editor.getByRole('button', { name: '导出 .md 文件' }).click(),
  ])
  assert.equal(file.suggestedFilename(), '整理回答.md')
  assert.equal(await page.getByRole('alertdialog').count(), 0)
}

export async function checkMemoBackup(page) {
  await page.evaluate(async (password) => {
    const { applyMemoPolicy, authorizeMemo } = await import('/src/lib/memoProtection.ts')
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
  }, fixturePassword)
  await page.evaluate(async () =>
    (await import('/src/lib/memos.ts')).useMemoStore.getState().openSecuritySheet('backup'),
  )
  const sheet = page.getByRole('dialog', { name: '备忘录安全与备份' })
  const prompt = page.getByRole('alertdialog')
  const password = prompt.getByLabel('备忘录保险库口令')
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    sheet.getByRole('button', { name: '从备份导入' }).click(),
  ])
  await picker.setFiles({
    name: 'sample.jsonl',
    mimeType: 'application/x-ndjson',
    buffer: Buffer.from('{"content":"fixture"}'),
  })
  await password.fill('wrong-password')
  await prompt.getByRole('button', { name: '验证并导入' }).click()
  await prompt
    .getByRole('alert')
    .getByText(/口令不正确/)
    .waitFor()
  assert.equal(await password.inputValue(), '')
  assert.equal(await page.evaluate(() => window.backupWrites), 0)
  await password.fill(fixturePassword)
  await password.press('Enter')
  await sheet.getByText(/导入完成：新增 1 条/).waitFor()
  assert.equal(await page.evaluate(() => window.backupWrites), 1)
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
  assert.match(file.suggestedFilename(), /^aiveos-memos-.*\.jsonl$/)
  await sheet.getByText(/已开始下载全部/).waitFor()
  await exportAll.click()
  assert.equal(await password.inputValue(), '')
  await prompt.getByRole('button', { name: '取消' }).click()
  await prompt.waitFor({ state: 'hidden' })
  await sheet.getByRole('button', { name: '关闭' }).click()
  await sheet.waitFor({ state: 'hidden' })
  await page.evaluate(async () => (await import('/src/lib/memoProtection.ts')).clearMemoSecrets(true))
}
