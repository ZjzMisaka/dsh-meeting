/**
 * Build the browser entry consumed by DSH from src/client.js and its modules.
 *
 * The bundle stays unminified so stack traces and the existing source-level
 * contract tests remain useful. Prettier runs on the generated file so the
 * repository-wide format check has one deterministic result.
 */
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import * as prettier from 'prettier'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const OUT = join(ROOT, 'client.js')

/**
 * @param {{write?: boolean}} [options]
 * @returns {Promise<{code: string, outputPath: string}>}
 */
export async function buildClient({ write = true } = {}) {
  const built = await build({
    absWorkingDir: ROOT,
    entryPoints: ['src/client.js'],
    outfile: OUT,
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
    logLevel: 'silent',
  })
  const config = (await prettier.resolveConfig(OUT)) ?? {}
  const code = await prettier.format(built.outputFiles[0].text, { ...config, filepath: OUT })
  if (write) writeFileSync(OUT, code, 'utf8')
  return { code, outputPath: OUT }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, outputPath } = await buildClient()
  console.log(`client bundle built: ${outputPath} (${code.length} bytes)`)
}
