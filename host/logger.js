/**
 * Daily log files for the host half: one file per concern per day, pruned after
 * `LOG_KEEP_DAYS` days.
 */
import { appendFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** One log file per prefix per day; `pruneLogs` and `makeLogger` both read this list. */
const LOG_PREFIXES = ['engine', 'translate']
/** Logs rotate daily and only the last three days are kept. */
const LOG_KEEP_DAYS = 3

const dayStamp = () => {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * Create the log directory, prune stale files and hand out the writers.
 *
 * @param {{logDir: string, keepDays?: number}} options
 * @returns {{log: (message: string) => void, makeLogger: (prefix: string) => (message: string) => void,
 *            logThrottled: (key: string, message: string) => void}}
 */
export function createLogging({ logDir, keepDays = LOG_KEEP_DAYS }) {
  let writeFailures = 0

  /**
   * Append one line to `logs/<prefix>-YYYY-MM-DD.log` and echo it on the console.
   * The first write failure is reported: a read-only or full disk must not look like
   * a working log while every later line is printed and lost.
   */
  const makeLogger = prefix => message => {
    console.log('[dsh-meeting] ' + message)
    try {
      appendFileSync(join(logDir, `${prefix}-${dayStamp()}.log`), `${new Date().toISOString()} ${message}\n`)
    } catch (error) {
      writeFailures += 1
      if (writeFailures === 1) console.error('[dsh-meeting] log write failed:', error.message)
    }
  }

  const log = makeLogger('translate')

  const pruneLogs = () => {
    try {
      const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000
      const logName = new RegExp(`^(?:${LOG_PREFIXES.join('|')})-(\\d{4})-(\\d{2})-(\\d{2})\\.log$`)
      for (const name of readdirSync(logDir)) {
        const match = name.match(logName)
        if (!match) continue
        const stamp = Date.parse(`${match[1]}-${match[2]}-${match[3]}T00:00:00`)
        if (Number.isFinite(stamp) && stamp < cutoff) rmSync(join(logDir, name), { force: true })
      }
    } catch {
      // Optional cleanup: a missing or unreadable logs directory must never block the plugin.
    }
  }

  /** Last message per key, for `logThrottled`. */
  const throttled = new Map()
  const LOG_THROTTLE_MS = 30000
  let lastSweepAt = 0
  /**
   * Drop entries older than the throttle window: they can never suppress a line
   * again, so keeping them would grow the map for the whole session.
   */
  const sweepThrottled = now => {
    lastSweepAt = now
    for (const [key, entry] of throttled) if (now - entry.at >= LOG_THROTTLE_MS) throttled.delete(key)
  }
  /**
   * Log the same message at most once per 30 seconds per key. A different message
   * from the same key is never suppressed, so a new failure still reaches the log.
   */
  const logThrottled = (key, message) => {
    const now = Date.now()
    if (now - lastSweepAt >= LOG_THROTTLE_MS) sweepThrottled(now)
    const last = throttled.get(key)
    if (last && last.message === message && now - last.at < LOG_THROTTLE_MS) return
    throttled.set(key, { message, at: now })
    log(message)
  }

  mkdirSync(logDir, { recursive: true })
  pruneLogs()

  return { log, makeLogger, logThrottled }
}
