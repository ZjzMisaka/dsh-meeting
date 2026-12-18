/**
 * The `meeting_*` tools the agent can call: status, transcript, control and the
 * validated minutes writer.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { join } from 'node:path'
import { formatCaption } from './minutes.js'

const evidenceSchema = {
  type: 'array',
  required: true,
  description: 'Transcript evidence for the whole claim. Use only ids from this meeting.',
  items: {
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string', required: true, description: 'Caption id, for example s0001.' },
      quote: {
        type: 'string',
        required: true,
        description: 'Exact contiguous text copied from that caption raw ASR text; never paraphrase or invent it.',
      },
      correctedQuote: {
        type: 'string',
        description:
          'Exact contiguous text from this same caption AI-corrected version. Required whenever that caption has a changed AI-corrected version; never mix captions.',
      },
    },
  },
}

const claimProperties = {
  text: { type: 'string', required: true, description: 'One self-contained assertion in one sentence.' },
  speaker: {
    type: 'string',
    description: 'Omit unless the whole claim belongs to one speaker. Canonical key such as remote:1 or mic:1.',
  },
  evidence: evidenceSchema,
}

const claimSchema = { type: 'object', additionalProperties: false, properties: claimProperties }

const actionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    task: { type: 'string', required: true, description: 'One action item.' },
    owner: { type: 'string', required: true, description: 'Owner from the transcript, or — when not stated.' },
    due: { type: 'string', required: true, description: 'Due date from the transcript, or — when not stated.' },
    speaker: {
      type: 'string',
      description: 'Optional canonical speaker key when the whole item belongs to one speaker.',
    },
    evidence: evidenceSchema,
  },
}

/**
 * @param {{ctx: *, client: *, meetings: string, minutes: *, logThrottled: (key: string, message: string) => void}} options
 */
export function registerTools({ ctx, client, meetings, minutes, logThrottled }) {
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
        'Read the live meeting transcript, one line per caption, formatted as [segment_id mm:ss] 麦克风发言人N: text or 远程端发言人N: text (or a user-assigned name). When AI correction changed a caption, the same id shows RAW and AI-CORRECTED versions. RAW is the citation record; AI-CORRECTED is a proposed contextual reading that can be the better meaning. The two source prefixes are separate speaker groups. To write minutes, read this transcript and pass a structured draft to meeting_write_minutes; that tool verifies every citation and writes minutes.md. Do not write minutes.md directly with a generic file tool if you want it marked verified. Do not paste the transcript into minutes.md.',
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
      name: 'meeting_write_minutes',
      description:
        'Verify and write structured meeting minutes for a meeting. Supply candidate claims with transcript ids, exact raw quotes, and exact corrected quotes from the same caption AI-corrected text whenever that caption has a changed correction. The tool deterministically checks ids, raw quotes, corrected quotes, times and speakers, then uses an independent model call to assess whether the cited evidence and any AI correction plausibly support every material part of each claim. The raw and corrected readings are weighed in context rather than treating either as automatically true. Unsupported or uncertain claims move to a review section; minutes.md and minutes.audit.json are written. Use meeting_transcript first. Never use this tool to self-certify raw Markdown.',
      parameters: {
        id: {
          type: 'string',
          description: 'Meeting id (YYYYMMDD-HHMMSS, or <id>/recut for a re-cut). Omit for the current meeting.',
        },
        draft: {
          type: 'object',
          required: true,
          additionalProperties: false,
          description:
            'Structured draft. Shape: { title, brief: { paragraph: Claim[], topics: Claim[] }, summary: Claim[], decisions: Claim[], actions: { task, owner, due, speaker?, evidence: Evidence[] }[], openQuestions: Claim[] }. Claim = { text, speaker?, evidence: { id, quote, correctedQuote? }[] }. Evidence.id is a caption id such as s0001; quote is an exact contiguous substring of that caption RAW text; correctedQuote is required when that caption has a changed AI-CORRECTED version and must be an exact contiguous substring of that same caption AI-CORRECTED text. speaker is optional and only for a claim wholly attributed to one canonical key (mic:1, remote:1). Use — for an unstated owner or due date.',
          properties: {
            title: { type: 'string', required: true, description: 'Short title.' },
            brief: {
              type: 'object',
              required: true,
              additionalProperties: false,
              properties: {
                paragraph: { type: 'array', required: true, items: claimSchema },
                topics: { type: 'array', required: true, items: claimSchema },
              },
            },
            summary: { type: 'array', required: true, items: claimSchema },
            decisions: { type: 'array', required: true, items: claimSchema },
            actions: { type: 'array', required: true, items: actionSchema },
            openQuestions: { type: 'array', required: true, items: claimSchema },
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, description: 'verified, partial or review.' },
            verified: { type: 'number', required: true },
            pending: { type: 'number', required: true },
            repaired: { type: 'number', required: true },
            dir: { type: 'string', required: true },
            message: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      async execute(args) {
        const written = await minutes.writeDraft({ id: args.id, draft: args.draft })
        const { verified, pending, repaired } = written.counts
        const message =
          pending === 0
            ? `Minutes verified and written: ${verified} claims, ${repaired} repaired. ${written.dir}`
            : `Minutes written with review required: ${verified} verified, ${pending} excluded from the main minutes, ${repaired} repaired. Details are in minutes.audit.json in ${written.dir}`
        return {
          status: written.status,
          verified,
          pending,
          repaired,
          dir: written.dir,
          message,
        }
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
