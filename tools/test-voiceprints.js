/** Model-free voiceprint store, centroid and conservative matching rules. */
import assert from 'node:assert/strict'
import {
  VOICEPRINT_DIM,
  centroid,
  enrollProfile,
  emptyVoiceprints,
  matchVoiceprint,
  cosineSimilarity,
  normalizeVector,
  publicProfiles,
  removeProfileByName,
} from '../engine/lib/voiceprints.js'

const axis = (up, down = 0) => {
  const vector = new Array(VOICEPRINT_DIM).fill(0)
  vector[0] = up
  vector[1] = down
  return vector
}
const unit = vector => Array.from(normalizeVector(vector))

{
  assert.equal(cosineSimilarity(unit(axis(1)), unit(axis(1))), 1)
  assert.equal(cosineSimilarity(unit(axis(1)), unit(axis(0, 1))), 0)
  const combined = centroid([
    { vector: axis(1), seconds: 1 },
    { vector: axis(1), seconds: 3 },
  ])
  assert.equal(Math.abs(cosineSimilarity(combined, axis(1)) - 1) < 1e-5, true)
}

{
  const document = emptyVoiceprints()
  const alice = enrollProfile(document, {
    name: ' Alice ',
    source: 'mic',
    vector: axis(1),
    seconds: 6,
    meetingId: '20261219-050000',
    at: 100,
  })
  assert.equal(alice.name, 'Alice')
  assert.equal(alice.templates.length, 1)
  assert.equal(alice.templates[0].source, 'mic')
  const again = enrollProfile(document, { name: 'alice', source: 'mic', vector: axis(0, 1), seconds: 6, at: 200 })
  assert.equal(again.id, alice.id, 'the same name updates the existing profile')
  assert.equal(again.templates.length, 1, 'same-source enrollment merges into one centroid')
  assert.equal(cosineSimilarity(again.templates[0].vector, axis(1)) > 0.7, true)
  enrollProfile(document, { name: 'Alice', source: 'remote', vector: axis(1), seconds: 5, at: 300 })
  assert.equal(again.templates.length, 2, 'mic and remote templates stay separate acoustic domains')
  const profiles = publicProfiles(document)
  assert.equal('vector' in profiles[0].templates[0], false, 'vectors never cross the public API')
  assert.equal(removeProfileByName(document, 'ALICE'), 1)
  assert.equal(document.profiles.length, 0)
}

{
  const document = emptyVoiceprints()
  enrollProfile(document, { name: 'Alice', source: 'mic', vector: unit(axis(1)), seconds: 10 })
  enrollProfile(document, { name: 'Bob', source: 'mic', vector: unit(axis(0, 1)), seconds: 10 })
  const clear = matchVoiceprint(unit(axis(0.8, 0.6)), document.profiles, 'mic')
  assert.deepEqual(
    { name: clear?.name, score: clear?.score, margin: clear?.margin },
    { name: 'Alice', score: 0.8, margin: 0.2 },
  )
  assert.equal(matchVoiceprint(unit(axis(1, 1)), document.profiles, 'mic'), null, 'a tie is not a match')
  assert.equal(matchVoiceprint(unit(axis(1)), document.profiles, 'remote'), null, 'templates do not cross sources')
  const close = emptyVoiceprints()
  enrollProfile(close, { name: 'Alice', source: 'mic', vector: unit(axis(1)), seconds: 10 })
  enrollProfile(close, { name: 'Carol', source: 'mic', vector: unit(axis(0.985, 0.172)), seconds: 10 })
  assert.equal(matchVoiceprint(unit(axis(1)), close.profiles, 'mic'), null, 'a small winning margin is rejected')
}

console.log('voiceprints: normalization, enrollment merge, source isolation and conservative matching pass')
