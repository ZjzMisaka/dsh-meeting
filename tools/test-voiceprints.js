/** Model-free voiceprint store: migration, multi-template enrollment, management and matching. */
import assert from 'node:assert/strict'
import {
  VOICEPRINT_DIM,
  MAX_TEMPLATES_PER_SOURCE,
  centroid,
  emptyVoiceprints,
  enrollTemplate,
  mergeProfiles,
  matchVoiceprint,
  migrateVoiceprints,
  planEnrollment,
  cosineSimilarity,
  normalizeVector,
  publicProfiles,
  removeProfile,
  removeTemplate,
  removeTemplatesForMeetings,
  renameProfile,
  voiceprintsNeedRewrite,
} from '../engine/lib/voiceprints.js'

const basis = (index, value = 1) => {
  const vector = new Array(VOICEPRINT_DIM).fill(0)
  vector[index] = value
  return vector
}
const unit = vector => Array.from(normalizeVector(vector))
const near = (index, mixIndex, weight) => {
  const vector = basis(index)
  vector[mixIndex] = weight
  return unit(vector)
}

{
  assert.equal(cosineSimilarity(unit(basis(0)), unit(basis(0))), 1)
  assert.equal(cosineSimilarity(unit(basis(0)), unit(basis(1))), 0)
  const combined = centroid([
    { vector: basis(0), seconds: 1 },
    { vector: basis(0), seconds: 3 },
  ])
  assert.equal(Math.abs(cosineSimilarity(combined, basis(0)) - 1) < 1e-5, true)
}

{
  // Version 1 stores one template per source without ids, origins or samples.
  const legacy = {
    version: 1,
    model: 'wespeaker-resnet34',
    profiles: [
      {
        id: 'profile-old',
        name: 'Alice',
        createdAt: 10,
        updatedAt: 20,
        templates: [
          { source: 'mic', vector: basis(0), seconds: 12.5, updatedAt: 20, meetingId: '20261219-050000' },
          { source: 'remote', vector: basis(1), seconds: 8, updatedAt: 15, meetingId: '20261219-051000' },
        ],
      },
    ],
  }
  assert.equal(voiceprintsNeedRewrite(legacy), true)
  const migrated = migrateVoiceprints(legacy)
  assert.equal(migrated.version, 2)
  assert.equal(migrated.profiles[0].id, 'profile-old')
  assert.equal(migrated.profiles[0].templates.length, 2)
  assert.equal(typeof migrated.profiles[0].templates[0].id, 'string')
  assert.deepEqual(
    migrated.profiles[0].templates[0].origins.map(origin => origin.meetingId),
    ['20261219-050000'],
  )
  assert.equal(migrated.profiles[0].templates[0].sample, undefined, 'old templates have no audition sample')
  assert.equal(voiceprintsNeedRewrite(migrated), false)
  const view = publicProfiles(migrated)
  assert.equal('vector' in view[0].templates[0], false, 'vectors never cross the public API')
  assert.equal('file' in (view[0].templates[0].sample ?? {}), false, 'local sample names stay private')
  assert.equal(migrateVoiceprints({ ...legacy, version: 99 }), null)
  assert.equal(migrateVoiceprints({ ...legacy, model: 'other-model' }), null)
}

