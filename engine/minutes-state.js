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
  let preview = null
  let previewSequence = 0

  /** Flat fields projected into `/state`; names stay aligned with the old shape. */
  service.view = () => ({ request, requestDir, generating, error, preview })
  service.isGenerating = () => generating
  service.setGenerating = value => {
    generating = value === true
    // A preview belongs to one in-flight job. Starting the next job or ending
    // the current one withdraws it; the final minutes files are the lasting
    // record and are never derived from this transient value.
    preview = null
    return generating
  }
  /**
   * Publish the first model result while independent verification is running.
   * This is engine memory only: it is never a minutes file and never appears in
   * the audit. Each accepted preview gets a new id so a reader can notice a
   * replacement even when two drafts happen to render identically.
   */
  service.setPreview = ({ dir, text, title = '', language = '', writer = '' } = {}) => {
    if (!generating) return null
    if (typeof dir !== 'string' || !dir || typeof text !== 'string' || !text.trim()) return null
    preview = {
      id: ++previewSequence,
      dir,
      text,
      title: typeof title === 'string' ? title.slice(0, 240) : '',
      language: typeof language === 'string' ? language.slice(0, 32) : '',
      writer: typeof writer === 'string' ? writer.slice(0, 32) : '',
      at: Date.now(),
    }
    return { ...preview }
  }
  /** The preview for one meeting directory, or null for every other meeting. */
  service.previewFor = dir => (preview && preview.dir === dir ? { ...preview } : null)
  /** Withdraw a preview, optionally only when the supplied id and/or directory still match. */
  service.clearPreview = ({ id = null, dir = null } = {}) => {
    if (!preview) return false
    if (id != null && preview.id !== id) return false
    if (dir != null && preview.dir !== dir) return false
    preview = null
    return true
  }
  /**
   * Register a manual request for a meeting directory. It is queued for the
   * host immediately, so the UI must stop offering a second click at once.
   */
  service.request = dir => {
    request += 1
    requestDir = dir
    generating = true
    error = null
    preview = null
    return request
  }
  /**
   * Record the host's answer. An error is scoped to its directory; a success
   * clears only that directory's error and consumes only the matching request.
   */
  service.recordGenerated = ({ dir = null, currentDir = null, error: message = null } = {}) => {
    const consumes = !dir || dir === requestDir
    if (consumes) {
      requestDir = null
      generating = false
    }
    if (!dir || preview?.dir === dir) preview = null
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
    if (under(requestDir)) {
      requestDir = null
      generating = false
    }
    if (under(error?.dir)) error = null
    if (under(preview?.dir)) preview = null
  }

  return service
}
