/**
 * Where the on-demand ONNX Runtime lives, and when it counts as installed.
 *
 * The engine loads it from the data directory instead of `node_modules`, so the path
 * and the completeness check are the contract between the download and the re-cut;
 * a download that unpacks the package but not its binding must not look installed.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ORT_VERSION, ortInstalled, ortRoot } from '../engine/lib/ort-runtime.js'

const urls = JSON.parse(readFileSync(new URL('../engine/lib/model-urls.json', import.meta.url), 'utf8'))
assert.equal(ORT_VERSION, urls.onnxRuntime.version, 'the runtime version comes from model-urls.json')

const dataRoot = mkdtempSync(join(tmpdir(), 'dsh-ort-'))
assert.equal(ortRoot(dataRoot), join(dataRoot, 'ort', ORT_VERSION))
assert.equal(ortInstalled(dataRoot), false, 'an empty data directory has no runtime')

const pkg = join(ortRoot(dataRoot), 'node_modules', 'onnxruntime-node')
const binding = join(pkg, 'bin', 'napi-v6', process.platform, process.arch, 'onnxruntime_binding.node')
mkdirSync(join(pkg, 'bin', 'napi-v6', process.platform, process.arch), { recursive: true })
writeFileSync(join(pkg, 'package.json'), '{}')
assert.equal(ortInstalled(dataRoot), false, 'a package without its binding is not usable')

writeFileSync(binding, '')
assert.equal(ortInstalled(dataRoot), true, 'package plus binding is an installed runtime')

console.log('ort runtime: all checks passed')
