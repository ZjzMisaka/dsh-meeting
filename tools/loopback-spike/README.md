# System-audio loopback spike

A throwaway-quality experiment for the "record the computer's own audio" feature
(remote meetings). It answers two questions before the plugin commits to a native
sidecar:

1. Can WASAPI loopback capture the default output on this machine?
2. How do the loopback clock and the microphone clock drift apart?

This is **not** wired into the plugin. It writes 16 kHz mono WAV files; feed them
to the engine with the existing `tools/send-wav.js` to check transcription.

## Build

```powershell
powershell -ExecutionPolicy Bypass -File tools/loopback-spike/build.ps1
```

Uses the inbox `csc.exe` (.NET Framework 4.8) and C# 5 syntax, matching the
overlay sidecar's build.

## Run

```powershell
# Default render and capture devices and their mix formats.
.\tools\loopback-spike\LoopbackSpike.exe --list

# Capture the default output for 60 s and the default microphone alongside it.
.\tools\loopback-spike\LoopbackSpike.exe --seconds 60 --mic --out out

# Feed the captured system audio to the running engine (starts a meeting).
node tools/send-wav.js out\loopback-16k.wav
```

`--seconds`, `--out`, `--mic` and `--list` are the only options.

Every 5 seconds it prints one line:

```
t=   60.0s  loopback=   60.02s  drift=    18ms  mic=   59.98s  rel=   -40ms
```

- `drift` = captured loopback seconds minus wall seconds. A constant offset is
  startup latency; a growing value is a clock-rate mismatch.
- `rel` = microphone samples minus loopback samples, in ms. It should stay flat.

## Results on the development machine (2026-12-09)

- Default render and default microphone both report `48000 Hz, 2 ch, 32-bit float`.
- **A fully idle output endpoint delivers no loopback packets at all.** With
  nothing playing, `loopback` stayed at 0.00 s. Playing a silent WAV through
  `System.Media.SoundPlayer` (an active render stream) made packets flow again.
  Remote-meeting apps normally hold a render stream open, so this is fine in
  practice, but a production capture must keep a stream alive or pad gaps to the
  wall clock.
- 60 s with a silent render stream: `loopback=60.02s` (drift 18–37 ms, no trend),
  `mic=59.98s`, `rel=-40 ms` flat. Both devices appear to share one hardware
  clock; the offset is startup latency, not drift. Run 30–60 minutes to confirm
  before trusting this.
- A 330 Hz tone played to the default output was captured by loopback with RMS
  1851 and a 330 Hz FFT peak, so the data path carries real audio, not silence.
- Replaying `samples/ja.wav` (7.2 s) through the default output produced a 7.18 s
  loopback WAV, and `engine/test-wav.js` transcribed it normally, so WASAPI
  loopback -> resample -> engine ASR works end to end.

## Refactor seam for `setDisplayMediaRequestHandler`

The feature will consume one source contract, independent of where the audio
comes from:

```js
// start(onPcm16k: (Int16Array) => void): Promise<() => void>
const source = displayMediaSource()                 // preferred, future
const source = sidecarSource('ws://127.0.0.1:41901') // native fallback, now
await source.start(frame => mixer.push(frame))
```

- `displayMediaSource()`: `navigator.mediaDevices.getDisplayMedia({ video: true,
  audio: true })` -> `AudioContext({ sampleRate: 16000 })` -> AudioWorklet ->
  `Int16Array` frames. Video is requested only because Chromium requires it for
  the picker; the video track is stopped immediately.
- `sidecarSource()`: a local WebSocket from a native producer (this spike, once
  it grows a `--serve` mode) emitting the same `Int16Array` frames.
- Everything downstream — microphone capture, mixing, 16 kHz mono PCM16 framing,
  the `/ingest` WebSocket, the engine — stays unchanged.

### What DSH must add for the display-media path

DSH's default session currently installs only microphone permissions and sets no
`setDisplayMediaRequestHandler`, so `getDisplayMedia` cannot produce a stream in
the desktop window. The host change is small:

```js
session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
  desktopCapturer.getSources({ types: ['screen'] }).then(([screen]) => {
    callback({ video: screen, audio: 'loopback' })
  })
})
```

Electron supports `audio: 'loopback'` on Windows. This is a DSH-level change,
not something the plugin can ship; until then the native sidecar is the only
self-contained route for the desktop app.

## Next steps

1. Long run (30–60 min) of `--seconds 1800 --mic` to confirm flat `rel`.
2. Hot device switch (change the default output during the run) and
   `IMMNotificationClient` handling.
3. `--serve`: stream 16 kHz PCM16 over a local WebSocket so the client can consume
   it through `sidecarSource` and mix it with the microphone.
4. Mixing policy: headphones recommended; the mic path keeps browser AEC, the
   loopback path does not.
