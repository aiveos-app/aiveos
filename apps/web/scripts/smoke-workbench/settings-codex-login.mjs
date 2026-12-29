import assert from 'node:assert/strict'

export function createCodexLoginMock() {
  const base = '/r/build/api/agents/codex/native-login'
  const authUrl =
    'https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=codex-fixture'
  let pending = null
  let account = null

  return {
    handle(pathname, route) {
      if (pathname === base) {
        return route.fulfill({
          json: {
            available: true,
            authenticated: Boolean(account),
            authMode: account ? 'chatgpt' : null,
            account,
            planType: account ? 'plus' : null,
            pending,
          },
        })
      }
      if (pathname === `${base}/start`) {
        const body = route.request().postDataJSON() ?? {}
        const mode = body.mode === 'chatgptDeviceCode' ? 'chatgptDeviceCode' : 'chatgpt'
        pending =
          mode === 'chatgptDeviceCode'
            ? {
                loginId: 'codex-device-fixture',
                mode,
                authUrl: 'https://auth.openai.com/codex/device',
                userCode: 'WXYZ-9876',
                expiresAt: Date.now() + 300_000,
              }
            : { loginId: 'codex-browser-fixture', mode, authUrl, expiresAt: Date.now() + 300_000 }
        return route.fulfill({ json: pending })
      }
      if (pathname === `${base}/cancel`) {
        assert.deepEqual(route.request().postDataJSON(), { loginId: pending.loginId })
        pending = null
        return route.fulfill({ status: 204 })
      }
      if (pathname === `${base}/submit`) {
        assert.deepEqual(route.request().postDataJSON(), {
          loginId: pending.loginId,
          callbackUrl: 'http://localhost:1455/auth/callback?code=codex-ok&state=codex-fixture',
        })
        pending = null
        account = 'codex-fixture@example.test'
        return route.fulfill({
          json: { available: true, authenticated: true, authMode: 'chatgpt', account, planType: 'plus', pending: null },
        })
      }
      if (pathname === `${base}/logout`) {
        pending = null
        account = null
        return route.fulfill({
          json: { available: true, authenticated: false, authMode: null, account: null, planType: null, pending: null },
        })
      }
      return null
    },
  }
}

export async function verifyCodexNativeLoginUI(page, dialog) {
  await dialog.getByRole('button', { name: 'ChatGPT 登录', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: '沿用执行机配置', exact: true })
  await sheet.getByRole('button', { name: '设备码登录', exact: true }).click()
  await sheet.getByText('WXYZ-9876', { exact: true }).waitFor()
  await sheet.getByRole('button', { name: '取消', exact: true }).click()
  await sheet.getByRole('button', { name: '浏览器登录', exact: true }).click()
  await sheet.getByRole('link', { name: '打开授权页', exact: true }).waitFor()
  await sheet
    .getByRole('textbox', { name: /粘贴回调链接/ })
    .fill('http://localhost:1455/auth/callback?code=codex-ok&state=codex-fixture')
  await sheet.getByRole('button', { name: '完成登录', exact: true }).click()
  await sheet.getByText('codex-fixture@example.test', { exact: true }).waitFor()
  await sheet.getByText('plus', { exact: true }).waitFor()
  await sheet.getByRole('button', { name: '退出登录', exact: true }).click()
  await sheet.getByText('尚未登录 ChatGPT 账号', { exact: true }).waitFor()
  await sheet.getByRole('button', { name: '关闭', exact: true }).click()
}
