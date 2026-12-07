"""Client: AudioWorklet capture with reconnect, and the expected-speaker field."""
import io

path = r'F:\_programming\deepseek\dsh-meeting\client.js'
s = io.open(path, encoding='utf-8').read()


def sub(old, new):
    global s
    assert old in s, old[:80]
    s = s.replace(old, new, 1)


# ---- dictionary entries ----
sub("        thresholdLabel: '说话人阈值',",
    "        expectedSpeakers: '预计人数',\n        expectedHint: '0 为自动识别',\n        thresholdLabel: '说话人阈值',")
sub("        thresholdLabel: 'Speaker threshold',",
    "        expectedSpeakers: 'Expected speakers',\n        expectedHint: '0 = automatic',\n        thresholdLabel: 'Speaker threshold',")
sub("        thresholdLabel: '話者の閏値',",
    "        expectedSpeakers: '想定人数',\n        expectedHint: '0 は自動',\n        thresholdLabel: '話者の閾値',")

# ---- settings field ----
sub("""                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
                    h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, t('thresholdLabel')),""",
    """                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
                    h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, t('expectedSpeakers')),
                    numberInput(settings.expectedSpeakers ?? 0, 1, 0, 20, value => void patchSettings({ expectedSpeakers: value })),
                    h('span', { style: { fontSize: 11, color: '#7f8896' } }, t('expectedHint')),
                  ),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
                    h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, t('thresholdLabel')),""")

# ---- capture ----
start = s.index('    /** Stream the microphone into the engine as PCM16 @16 kHz while recording. */')
end = s.index('    /** Invisible keeper: keeps the microphone streaming even when the page is closed. */')
new_capture = '''    /** Stream the microphone into the engine as PCM16 @16 kHz while recording. */
    function useMicrophone(recording) {
      React.useEffect(() => {
        if (!recording) return undefined
        let stream = null
        let audio = null
        let node = null
        let gain = null
        let socket = null
        let disposed = false
        let reconnectTimer = null
        const queue = []
        let queued = 0
        let carry = new Int16Array(0)

        const MAX_QUEUED = 16000 * 20
        const FLUSH_SAMPLES = 640

        const flush = () => {
          if (!socket || socket.readyState !== 1) return
          while (queue.length > 0) {
            const chunk = queue.shift()
            queued -= chunk.length
            try {
              socket.send(chunk.buffer)
            } catch {
              return
            }
          }
        }

        const enqueue = (pcm) => {
          queue.push(pcm)
          queued += pcm.length
          while (queued > MAX_QUEUED && queue.length > 1) {
            queued -= queue.shift().length
          }
          flush()
        }

        const connect = () => {
          if (disposed) return
          const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ingest`)
          socket = ws
          ws.onopen = () => flush()
          ws.onerror = () => { try { ws.close() } catch {} }
          ws.onclose = () => {
            if (socket === ws) socket = null
            if (disposed) return
            reconnectTimer = setTimeout(connect, 1500)
          }
        }

        const start = async () => {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
          })
          if (disposed) return
          audio = new AudioContext({ sampleRate: 16000 })
          connect()
          const source = audio.createMediaStreamSource(stream)
          const ratio = audio.sampleRate / 16000

          const push = float32 => {
            const pcm = new Int16Array(Math.floor(float32.length / ratio))
            for (let i = 0; i < pcm.length; i++) {
              const value = Math.max(-1, Math.min(1, float32[Math.floor(i * ratio)] || 0))
              pcm[i] = value * 32767
            }
            const merged = new Int16Array(carry.length + pcm.length)
            merged.set(carry)
            merged.set(pcm, carry.length)
            let offset = 0
            while (merged.length - offset >= FLUSH_SAMPLES) {
              enqueue(merged.slice(offset, offset + FLUSH_SAMPLES))
              offset += FLUSH_SAMPLES
            }
            carry = merged.slice(offset)
          }

          if (audio.audioWorklet) {
            const code = `
              class CaptureProcessor extends AudioWorkletProcessor {
                process(inputs) {
                  const channel = inputs[0] && inputs[0][0]
                  if (channel && channel.length > 0) this.port.postMessage(channel.slice(0))
                  return true
                }
              }
              registerProcessor('dsh-meeting-capture', CaptureProcessor)
            `
            const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }))
            await audio.audioWorklet.addModule(url)
            URL.revokeObjectURL(url)
            node = new AudioWorkletNode(audio, 'dsh-meeting-capture', {
              numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
            })
            node.port.onmessage = event => push(event.data)
          } else {
            node = audio.createScriptProcessor(4096, 1, 1)
            node.onaudioprocess = event => push(event.inputBuffer.getChannelData(0))
          }

          gain = audio.createGain()
          gain.gain.value = 0
          source.connect(node)
          node.connect(gain)
          gain.connect(audio.destination)
        }

        start().catch(error => console.error('[dsh-meeting] microphone unavailable:', error))
        return () => {
          disposed = true
          if (reconnectTimer) clearTimeout(reconnectTimer)
          try { node && node.disconnect() } catch {}
          try { gain && gain.disconnect() } catch {}
          try { stream && stream.getTracks().forEach(track => track.stop()) } catch {}
          try { socket && socket.close() } catch {}
          try { audio && audio.close() } catch {}
        }
      }, [recording])
    }

'''
s = s[:start] + new_capture + s[end:]
io.open(path, 'w', encoding='utf-8', newline='\n').write(s)
print('patched capture + settings')
