/** Worker-thread SenseVoice decoder for provisional lines; finals never run here. */
import { parentPort, workerData } from 'node:worker_threads'
import { setHostModules } from './deps.js'
import { createRecognizer } from './asr.js'

const { models, language = 'auto', threads = 1, hostModules } = workerData

setHostModules(hostModules)

let recognizer = null

parentPort.on('message', message => {
  if (!message || typeof message !== 'object') return
  if (message.type === 'close') {
    parentPort.close()
    return
  }
  try {
    if (!recognizer) recognizer = createRecognizer({ models, language, threads })
    const result = recognizer.transcribe(message.samples, message.language ?? language)
    parentPort.postMessage({
      id: message.id,
      ok: true,
      text: result.text ?? '',
      lang: result.lang ?? null,
    })
  } catch (error) {
    parentPort.postMessage({
      id: message.id,
      ok: false,
      message: String(error && error.message ? error.message : error),
    })
  }
})