{
  const document = emptyVoiceprints()
  const first = enrollTemplate(document, {
    name: ' Alice ',
    source: 'mic',
    vector: basis(0),
    seconds: 6,
    meetingId: 'm1',
    at: 100,
  })
  assert.equal(first.ok, true)
  assert.equal(first.action, 'added')
  assert.equal(first.profile.name, 'Alice')
  assert.equal(first.profile.templates.length, 1)
  assert.equal(first.template.source, 'mic')
  assert.equal(first.template.origins[0].meetingId, 'm1')

  // An almost identical same-source sample updates the template; it does not
  // take a second slot. The same meeting is kept once in the provenance list.
  const merged = enrollTemplate(document, {
    profileId: first.profile.id,
    name: 'Alice',
    source: 'mic',
    vector: near(0, 9, 0.05),
    seconds: 6,
    meetingId: 'm1',
    at: 200,
  })
  assert.equal(merged.ok, true)
  assert.equal(merged.action, 'merged')
  assert.equal(merged.profile.templates.length, 1, 'similar enrollment merges into the same template')
  assert.equal(merged.template.id, first.template.id)
  assert.equal(merged.template.seconds > 10, true)
  assert.equal(merged.template.origins.length, 1, 'one origin per meeting')
  assert.equal(document.profiles.length, 1)

  // An unlike sample becomes its own template, not an average with the first.
  const different = enrollTemplate(document, {
    profileId: first.profile.id,
    name: 'Alice',
    source: 'mic',
    vector: basis(1),
    seconds: 5,
    meetingId: 'm2',
    at: 300,
  })
  assert.equal(different.action, 'added')
  assert.equal(different.profile.templates.length, 2)

  // A different capture source has its own template slots.
  const remote = enrollTemplate(document, {
    profileId: first.profile.id,
    name: 'Alice',
    source: 'remote',
    vector: basis(5),
    seconds: 4,
    meetingId: 'm2',
    at: 310,
  })
  assert.equal(remote.action, 'added')
  assert.equal(remote.profile.templates.length, 3)

  // Fill the microphone source to the limit.
  for (let index = 2; index < MAX_TEMPLATES_PER_SOURCE; index++) {
    const added = enrollTemplate(document, {
      profileId: first.profile.id,
      source: 'mic',
      vector: basis(index),
      seconds: 3,
      meetingId: `fill-${index}`,
      at: 400 + index,
    })
    assert.equal(added.action, 'added')
  }
  assert.equal(document.profiles[0].templates.filter(item => item.source === 'mic').length, MAX_TEMPLATES_PER_SOURCE)
  const before = JSON.stringify(document)
  const full = enrollTemplate(document, {
    profileId: first.profile.id,
    source: 'mic',
    vector: basis(20),
    seconds: 3,
    meetingId: 'm20',
    at: 500,
  })
  assert.equal(full.ok, false)
  assert.equal(full.error, 'template-limit')
  assert.equal(full.source, 'mic')
  assert.equal(JSON.stringify(document), before, 'a full source is not changed until a replacement is chosen')

  // Even at the limit, an almost identical sample still merges into its template.
  const mergeAtLimit = enrollTemplate(document, {
    profileId: first.profile.id,
    source: 'mic',
    vector: near(1, 20, 0.03),
    seconds: 3,
    meetingId: 'm21',
    at: 510,
  })
  assert.equal(mergeAtLimit.ok, true)
  assert.equal(mergeAtLimit.action, 'merged')

  // Choosing a template to replace swaps its vector and resets its provenance.
  const replaced = enrollTemplate(document, {
    profileId: first.profile.id,
    source: 'mic',
    vector: basis(20),
    seconds: 3,
    meetingId: 'm20',
    at: 520,
    replaceTemplateId: different.template.id,
  })
  assert.equal(replaced.ok, true)
  assert.equal(replaced.action, 'replaced')
  assert.equal(replaced.template.id, different.template.id)
  assert.equal(cosineSimilarity(replaced.template.vector, basis(20)) > 0.99, true)
  assert.deepEqual(
    replaced.template.origins.map(origin => origin.meetingId),
    ['m20'],
  )

  // A replacement that is close to another remaining template merges into that one.
  const replaceIntoMerge = enrollTemplate(document, {
    profileId: first.profile.id,
    source: 'mic',
    vector: basis(2),
    seconds: 3,
    meetingId: 'm22',
    at: 530,
    replaceTemplateId: replaced.template.id,
  })
  assert.equal(replaceIntoMerge.ok, true)
  assert.equal(replaceIntoMerge.action, 'replaced')
  assert.notEqual(replaceIntoMerge.template.id, replaced.template.id)
  assert.equal(replaceIntoMerge.replacedTemplateId, replaced.template.id)
  assert.equal(
    document.profiles[0].templates.filter(item => item.source === 'mic').length,
    MAX_TEMPLATES_PER_SOURCE - 1,
  )

  // With an existing profile id, a name is only a label: it does not rename it.
  const labelled = enrollTemplate(document, {
    profileId: first.profile.id,
    name: 'Alice Smith',
    source: 'mic',
    vector: basis(30),
    seconds: 3,
    meetingId: 'm30',
    at: 540,
  })
  assert.equal(labelled.ok, true)
  assert.equal(document.profiles[0].name, 'Alice')

  const sampleDocument = emptyVoiceprints()
  const sampled = enrollTemplate(sampleDocument, {
    name: 'Sam',
    source: 'mic',
    vector: basis(0),
    seconds: 3,
    meetingId: 'm1',
    at: 600,
    sample: { file: 'sample.wav', meetingId: 'm1', source: 'mic', t0: 1, t1: 4, seconds: 3, at: 600 },
  })
  const publicSample = publicProfiles(sampleDocument)[0].templates[0]
  assert.equal(publicSample.hasSample, true)
  assert.equal('file' in publicSample.sample, false)
  assert.equal('vector' in publicSample, false)
  assert.equal(sampled.template.sample.file, 'sample.wav')
}

