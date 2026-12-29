/**
 * Thin facade layer isolating HTTP route modules from provider-specific implementations.
 */
export { geminiModelsUrl } from '../antigravity/modelGateway.js'
export { AntigravityNativeLoginError, type AntigravityNativeLoginManager } from '../antigravity/nativeLogin.js'
export { CodexNativeLoginError, type CodexNativeLoginManager } from '../codex/nativeLogin.js'
export type { CodexExtensions } from '../codex/extensions.js'
