/** Small helpers shared by more than one host module. */

/**
 * Exponential backoff in milliseconds: `base` doubled per attempt, never above
 * `cap`, and the first attempt waits exactly `base`.
 *
 * @param {number} attempts 1 for the first retry, 2 for the second, and so on
 * @param {{base: number, cap: number}} bounds
 * @returns {number} the delay in milliseconds
 */
export const backoff = (attempts, { base, cap }) => Math.min(cap, base * Math.pow(2, Math.max(0, attempts - 1)))
