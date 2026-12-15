/** Background model-download job state reported by `/state`. */
export function createDownloadService() {
  const service = {}
  let state = null

  service.view = () => state
  service.isActive = () => state?.active === true
  /** Claim the single download slot; returns false when another job owns it. */
  service.begin = () => {
    if (state?.active === true) return false
    state = { active: true, label: '准备中', received: 0, total: 0 }
    return true
  }
  service.progress = progress => {
    state = { active: true, ...progress }
  }
  service.complete = () => {
    state = { active: false, label: '完成', received: 0, total: 0, done: true }
  }
  service.fail = message => {
    state = { active: false, label: message, received: 0, total: 0, failed: true }
  }
  return service
}