{
  // Display names may collide; an id or an explicit new-profile request resolves it.
  const document = emptyVoiceprints()
  const first = enrollTemplate(document, { name: '张伟', source: 'mic', vector: basis(0), seconds: 4 })
  const second = enrollTemplate(document, {
    name: '张伟',
    source: 'mic',
    vector: basis(1),
    seconds: 4,
    newProfile: true,
  })
  assert.equal(document.profiles.length, 2, 'the same name does not merge two identities')
  assert.notEqual(first.profile.id, second.profile.id)
  const ambiguous = enrollTemplate(document, { name: '张伟', source: 'mic', vector: basis(2), seconds: 4 })
  assert.equal(ambiguous.ok, false)
  assert.equal(ambiguous.error, 'ambiguous-profile')
  assert.equal(ambiguous.profiles.length, 2)
  const explicit = enrollTemplate(document, {
    profileId: second.profile.id,
    name: '张伟',
    source: 'mic',
    vector: basis(2),
    seconds: 4,
  })
  assert.equal(explicit.ok, true)
  assert.equal(explicit.profile.id, second.profile.id)

  // A name with no profile creates one, as before.
  const created = enrollTemplate(document, { name: '李娜', source: 'mic', vector: basis(3), seconds: 4 })
  assert.equal(created.ok, true)
  assert.equal(document.profiles.length, 3)

  assert.equal(renameProfile(document, { id: second.profile.id, name: '张伟（客户）' }).profile.name, '张伟（客户）')
  assert.equal(renameProfile(document, { id: 'missing', name: 'x' }).ok, false)
  assert.equal(renameProfile(document, { id: created.profile.id, name: '  ' }).ok, false)

  // Deleting the last template removes the now-empty profile.
  const removed = removeTemplate(document, { profileId: created.profile.id, templateId: created.template.id })
  assert.equal(removed.ok, true)
  assert.equal(removed.profileRemoved, true)
  assert.equal(
    document.profiles.some(profile => profile.id === created.profile.id),
    false,
  )
  assert.equal(removeTemplate(document, { profileId: second.profile.id, templateId: 'missing' }).ok, false)
  assert.equal(removeProfile(document, second.profile.id), 1)
  assert.equal(document.profiles.length, 1)
}

