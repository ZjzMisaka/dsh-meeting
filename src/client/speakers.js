/** Capture-source and speaker-key rules shared by the transcript and speaker menu. */

/** A caption's capture source: `mic` / `remote`, or null on legacy meetings. */
export const sourceOfCaption = caption =>
  caption && (caption.source === 'mic' || caption.source === 'remote') ? caption.source : null

/** Speaker numbers are local to a source, so UI keys always carry the source. */
export const speakerKeyOf = caption => {
  if (!caption || caption.speaker == null) return null
  const source = sourceOfCaption(caption)
  return `${source ? `${source}:` : ''}${caption.speaker}`
}

export const parseSpeakerRef = key => {
  const text = String(key)
  const at = text.indexOf(':')
  if (at < 0) return { source: null, speaker: Number(text) }
  const source = text.slice(0, at)
  return {
    source: source === 'mic' || source === 'remote' ? source : null,
    speaker: Number(text.slice(at + 1)),
  }
}

export const autoSpeakerLabel = (t, source, n) =>
  source === 'mic' ? t('micSpeaker', { n }) : source === 'remote' ? t('remoteSpeaker', { n }) : t('speaker', { n })

export const captionSpeakerLabel = (t, caption) =>
  caption.speakerName ||
  (caption.speaker == null ? caption.voiceMatch?.name : null) ||
  autoSpeakerLabel(t, sourceOfCaption(caption), caption.speaker)

export const speakerRefLabel = (t, key, name) => {
  if (name) return name
  const parsed = parseSpeakerRef(key)
  return autoSpeakerLabel(t, parsed.source, parsed.speaker)
}

/** Whether a saved profile has a template from this speaker's capture source. */
export const hasVoiceprintFor = (profiles, name, source) => {
  const target = String(name ?? '')
    .trim()
    .toLocaleLowerCase()
  if (!target) return false
  const profile = (profiles ?? []).find(
    item =>
      String(item?.name ?? '')
        .trim()
        .toLocaleLowerCase() === target,
  )
  if (!profile) return false
  const track = source === 'mic' || source === 'remote' ? source : 'legacy'
  return (profile.templates ?? []).some(template => template?.source === track)
}
