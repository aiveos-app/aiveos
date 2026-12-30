import assert from 'node:assert/strict'
import { imageBytes } from './fixtures.mjs'

// File input and Escape in the appearance dialog must never reach the composer.
export async function checkLucidAppearance(page) {
  const shell = page.locator('.desktop-workbench.app-height')
  const trigger = shell.locator('.lucid-trigger')
  const composer = shell.locator('[data-workbench-composer]:visible').first()
  const draft = await composer.inputValue()
  const panel = page.locator('.lucid-panel')
  assert.equal(await shell.getAttribute('data-lucid'), null)
  assert.equal(await shell.locator('.lucid-sky').count(), 0)
  await trigger.click()
  assert.equal(await panel.getByRole('switch').isChecked(), false)
  await panel.locator('[data-scene="dusk"]').click()
  assert.equal(await shell.getAttribute('data-lucid'), 'dusk')
  await panel.locator('input[type="file"]').setInputFiles({
    name: 'wallpaper.png',
    mimeType: 'image/png',
    buffer: imageBytes,
  })
  await page.locator('.lucid-sky img').waitFor({ state: 'attached' })
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await composer.inputValue(), draft)
  await trigger.click()
  await panel.getByRole('button', { name: '移除本地壁纸' }).click()
  await page.locator('.lucid-sky[data-scene="mist"]').waitFor()
  await panel.getByRole('switch').click()
  assert.equal(await shell.getAttribute('data-lucid'), null)
  assert.equal(await shell.locator('.lucid-sky').count(), 0)
  await panel.getByRole('switch').click()
  assert.equal(await shell.getAttribute('data-lucid'), 'mist')
  await panel.getByRole('button', { name: '恢复默认', exact: true }).click()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await shell.getAttribute('data-lucid'), null)
}
