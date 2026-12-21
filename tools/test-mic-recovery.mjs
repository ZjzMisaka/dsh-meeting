/** Browser-free contracts for microphone-loss recovery decisions. */
import assert from 'node:assert/strict'
import {
  capturingMic,
  findPhysicalMicrophone,
  isMicRecoveryActive,
  isPhysicalMicDeviceId,
  micErrorName,
  micRecoveryReducer,
  normalizeMicLabel,
} from '../src/client/mic-recovery.js'

const original = { deviceId: 'usb-headset', label: 'USB Headset' }
const other = { deviceId: 'built-in', label: 'Built-in microphone' }
const reduce = (state, type, extra = {}) => micRecoveryReducer(state, { type, ...extra })
const started = reduce(capturingMic(original), 'start', { device: original })
assert.equal(started.phase, 'capturing')
assert.equal(started.device.deviceId, original.deviceId)
assert.equal(isMicRecoveryActive(started), false, 'a healthy capture has no recovery prompt')

const lost = reduce(started, 'lost')
assert.equal(lost.phase, 'waiting')
assert.equal(lost.device.deviceId, original.deviceId, 'the device that dropped remains the recovery target')
assert.equal(lost.promptOpen, true, 'losing the active microphone asks for a device')
assert.equal(isMicRecoveryActive(lost), true)
assert.equal(reduce(lost, 'lost'), lost, 'duplicate devicechange evidence does not reset an incident')
assert.equal(reduce(capturingMic(original), 'lost', {}).device.deviceId, original.deviceId)
assert.equal(reduce(lost, 'lost').attempt, lost.attempt, 'no hidden attempt is started by the loss itself')

// Collapsing the prompt is only presentation. The original may still return and
// be reattached without the user selecting anything.
const collapsed = reduce(lost, 'dismissPrompt')
assert.equal(collapsed.promptOpen, false)
const auto = reduce(collapsed, 'requestAuto')
assert.equal(auto.phase, 'connecting', 'a collapsed prompt still allows original-device recovery')
assert.equal(auto.pending.deviceId, original.deviceId)
assert.equal(auto.mode, 'auto')
assert.equal(auto.attempt, lost.attempt + 1)
assert.equal(reduce(auto, 'requestAuto'), auto, 'one pending attempt cannot be joined by another')
assert.equal(reduce(auto, 'dismissPrompt').phase, 'connecting', 'collapsing does not cancel the attempt')

// A newer device event or choice makes the old attempt stale. Its late success
// must not replace the user's explicit choice, and stale failures are ignored.
const manual = reduce(auto, 'requestManual', { device: other })
assert.equal(manual.phase, 'connecting')
assert.equal(manual.pending.deviceId, other.deviceId)
assert.equal(manual.choice.deviceId, other.deviceId)
assert.equal(manual.mode, 'manual')
assert.equal(manual.attempt, auto.attempt + 1)
assert.equal(reduce(manual, 'attemptSucceeded', { attempt: auto.attempt, device: original }), manual)
assert.equal(reduce(manual, 'attemptFailed', { attempt: auto.attempt, error: 'NotReadableError' }), manual)

// A failed explicit choice stays selected so the returning old device cannot
// silently override it. Retrying the choice is another manual attempt.
const failed = reduce(manual, 'attemptFailed', { attempt: manual.attempt, error: 'NotReadableError' })
assert.equal(failed.phase, 'waiting')
assert.equal(failed.pending, null)
assert.equal(failed.choice.deviceId, other.deviceId)
assert.equal(failed.error, 'NotReadableError')
assert.equal(failed.promptOpen, true)
assert.equal(reduce(failed, 'requestAuto'), failed, 'the original returning must not override an explicit choice')
const retried = reduce(failed, 'requestManual', { device: other })
assert.ok(retried.attempt > manual.attempt)
assert.equal(retried.error, null)

// Nothing closes the prompt until an attempt for the current serial is confirmed.
const recovered = reduce(retried, 'attemptSucceeded', { attempt: retried.attempt, device: other })
assert.equal(recovered.phase, 'capturing')
assert.equal(recovered.device.deviceId, other.deviceId, 'the chosen device becomes the new baseline')
assert.equal(recovered.device.label, other.label)
assert.equal(recovered.pending, null)
assert.equal(recovered.choice, null)
assert.equal(recovered.promptOpen, false)
assert.equal(recovered.error, null)
assert.equal(isMicRecoveryActive(recovered), false)

// A new loss after switching targets the new baseline and allows automatic
// recovery again, now that no explicit choice is pending.
const lostAgain = reduce(recovered, 'lost')
assert.equal(lostAgain.device.deviceId, other.deviceId)
const autoAgain = reduce(lostAgain, 'requestAuto')
assert.equal(autoAgain.phase, 'connecting')
assert.equal(autoAgain.pending.deviceId, other.deviceId)

