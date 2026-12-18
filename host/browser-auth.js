/**
 * Give the DSH page its per-launch engine capability without shipping the
 * capability in the plugin bundle or exposing it on an unauthenticated endpoint.
 *
 * The transform is registered with webServer.tapIndex; the global is read once
 * by the browser transport. The token is base64url, and JSON escaping keeps the
 * script safe even if a future caller supplies a less restricted value.
 */
import { MEETING_AUTH_GLOBAL } from '../lib/contracts.js'

export function injectEngineToken(html, token) {
  const value = JSON.stringify(String(token ?? '')).replace(/</g, '\\u003c')
  const script = `<script>globalThis[${JSON.stringify(MEETING_AUTH_GLOBAL)}]=${value};</script>`
  return /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, match => match + script) : script + html
}