{
  const document = emptyVoiceprints()
  const target = enrollTemplate(document, {
    name: 'Alice',
    source: 'mic',
    vector: basis(0),
    seconds: 6,
    meetingId: 'm1',
    at: 100,
    sample: { file: 'target.wav', meetingId: 'm1', source: 'mic', t0: 0, t1: 6, seconds: 6, at: 100 },
  })
  enrollTemplate(document, {
    profileId: target.profile.id,
    source: 'remote',
    vector: basis(0),
    seconds: 4,
    meetingId: 'm1',
    at: 110,
  })
  const source = enrollTemplate(document, {
    name: 'Alice W',
    source: 'mic',
    vector: near(0, 20, 0.03),
    seconds: 6,
    meetingId: 'm2',
    at: 200,
    sample: { file: 'source.wav', meetingId: 'm2', source: 'mic', t0: 0, t1: 6, seconds: 6, at: 200 },
  })
  enrollTemplate(document, {
    profileId: source.profile.id,
    source: 'mic',
    vector: basis(1),
    seconds: 4,
    meetingId: 'm2',
    at: 210,
  })
  assert.equal(document.profiles.length, 2)
  const merged = mergeProfiles(document, {
    fromId: source.profile.id,
    intoId: target.profile.id,
    name: 'Alice',
    at: 300,
  })
  assert.equal(merged.ok, true)
  assert.equal(merged.mergedTemplates, 1, 'the close microphone template folds into the target one')
  assert.equal(document.profiles.length, 1)
  const profile = document.profiles[0]
  assert.equal(profile.name, 'Alice')
  const micTemplates = profile.templates.filter(template => template.source === 'mic')
  assert.equal(micTemplates.length, 2, 'the unlike microphone template is kept, not dropped')
  assert.equal(profile.templates.filter(template => template.source === 'remote').length, 1)
  const folded = micTemplates.find(template => template.sample?.file === 'target.wav')
  assert.ok(folded, 'the target keeps its own audition sample')
  assert.deepEqual(folded.origins.map(origin => origin.meetingId).sort(), ['m1', 'm2'])
  assert.equal(folded.seconds > 10, true)
  assert.equal(mergeProfiles(document, { fromId: 'missing', intoId: target.profile.id }).ok, false)
  assert.equal(mergeProfiles(document, { fromId: target.profile.id, intoId: target.profile.id }).ok, false)

  // A merge never silently drops templates just to satisfy the enrollment cap.
  const overflowing = emptyVoiceprints()
  const left = enrollTemplate(overflowing, { name: 'Many', source: 'mic', vector: basis(0), seconds: 3 })
  for (let index = 1; index < MAX_TEMPLATES_PER_SOURCE; index++) {
    enrollTemplate(overflowing, { profileId: left.profile.id, source: 'mic', vector: basis(index), seconds: 3 })
  }
  const right = enrollTemplate(overflowing, { name: 'Many 2', source: 'mic', vector: basis(100), seconds: 3 })
  for (let index = 101; index < 100 + MAX_TEMPLATES_PER_SOURCE; index++) {
    enrollTemplate(overflowing, { profileId: right.profile.id, source: 'mic', vector: basis(index), seconds: 3 })
  }
  mergeProfiles(overflowing, { fromId: right.profile.id, intoId: left.profile.id })
  assert.equal(overflowing.profiles.length, 1)
  assert.equal(overflowing.profiles[0].templates.length, MAX_TEMPLATES_PER_SOURCE * 2)
}

{
  const document = emptyVoiceprints()
  const profile = enrollTemplate(document, {
    name: 'Alice',
    source: 'mic',
    vector: basis(0),
    seconds: 5,
    meetingId: 'meeting-a',
    at: 100,
  }).profile
  enrollTemplate(document, {
    profileId: profile.id,
    source: 'mic',
    vector: basis(1),
    seconds: 5,
    meetingId: 'meeting-a/recut',
    at: 110,
  })
  enrollTemplate(document, {
    profileId: profile.id,
    source: 'mic',
    vector: basis(2),
    seconds: 5,
    meetingId: 'meeting-b',
    at: 120,
  })
  enrollTemplate(document, {
    profileId: profile.id,
    source: 'mic',
    vector: basis(3),
    seconds: 5,
    meetingId: 'meeting-c',
    at: 130,
  })
  const onlyRecut = JSON.parse(JSON.stringify(document))
  assert.equal(
    removeTemplatesForMeetings(onlyRecut, ['meeting-a/recut']),
    1,
    'deleting a re-cut does not match its original',
  )
  assert.equal(onlyRecut.profiles[0].templates.length, 3)
  assert.equal(
    removeTemplatesForMeetings(document, ['meeting-a']),
    2,
    'deleting the original also matches its re-cut origins',
  )
  assert.equal(document.profiles[0].templates.length, 2)
  assert.equal(
    document.profiles[0].templates.some(template => template.origins.some(origin => origin.meetingId === 'meeting-a')),
    false,
  )
  assert.equal(removeTemplatesForMeetings(document, ['meeting-b']), 1)
  assert.equal(removeTemplatesForMeetings(document, ['meeting-b']), 0, 'already-removed meetings do nothing')
  // Deleting the last remaining meeting also removes the empty profile.
  const lastDocument = emptyVoiceprints()
  enrollTemplate(lastDocument, { name: 'Solo', source: 'mic', vector: basis(0), seconds: 3, meetingId: 'only' })
  assert.equal(removeTemplatesForMeetings(lastDocument, ['only']), 1)
  assert.equal(lastDocument.profiles.length, 0)
}

