/**
 * Microphone-loss recovery state. The capture effect owns the browser objects and
 * dispatches these transitions; the page renders the state and asks to switch only.
 *
 * The visible prompt is not part of the decision to recover: a collapsed prompt
 * still waits for the original device. An explicit manual choice is different and
 * blocks automatic recovery so a returning device can never override the user.
 */

export const MIC_RECOVERY_IDLE = Object.freeze({
  phase: 'idle',
  device: null,
  pending: null,
  choice: null,
  mode: null,
  error: null,
  attempt: 0,
  promptOpen: false,
})

// Chromium exposes these synthetic audio-input ids for the current system
// default and default communication device. They follow whatever the OS
// chooses next and therefore do not identify a microphone across a replug.
const SYNTHETIC_MIC_IDS = new Set(['default', 'communications'])

/** @param {unknown} deviceId */
export function isPhysicalMicDeviceId(deviceId) {
  return typeof deviceId === 'string' && deviceId.length > 0 && !SYNTHETIC_MIC_IDS.has(deviceId.toLowerCase())
}

/** Compare Chromium's "Default - ..." labels with their physical device entry. */
export function normalizeMicLabel(label) {
  return String(label || '')
    .trim()
    .replace(/^(?:default|communications)\s*[-–—:]\s*/i, '')
    .trim()
}

/**
 * Find the physical audio input behind the current default capture.
 *
 * Chromium's getUserMedia without a concrete deviceId returns a default-following
 * track whose settings.deviceId is "default". Its groupId, the synthetic default
 * entry, and the normalized label let us pin that capture to real hardware at
 * meeting start; ambiguous lists deliberately return null rather than guess.
 *
 * @param {{kind?: string, deviceId?: string, groupId?: string, label?: string}[]} inputs
 * @param {{groupId?: string, label?: string}} current
 */
export function findPhysicalMicrophone(inputs, current) {
  const list = Array.isArray(inputs) ? inputs : []
  const physical = list.filter(item => item && item.kind === 'audioinput' && isPhysicalMicDeviceId(item.deviceId))
  if (physical.length === 0) return null
  const identity = current || {}
  const byGroup = groupId => {
    if (!groupId) return null
    const matches = physical.filter(item => item.groupId === groupId)
    return matches.length > 0 ? matches[0] : null
  }
  const directGroup = byGroup(identity.groupId)
  if (directGroup) return directGroup
  const defaultEntry = list.find(item => item && item.kind === 'audioinput' && item.deviceId === 'default')
  const defaultGroup = defaultEntry ? byGroup(defaultEntry.groupId) : null
  if (defaultGroup) return defaultGroup
  const labels = new Set([identity.label, defaultEntry && defaultEntry.label].map(normalizeMicLabel).filter(Boolean))
  for (const label of labels) {
    const matches = physical.filter(item => normalizeMicLabel(item.label) === label)
    if (matches.length === 1) return matches[0]
  }
  return null
}

/** @param {{deviceId?: string, label?: string} | null | undefined} device */
function normalizeDevice(device) {
  return {
    deviceId: device && typeof device.deviceId === 'string' ? device.deviceId : '',
    label: device && typeof device.label === 'string' ? device.label : '',
  }
}

/** @param {object} state */
export function isMicRecoveryActive(state) {
  return state.phase === 'waiting' || state.phase === 'connecting'
}

/** @param {{deviceId?: string, label?: string}} device */
export function capturingMic(device) {
  return { ...MIC_RECOVERY_IDLE, phase: 'capturing', device: normalizeDevice(device) }
}

/**
 * Apply one recovery decision.
 *
 * Attempts carry the serial from `requestAuto`/`requestManual`; settlement for a
 * superseded attempt is ignored. That makes a manual choice safe while an
 * automatic getUserMedia call is still pending.
 *
 * @param {object} state
 * @param {object} action
 */
export function micRecoveryReducer(state, action) {
  switch (action.type) {
    case 'start':
      return capturingMic(action.device)
    case 'stop':
      return state.phase === 'idle' ? state : MIC_RECOVERY_IDLE
    case 'lost':
      if (state.phase !== 'capturing') return state
      return {
        ...state,
        phase: 'waiting',
        pending: null,
        choice: null,
        mode: null,
        error: null,
        promptOpen: true,
      }
    case 'dismissPrompt':
      if (!isMicRecoveryActive(state) || !state.promptOpen) return state
      return { ...state, promptOpen: false }
    case 'openPrompt':
      if (!isMicRecoveryActive(state) || state.promptOpen) return state
      return { ...state, promptOpen: true }
    case 'requestAuto':
      // No device identity means there is nothing that can be recognised as the
      // original microphone; an explicit choice is the only safe way back.
      if (state.phase !== 'waiting' || state.choice || !isPhysicalMicDeviceId(state.device.deviceId)) return state
      return {
        ...state,
        phase: 'connecting',
        pending: state.device,
        mode: 'auto',
        error: null,
        attempt: state.attempt + 1,
      }
    case 'requestManual': {
      if (!isMicRecoveryActive(state)) return state
      const next = normalizeDevice(action.device)
      if (!isPhysicalMicDeviceId(next.deviceId)) return state
      return {
        ...state,
        phase: 'connecting',
        pending: next,
        choice: next,
        mode: 'manual',
        error: null,
        attempt: state.attempt + 1,
        promptOpen: true,
      }
    }
    case 'attemptFailed':
      if (state.phase !== 'connecting' || action.attempt !== state.attempt) return state
      return {
        ...state,
        phase: 'waiting',
        pending: null,
        error: typeof action.error === 'string' && action.error ? action.error : 'Error',
      }
    case 'attemptSucceeded':
      if (state.phase !== 'connecting' || action.attempt !== state.attempt) return state
      return {
        ...state,
        phase: 'capturing',
        device: normalizeDevice(action.device ?? state.pending),
        pending: null,
        choice: null,
        mode: null,
        error: null,
        promptOpen: false,
      }
    default:
      return state
  }
}

/** A DOMException name is enough for the prompt and never contains the device key. */
export function micErrorName(error) {
  return error && typeof error.name === 'string' && error.name ? error.name : 'Error'
}
