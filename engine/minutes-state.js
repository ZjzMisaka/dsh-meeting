/**
 * The minutes request/result handshake. The host owns model calls; this service
 * only tracks which meeting was requested, generation state and the last error.
 */
import { sep } from 'node:path'

/** Build the handshake state for one runtime. */
export function createMinutesService() {
  const service = {}
  let request = 0
  let requestDir = null
  let generating = false
  let error = null

  /** Flat fields projected into `/state`; names stay aligned with the old shape. */
  service.view = () => ({ request, requestDir, generating, error })
  service.isGenerating = () => generating
  service.setGenerating = value => {
    generating = value === true
    return generating
  }
  /** Register a manual/automatic request for a meeting directory. */
  service.request = dir => {
    request += 1
    requestDir = dir
    error = null
    return request
  }
  /**
   * Record the host's answer. An error is scoped to its directory; a success
   * clears only that directory's error and consumes only the matching request.
   */
  service.recordGenerated = ({ dir = null, currentDir = null, error: message = null } = {}) => {
    if (!dir || dir === requestDir) requestDir = null
    if (typeof message === 'string' && message) {
      error = { dir: dir ?? currentDir, message: message.slice(0, 300), at: Date.now() }
    } else if (!dir || error?.dir === dir) {
      error = null
    }
  }
  /** Clear pending request/error state that points into a deleted meeting tree. */
  service.forgetMeeting = dir => {
    if (typeof dir !== 'string' || !dir) return
    const under = path => typeof path === 'string' && (path === dir || path.startsWith(dir + sep))
    if (under(requestDir)) requestDir = null
    if (under(error?.dir)) error = null
  }

  return service
}
