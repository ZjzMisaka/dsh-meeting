/**
 * Notice lifetime and identity rules. The React lifecycle hook stays in the
 * client entry; these pure rules can be exercised without a browser.
 */

/**
 * A progress notice lives until its job ends; an error stays until dismissed or
 * its condition changes; everything else fades after its window. `confirm` never
 * fades: it waits for an answer.
 */
export const NOTICE_TTL = {
  progress: 0,
  success: 5000,
  info: 8000,
  warning: 12000,
  error: 0,
  confirm: 0,
}

/** Event notices carry a serial; condition notices are told apart by what they say. */
export const noticeSignature = notice => String(notice.signature ?? `${notice.tone}:${notice.text}`)

/** The lifetime of one notice in milliseconds; 0 means "until dismissed". */
export const noticeTtl = notice => {
  if (typeof notice.ttl === 'number') return notice.ttl
  return NOTICE_TTL[notice.tone] ?? 0
}

/** Whether a notice that first appeared at `at` has expired by `now`. */
export const noticeExpired = (notice, at, now) => {
  const ttl = noticeTtl(notice)
  return ttl > 0 && now - at >= ttl
}