// Without a stable device id, automatic recovery cannot prove identity.
const anonymous = reduce(capturingMic({ deviceId: '', label: 'Unknown' }), 'lost')
assert.equal(reduce(anonymous, 'requestAuto'), anonymous)
assert.equal(reduce(anonymous, 'dismissPrompt').phase, 'waiting')

// Chromium's "default"/"communications" ids follow the next OS default. They are
// not physical identities and must never drive automatic reconnection after a
// replug; that was the path that silently reattached a different microphone.
assert.equal(isPhysicalMicDeviceId('default'), false)
assert.equal(isPhysicalMicDeviceId('COMMUNICATIONS'), false)
assert.equal(isPhysicalMicDeviceId(''), false)
assert.equal(isPhysicalMicDeviceId(null), false)
assert.equal(isPhysicalMicDeviceId('a1b2c3-hashed-device'), true)
const synthetic = reduce(capturingMic({ deviceId: 'default', label: 'Default - USB Headset' }), 'lost')
assert.equal(reduce(synthetic, 'requestAuto'), synthetic, 'the default alias cannot be auto-reconnected')
assert.equal(
  reduce(synthetic, 'requestManual', { device: { deviceId: 'default', label: 'Default - Other' } }),
  synthetic,
  'a synthetic alias is not a selectable physical device either',
)
const physicalChoice = reduce(synthetic, 'requestManual', { device: other })
assert.equal(physicalChoice.phase, 'connecting')
assert.equal(physicalChoice.pending.deviceId, other.deviceId)

// Resolving a default-following capture to its hardware at meeting start.
const devicesAtStart = [
  { kind: 'audioinput', deviceId: 'default', groupId: 'group-usb', label: 'Default - USB Headset' },
  { kind: 'audiooutput', deviceId: 'default', groupId: 'group-speaker', label: 'Default - Speakers' },
  { kind: 'audioinput', deviceId: 'usb-hash', groupId: 'group-usb', label: 'USB Headset' },
  { kind: 'audioinput', deviceId: 'builtin-hash', groupId: 'group-builtin', label: 'Built-in microphone' },
]
assert.equal(normalizeMicLabel('Default - USB Headset'), 'USB Headset')
assert.equal(normalizeMicLabel('Communications - USB Headset'), 'USB Headset')
assert.equal(
  findPhysicalMicrophone(devicesAtStart, { groupId: 'group-usb', label: 'Default - USB Headset' }).deviceId,
  'usb-hash',
  'the default track group resolves to real hardware',
)
assert.equal(
  findPhysicalMicrophone(devicesAtStart, { label: 'Default - USB Headset' }).deviceId,
  'usb-hash',
  'the normalized label resolves to real hardware when groupId is absent',
)
assert.equal(
  findPhysicalMicrophone([devicesAtStart[0], devicesAtStart[3]], { label: 'Default - USB Headset' }),
  null,
  'a sole unrelated physical input is not silently chosen',
)
assert.equal(
  findPhysicalMicrophone(
    [
      { kind: 'audioinput', deviceId: 'default', label: 'Default - Microphone' },
      { kind: 'audioinput', deviceId: 'hash-1', label: 'Microphone' },
      { kind: 'audioinput', deviceId: 'hash-2', label: 'Microphone' },
    ],
    { label: 'Default - Microphone' },
  ),
  null,
  'an ambiguous list is not guessed',
)
assert.equal(findPhysicalMicrophone([{ kind: 'audioinput', deviceId: 'default' }], { label: 'Default' }), null)

// Invalid or duplicate transitions are no-ops.
assert.equal(reduce(started, 'requestAuto'), started)
assert.equal(reduce(started, 'requestManual', { device: other }), started)
assert.equal(reduce(started, 'attemptFailed', { attempt: 0, error: 'x' }), started)
assert.equal(reduce(lost, 'attemptSucceeded', { attempt: lost.attempt, device: original }), lost)
assert.equal(reduce(lost, 'requestManual', { device: { deviceId: '' } }), lost)
assert.equal(reduce(lost, 'stop').phase, 'idle')
assert.equal(reduce(lost, 'stop').promptOpen, false)
assert.equal(reduce(lost, 'lost').phase, 'waiting', 'stop is not undone by a late ended event')

assert.equal(micErrorName({ name: 'NotReadableError' }), 'NotReadableError')
assert.equal(micErrorName(new Error('plain')), 'Error')

console.log('mic recovery: prompt, auto-reconnect and explicit-choice precedence passed')
