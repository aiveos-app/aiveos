import './styles.css'
import { mountWorkbench } from './embedded'
import { communityTransport } from './lib/communityTransport'

const root = document.getElementById('root')
if (root) mountWorkbench(root, { transport: communityTransport, memoryCenter: true })

// Registering the service worker is what makes "add to home screen" produce a
// standalone app rather than a bookmark. Skipped in dev: a worker caching
// Vite's dev-server responses causes stale-module confusion that costs far
// more than it saves.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // A failed SW registration must never break the app.
    })
  })
}