{
  const document = emptyVoiceprints()
  const alice = enrollTemplate(document, { name: 'Alice', source: 'mic', vector: unit(basis(0)), seconds: 10 }).profile
  enrollTemplate(document, { profileId: alice.id, source: 'mic', vector: unit(basis(2)), seconds: 10 })
  enrollTemplate(document, { name: 'Bob', source: 'mic', vector: unit(basis(1)), seconds: 10 })
  const query = unit([0.8, 0.6, ...new Array(VOICEPRINT_DIM - 2).fill(0)])
  const clear = matchVoiceprint(query, document.profiles, 'mic')
  assert.equal(clear?.name, 'Alice')
  assert.equal(clear?.score, 0.8, 'the best template of a profile decides its score')
  assert.equal(clear?.margin, 0.2)
  assert.equal(
    matchVoiceprint(unit([1, 1, ...new Array(VOICEPRINT_DIM - 2).fill(0)]), document.profiles, 'mic'),
    null,
    'a tie is not a match',
  )
  assert.equal(matchVoiceprint(unit(basis(1)), document.profiles, 'remote'), null, 'templates do not cross sources')
  const close = emptyVoiceprints()
  enrollTemplate(close, { name: 'Alice', source: 'mic', vector: unit(basis(0)), seconds: 10 })
  enrollTemplate(close, {
    name: 'Carol',
    source: 'mic',
    vector: unit([0.985, 0.172, ...new Array(VOICEPRINT_DIM - 2).fill(0)]),
    seconds: 10,
  })
  assert.equal(matchVoiceprint(unit(basis(0)), close.profiles, 'mic'), null, 'a small winning margin is rejected')
  const weak = emptyVoiceprints()
  enrollTemplate(weak, { name: 'Alice', source: 'mic', vector: unit(basis(0)), seconds: 10 })
  assert.equal(
    matchVoiceprint(unit([0.3, 0.95, ...new Array(VOICEPRINT_DIM - 2).fill(0)]), weak.profiles, 'mic'),
    null,
    'a low score is rejected even with no competitor',
  )
}

{
  // Planning is a pure read: it describes the merge arithmetic and never
  // changes the document. An explicit newTemplate skips the merge and adds a
  // separate slot, leaving the close existing template byte-for-byte intact.
  const document = emptyVoiceprints()
  const first = enrollTemplate(document, {
    name: 'Alice',
    source: 'mic',
    vector: unit(basis(0)),
    seconds: 6,
    meetingId: 'm1',
    at: 1,
  })
  const before = JSON.stringify(document)
  const closeVector = near(0, 9, 0.05)
  const plan = planEnrollment(document, {
    profileId: first.profile.id,
    source: 'mic',
    vector: closeVector,
    seconds: 9,
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.action, 'merged')
  assert.equal(plan.merge.templateId, first.template.id)
  assert.equal(plan.merge.oldSeconds, 6)
  assert.equal(plan.merge.newSeconds, 9)
  assert.equal(plan.merge.oldWeight, 6)
  assert.equal(plan.merge.newWeight, 9)
  assert.equal(plan.merge.resultSeconds, 15)
  assert.equal(plan.merge.newShare, 0.6)
  assert.equal(plan.canAddNew, true)
  assert.equal(plan.similarity > 0.8, true)
  assert.equal(JSON.stringify(document), before, 'planning never writes the document')

  const addPlan = planEnrollment(document, {
    profileId: first.profile.id,
    source: 'mic',
    vector: closeVector,
    seconds: 9,
    newTemplate: true,
  })
  assert.equal(addPlan.action, 'added')
  assert.equal(addPlan.merge, null)
  const beforeVector = JSON.stringify(first.template.vector)
  const added = enrollTemplate(document, {
    profileId: first.profile.id,
    source: 'mic',
    vector: closeVector,
    seconds: 9,
    meetingId: 'm2',
    at: 2,
    newTemplate: true,
  })
  assert.equal(added.ok, true)
  assert.equal(added.action, 'added')
  assert.equal(document.profiles[0].templates.length, 2)
  const original = document.profiles[0].templates.find(item => item.id === first.template.id)
  assert.equal(JSON.stringify(original.vector), beforeVector, 'newTemplate leaves the existing vector untouched')
  assert.equal(original.seconds, 6)
  assert.deepEqual(
    original.origins.map(origin => origin.meetingId),
    ['m1'],
  )
}

console.log(
  'voiceprints: migration, multi-template enrollment, management, meeting cleanup and conservative matching pass',
)
