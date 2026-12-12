/**
 * The engine child process: spawn it with the arguments the engine expects, echo
 * its output into the engine log one line at a time, and stop it on unload.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

/**
 * Log a child's output one complete line at a time. The decoder keeps a multibyte
 * character that a chunk boundary split, and a half line waits for the rest, so an
 * engine line is one log line instead of one line per pipe chunk.
 */
const pipeLines = (stream, write) => {
  const decoder = new StringDecoder('utf8')
  let pending = ''
  const drain = () => {
    while (pending.includes('\n')) {
      const index = pending.indexOf('\n')
      const line = pending.slice(0, index).trim()
      pending = pending.slice(index + 1)
      if (line) write(line)
    }
  }
  stream.on('data', data => {
    pending += decoder.write(data)
    drain()
  })
  stream.on('end', () => {
    pending += decoder.end()
    drain()
    if (pending.trim()) write(pending.trim())
    pending = ''
  })
}

/**
 * The DSH install ships the packages the engine borrows, because a `link:` install
 * has no node_modules of its own. Only `ws` is probed: every DSH install has it, and
 * sherpa-onnx-node sits beside it in the same directory.
 */
const findHostModules = () => {
  const candidates = []
  if (process.env.DSH_INSTALL_DIR) candidates.push(join(process.env.DSH_INSTALL_DIR, 'node_modules'))
  candidates.push(join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules'))
  candidates.push(join(dirname(process.execPath), 'resources', 'app', 'dsh', 'node_modules'))
  return candidates.find(dir => existsSync(join(dir, 'ws', 'package.json')))
}

/**
 * @param {{root: string, enginePath: string, models: string, meetings: string, overlay: string,
 *          systemAudio: string, port: number, writeLog: (line: string) => void}} options
 * @returns {{start: () => void, stop: () => void}}
 */
export function createEngineProcess({ root, enginePath, models, meetings, overlay, systemAudio, port, writeLog }) {
  let child = null
  let stopping = false
  const hostModules = findHostModules()
  // Where the engine keeps settings.json and the name book. Unset means "beside
  // the models", which is what every existing install already does.
  const dataRoot = process.env.DSH_MEETING_DATA || ''

  const start = () => {
    if (child) return
    if (!existsSync(enginePath)) {
      console.error('[dsh-meeting] engine entry missing:', enginePath)
      return
    }
    mkdirSync(models, { recursive: true })
    child = spawn(
      process.execPath,
      [
        enginePath,
        '--models',
        models,
        '--root',
        meetings,
        '--port',
        String(port),
        // No token is passed: the engine is loopback-only and its CORS/WS origin
        // checks are what keep other pages out. An empty `--token` only looked
        // like authentication that was configured.
        '--overlay',
        existsSync(overlay) ? overlay : '',
        '--system-audio',
        existsSync(systemAudio) ? systemAudio : '',
        ...(dataRoot ? ['--data', dataRoot] : []),
        ...(hostModules ? ['--host-modules', hostModules] : []),
      ],
      {
        cwd: root,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    )
    pipeLines(child.stdout, writeLog)
    pipeLines(child.stderr, writeLog)
    child.on('exit', code => {
      child = null
      if (!stopping) console.error(`[dsh-meeting] engine exited (${code}); see engine logs above`)
    })
  }

  const stop = () => {
    stopping = true
    child?.kill()
    child = null
  }

  return { start, stop }
}
