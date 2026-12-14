/**
 * The three `meeting_*` tools the agent can call: status, transcript, control.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { join } from 'node:path'
import { formatCaption } from './minutes.js'

/**
 * @param {{ctx: *, client: *, meetings: string, logThrottled: (key: string, message: string) => void}} options
 */
export function registerTools({ ctx, client, meetings, logThrottled }) {
  ctx.tools.register(
    defineTool({
      name: 'meeting_status',
      description: 'Report whether a meeting is being recorded and how many captions it has.',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, description: 'idle, recording or offline.' },
            count: { type: 'number', required: true, description: 'Number of captions so far.' },
            dir: { type: 'string', description: 'Meeting directory, when a meeting exists.' },
          },
        },
        render: (_args, value) => [
          {
            type: 'text',
            text: `meeting: ${value.status}, ${value.count} captions${value.dir ? `, ${value.dir}` : ''}`,
          },
        ],
      },
      async execute() {
        const state = await client.status()
        // `count` is the in-memory window (capped); `countTotal` is what was recorded.
        const result = { status: state.status, count: state.countTotal ?? state.count ?? 0 }
        if (state.dir) result.dir = state.dir
        return result
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'meeting_transcript',
      description:
        'Read the live meeting transcript, one line per caption, formatted as [segment_id mm:ss] 麦克风发言人N: text or 远程发言人N: text (or a user-assigned name). The two source prefixes are separate speaker groups. Use it to write meeting minutes: create them next to the meeting directory as minutes.md with a short brief paragraph, then summary, decisions, action items and open questions, and link every bullet to its segment like [00:12:34](#s0012). Do not paste the transcript into minutes.md.',
      parameters: {
        limit: { type: 'number', description: 'Maximum number of recent captions to return (default 400, max 2000).' },
        id: {
          type: 'string',
          description: 'Meeting id (YYYYMMDD-HHMMSS, or <id>/recut for its re-cut). Omit to read the current meeting.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, description: 'idle, recording or offline.' },
            dir: { type: 'string', description: 'Meeting directory.' },
            transcript: { type: 'string', required: true, description: 'Formatted transcript lines.' },
            count: { type: 'number', required: true, description: 'Captions returned.' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.transcript || '(no captions yet)' }],
      },
      async execute(args) {
        const state = await client.status()
        const limit = Math.max(1, Math.min(2000, Number(args.limit ?? 400)))
        const wanted = args.id ? String(args.id) : null
        const currentId = state.dir ? String(state.dir).split(/[\\/]/).pop() : null
        // Compare the recorded total, not the capped in-memory window: only then does
        // "/state carries fewer captions than the meeting has" mean the file is needed.
        const total = state.countTotal ?? state.count ?? 0
        const targetId = wanted ?? (total > (state.captions ?? []).length ? currentId : null)
        let captions = state.captions ?? []
        if (targetId) {
          try {
            const detail = await client.getJson(`/meetings/${encodeURIComponent(targetId)}`)
            if (Array.isArray(detail.captions)) captions = detail.captions
          } catch (error) {
            // The tool still answers from the /state window; log once so a broken
            // detail endpoint is visible instead of looking like a short meeting.
            logThrottled('transcript-detail', `meeting detail failed: ${error.message}`)
          }
        }
        const lines = captions.slice(-limit).map(formatCaption)
        const result = { status: wanted ? 'idle' : state.status, transcript: lines.join('\n'), count: lines.length }
        if (targetId) result.dir = join(meetings, targetId)
        else if (state.dir) result.dir = state.dir
        return result
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'meeting_control',
      description:
        'Start or stop meeting recording. Starting creates a new meeting directory and launches the caption overlay.',
      parameters: {
        action: { type: 'string', description: 'start or stop.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, description: 'Resulting state.' },
            dir: { type: 'string', description: 'Meeting directory.' },
          },
        },
        render: (_args, value) => [
          { type: 'text', text: `meeting ${value.status}${value.dir ? ` (${value.dir})` : ''}` },
        ],
      },
      async execute(args) {
        const action = String(args.action ?? '')
        if (action === 'start' || action === 'stop') {
          const value = await client.api(`/${action}`)
          const result = { status: value.status }
          if (value.dir) result.dir = value.dir
          return result
        }
        const state = await client.status()
        const result = { status: state.status }
        if (state.dir) result.dir = state.dir
        return result
      },
    }),
  )
}
