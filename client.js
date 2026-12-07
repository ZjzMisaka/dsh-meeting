window.__ModuleLoader__.load({
  id: 'dsh-meeting',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PORT = 41871
    const NS = 'meeting'

    /** UI copy; the active DSH locale selects the dictionary at render time. */
    const DICT = {
      zh: {
        title: '会议',
        meetingTitle: '会议记录',
        recording: '会议录音中',
        start: '开始新会议',
        stop: '停止',
        copy: '复制转写',
        refineNow: '精修本次',
        transcript: '转写',
        minutes: '纪要',
        refresh: '刷新纪要',
        loading: '读取中…',
        emptyTranscript: '还没有字幕。点「开始新会议」，然后说话。',
        engineDown: '会议引擎未启动。刷新页面或检查插件日志。',
        minutesEmpty: '纪要生成中，或尚未生成。也可在对话里让 DSH 写。',
        minutesHint: '用 meeting_transcript 读一下刚才的会议，写一份 minutes.md 到会议目录，每条结论带 [00:12:34](#s0012) 锚点。',
        autoMinutes: '自动纪要',
        translateModel: '翻译模型',
        minutesLanguage: '纪要语言',
        minutesPromptLabel: '纪要附加提示',
        minutesPromptHint: '会原样附加到生成纪要的提示词；可写别名、术语与纠偏要求。',
        minutesPromptPlaceholder: '本次为研发/自动化方向的日报会。\n下文出现的与会人员与术语模糊音请尽可能纠偏，同人/同义请归一。\n与会人员：\n1. “张工”=“張さん”；\n2. “贺工”。\n术语：“车铣复合”、“外圆磨”。\n列表之外的名称、术语与同义关系不要擅自改动。',
        generateMinutes: '生成纪要',
        minutesGenerating: '生成中…',
        renameSpeaker: '修改姓名',
        nameBook: '名字簿',
        nameBookEmpty: '还没有保存的名字',
        removeName: '移除',
        speakerPlaceholder: '输入姓名',
        expectedSpeakers: '预计人数',
        expectedHint: '0 为自动识别',
        thresholdLabel: '说话人阈值',
        thresholdHint: '越小越容易分出更多发言人',
        autoLanguage: '自动（会议主导语言）',
        minutesModel: '纪要模型',
        autoModel: '自动',
        showRefined: '显示精修',
        refinedShort: '精',
        history: '历史',
        historyEmpty: '还没有保存的会议。',
        selectAll: '全选',
        selectNone: '取消全选',
        deleteSelected: '删除选中',
        deleteConfirm: '确认删除 {n} 场会议？会议目录会被永久删除。',
        confirm: '删除',
        cancel: '取消',
        viewingHistory: '正在查看历史会议',
        backToCurrent: '返回当前',
        badgeMinutes: '纪要',
        badgeRefined: '精修',
        badgeSpeaker: '分离',
        settings: '设置',
        tabModels: '模型',
        tabMinutes: '纪要',
        tabTranslate: '翻译',
        tabSpeakers: '说话人',
        tabOverlay: '浮窗',
        meetingLanguage: '会议语言',
        meetingLanguageAuto: '自动（多语会议）',
        overlayScaleLabel: '浮窗大小',
        overlayDragLabel: '可拖动（关闭点击穿透）',
        overlayHint: '修改后浮窗会重启；拖动时抓住顶部的小横条。',
        close: '关闭',
        modelsTitle: '本地模型',
        modelCore: '语音识别（必需）',
        modelDiarization: '说话人分离',
        modelWhisper: 'Whisper 精修',
        installed: '已安装',
        missing: '未安装',
        download: '下载',
        downloading: '下载中',
        translateTargets: '翻译目标',
        behavior: '行为',
        diarizeLabel: '会后区分说话人',
        refineMax: '精修上限（分钟）',
        threadsLabel: 'Whisper 线程',
        missingCore: '尚未安装语音识别模型',
        missingCoreHint: '请在设置页面下载（约 232 MB）。',
        diarizing: '分离说话人中…',
        refining: 'Whisper 精修中…',
        skipped: '未精修：{reason}',
        speaker: '发言人 {n}',
        segments: '{n} 段',
        idle: '会议未开始',
        engineDownPill: '会议引擎未启动',
        translatingPending: '翻译补全中 · 还剩 {n} 条',
        engineOfflineHint: '引擎未启动，暂时无法下载模型。请查看插件目录下的 engine.log；若宿主版本较旧、插件目录也没有依赖，可在该目录执行 pnpm install --prod。',
        translate: '译',
        overlayOn: '浮窗字幕已开启',
        engineLabel: '引擎 127.0.0.1:{port}',
        reasonOff: '精修已关闭',
        reasonNoModel: '未安装 Whisper 模型',
        reasonTooLong: '会议 {minutes} 分钟，超过 {max} 分钟上限',
        reasonFailed: 'Whisper 运行失败',
      },
      en: {
        title: 'Meeting',
        meetingTitle: 'Meeting notes',
        recording: 'Recording',
        start: 'New meeting',
        stop: 'Stop',
        copy: 'Copy transcript',
        refineNow: 'Refine now',
        transcript: 'Transcript',
        minutes: 'Minutes',
        refresh: 'Refresh',
        loading: 'Loading…',
        emptyTranscript: 'No captions yet. Press “New meeting” and start talking.',
        engineDown: 'Engine is not running. Reload the page or check the plugin log.',
        minutesEmpty: 'Minutes are being generated, or not generated yet. You can also ask DSH in the chat.',
        minutesHint: 'Use meeting_transcript to read the meeting, then write minutes.md next to it, linking every bullet like [00:12:34](#s0012).',
        autoMinutes: 'Auto minutes',
        translateModel: 'Translate model',
        minutesLanguage: 'Minutes language',
        minutesPromptLabel: 'Extra minutes instructions',
        minutesPromptHint: 'Appended to the minutes prompt; use it for aliases, terms and corrections.',
        minutesPromptPlaceholder: 'This is a daily stand-up in software/automation.\nFix homophones for the people and terms below wherever possible, and normalise aliases to one form.\nPeople:\n1. "Zhang" = "張さん";\n2. "He".\nTerms: "turn-mill", "cylindrical grinding".\nDo not change names, terms or synonym pairs outside this list.',
        generateMinutes: 'Generate minutes',
        minutesGenerating: 'Generating…',
        renameSpeaker: 'Rename',
        nameBook: 'Name book',
        nameBookEmpty: 'No saved names yet',
        removeName: 'Remove',
        speakerPlaceholder: 'Name',
        expectedSpeakers: 'Expected speakers',
        expectedHint: '0 = automatic',
        thresholdLabel: 'Speaker threshold',
        thresholdHint: 'Lower splits more speakers',
        autoLanguage: 'Auto (meeting language)',
        minutesModel: 'Minutes model',
        autoModel: 'Auto',
        showRefined: 'Show refined',
        refinedShort: 'R',
        history: 'History',
        historyEmpty: 'No saved meetings yet.',
        selectAll: 'Select all',
        selectNone: 'Clear selection',
        deleteSelected: 'Delete selected',
        deleteConfirm: 'Delete {n} meetings? Their folders are removed permanently.',
        confirm: 'Delete',
        cancel: 'Cancel',
        viewingHistory: 'Viewing a saved meeting',
        backToCurrent: 'Back to current',
        badgeMinutes: 'minutes',
        badgeRefined: 'refined',
        badgeSpeaker: 'speakers',
        settings: 'Settings',
        tabModels: 'Models',
        tabMinutes: 'Minutes',
        tabTranslate: 'Translation',
        tabSpeakers: 'Speakers',
        tabOverlay: 'Overlay',
        meetingLanguage: 'Meeting language',
        meetingLanguageAuto: 'Auto (multilingual meeting)',
        overlayScaleLabel: 'Overlay size',
        overlayDragLabel: 'Draggable (turns off click-through)',
        overlayHint: 'The overlay restarts after a change; drag it by the small bar at the top.',
        close: 'Close',
        modelsTitle: 'Local models',
        modelCore: 'Speech recognition (required)',
        modelDiarization: 'Speaker separation',
        modelWhisper: 'Whisper refinement',
        installed: 'installed',
        missing: 'missing',
        download: 'Download',
        downloading: 'Downloading',
        translateTargets: 'Translation targets',
        behavior: 'Behavior',
        diarizeLabel: 'Separate speakers after the meeting',
        refineMax: 'Refine limit (minutes)',
        threadsLabel: 'Whisper threads',
        missingCore: 'Speech recognition model is missing',
        missingCoreHint: 'Download it from Settings (about 232 MB).',
        diarizing: 'Separating speakers…',
        refining: 'Refining with Whisper…',
        skipped: 'Not refined: {reason}',
        speaker: 'Speaker {n}',
        segments: '{n} captions',
        idle: 'No meeting yet',
        engineDownPill: 'Engine is not running',
        translatingPending: 'Translating · {n} left',
        engineOfflineHint: 'The engine is not running, so models cannot be downloaded. Check engine.log in the plugin folder; for a source-directory install, run pnpm install --prod there first.',
        translate: 'To',
        overlayOn: 'Floating captions on',
        engineLabel: 'Engine 127.0.0.1:{port}',
        reasonOff: 'refinement is off',
        reasonNoModel: 'Whisper model not installed',
        reasonTooLong: 'meeting is {minutes} min, over the {max} min limit',
        reasonFailed: 'Whisper failed',
      },
      ja: {
        title: '会議',
        meetingTitle: '会議ノート',
        recording: '録音中',
        start: '新しい会議',
        stop: '停止',
        copy: '文字起こしをコピー',
        refineNow: '今回を精修',
        transcript: '文字起こし',
        minutes: '議事録',
        refresh: '更新',
        loading: '読み込み中…',
        emptyTranscript: '字幕はまだありません。「新しい会議」を押して話してください。',
        engineDown: 'エンジンが起動していません。ページを再読み込みするか、プラグインのログを確認してください。',
        minutesEmpty: '議事録は生成中か、まだありません。チャットで DSH に依頼することもできます。',
        minutesHint: 'meeting_transcript で会議を読み、minutes.md を会議ディレクトリに書き、各項目を [00:12:34](#s0012) でリンクしてください。',
        autoMinutes: '自動議事録',
        translateModel: '翻訳モデル',
        minutesLanguage: '議事録の言語',
        minutesPromptLabel: '議事録の追加指示',
        minutesPromptHint: '議事録生成のプロンプトにそのまま追加されます。別名や用語の修正に使えます。',
        minutesPromptPlaceholder: '本回はソフトウェア開発/自動化の日報会です。\n以下の参加者と用語の同音誤りはできるだけ補正し、同一人物/同義は一つに統一してください。\n参加者：\n1. 「張工」＝「張さん」；\n2. 「贺工」。\n用語：「車銑複合」、「外円研削」。\nリスト外の名前・用語・同義関係は変更しないでください。',
        generateMinutes: '議事録を生成',
        minutesGenerating: '生成中…',
        renameSpeaker: '名前を変更',
        nameBook: '名前帳',
        nameBookEmpty: '保存された名前はまだありません',
        removeName: '削除',
        speakerPlaceholder: '名前',
        expectedSpeakers: '想定人数',
        expectedHint: '0 は自動',
        thresholdLabel: '話者の閾値',
        thresholdHint: '小さいほど話者が増えます',
        autoLanguage: '自動（会議の言語）',
        minutesModel: '議事録モデル',
        autoModel: '自動',
        showRefined: '精修を表示',
        refinedShort: '精',
        history: '履歴',
        historyEmpty: '保存された会議はまだありません。',
        selectAll: 'すべて選択',
        selectNone: '選択を解除',
        deleteSelected: '選択を削除',
        deleteConfirm: '{n} 件の会議を削除しますか？フォルダは完全に削除されます。',
        confirm: '削除',
        cancel: 'キャンセル',
        viewingHistory: '保存済みの会議を表示中',
        backToCurrent: '現在に戻る',
        badgeMinutes: '議事録',
        badgeRefined: '精修',
        badgeSpeaker: '話者',
        settings: '設定',
        tabModels: 'モデル',
        tabMinutes: '議事録',
        tabTranslate: '翻訳',
        tabSpeakers: '話者',
        tabOverlay: 'オーバーレイ',
        meetingLanguage: '会議の言語',
        meetingLanguageAuto: '自動（多言語会議）',
        overlayScaleLabel: 'オーバーレイの大きさ',
        overlayDragLabel: 'ドラッグ可（クリックスルー解除）',
        overlayHint: '変更するとオーバーレイが再起動します。上部の細いバーをつかんで移動します。',
        close: '閉じる',
        modelsTitle: 'ローカルモデル',
        modelCore: '音声認識（必須）',
        modelDiarization: '話者分離',
        modelWhisper: 'Whisper 精修',
        installed: '導入済み',
        missing: '未導入',
        download: 'ダウンロード',
        downloading: 'ダウンロード中',
        translateTargets: '翻訳先',
        behavior: '動作',
        diarizeLabel: '会議後に話者を分ける',
        refineMax: '精修の上限（分）',
        threadsLabel: 'Whisper スレッド',
        missingCore: '音声認識モデルがありません',
        missingCoreHint: '設定ページからダウンロードしてください（約 232 MB）。',
        diarizing: '話者を分離中…',
        refining: 'Whisper で精修中…',
        skipped: '精修なし：{reason}',
        speaker: '話者 {n}',
        segments: '{n} 件',
        idle: '会議は未開始',
        engineDownPill: 'エンジンが起動していません',
        translatingPending: '翻訳を補完中 · 残り {n} 件',
        engineOfflineHint: 'エンジンが起動していないためダウンロードできません。プラグインの engine.log を確認してください。ソースディレクトリから入れた場合は、そこで pnpm install --prod を実行してください。',
        translate: '訳',
        overlayOn: 'フローティング字幕オン',
        engineLabel: 'エンジン 127.0.0.1:{port}',
        reasonOff: '精修がオフです',
        reasonNoModel: 'Whisper モデルが未導入です',
        reasonTooLong: '会議が {minutes} 分で上限 {max} 分を超えています',
        reasonFailed: 'Whisper の実行に失敗しました',
      },
    }

    const buttonStyle = {
      height: 28, padding: '0 12px', borderRadius: 8, cursor: 'pointer', fontSize: 12.5,
      border: '1px solid rgba(127,127,127,.3)', background: 'transparent', color: 'inherit',
    }
    const dotStyle = { width: 8, height: 8, borderRadius: 4, flex: '0 0 auto' }

    const fallback = key => key
    const tr = props => (props && typeof props.t === 'function' ? props.t : fallback)

    function fmtTime(seconds) {
      const m = Math.floor((seconds || 0) / 60)
      const s = Math.floor((seconds || 0) % 60)
      return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    }

    function useEngine() {
      const [state, setState] = React.useState({ status: 'offline', captions: [], count: 0 })
      React.useEffect(() => {
        let alive = true
        const tick = async () => {
          try {
            const response = await fetch(`http://127.0.0.1:${PORT}/state`, { cache: 'no-store' })
            const value = await response.json()
            if (alive) setState(value)
          } catch {
            if (alive) setState(previous => previous.status === 'offline' ? previous : { status: 'offline', captions: [], count: 0 })
          }
        }
        tick()
        const id = setInterval(tick, 1000)
        return () => { alive = false; clearInterval(id) }
      }, [])
      return state
    }

    function control(action) {
      return fetch(`http://127.0.0.1:${PORT}/${action}`, { method: 'POST' }).catch(() => {})
    }

    /**
     * Browser identity for the capture path, reported once per recording so that a
     * single engine log explains why the worker path was or was not taken.
     */
    const captureEnv = () => {
      try {
        const ua = String(navigator.userAgent || '').slice(0, 200)
        const brands = (navigator.userAgentData && navigator.userAgentData.brands) || []
        const named = brands.map(brand => `${brand.brand}/${brand.version}`).join(', ')
        return named ? `${ua} [${named}]` : ua
      } catch {
        return 'unknown'
      }
    }

    // Captured in a worker: AudioWorklet callbacks are throttled when the DSH window is
    // hidden, which used to drop a third of the audio. MediaStreamTrackProcessor is
    // driven by the media pipeline, and the worker owns the WebSocket too.
    const CAPTURE_WORKER = [
      'let socket = null',
      'let stopped = false',
      'let track = null',
      'let sent = 0',
      'let dropped = 0',
      'let reconnects = 0',
      'let queued = 0',
      'let carry = new Int16Array(0)',
      'let env = ""',
      'let envSent = false',
      'const queue = []',
      'const MAX_QUEUED = 16000 * 20',
      'const FLUSH = 640',
      'function flush() {',
      '  if (!socket || socket.readyState !== 1) return',
      '  while (queue.length > 0) {',
      '    const chunk = queue.shift()',
      '    queued -= chunk.length',
      '    try { socket.send(chunk.buffer); sent += chunk.length } catch { return }',
      '  }',
      '}',
      'function enqueue(pcm) {',
      '  queue.push(pcm)',
      '  queued += pcm.length',
      '  while (queued > MAX_QUEUED && queue.length > 1) {',
      '    const gone = queue.shift()',
      '    queued -= gone.length',
      '    dropped += gone.length',
      '  }',
      '  flush()',
      '}',
      'function connect(url) {',
      '  if (stopped) return',
      '  const ws = new WebSocket(url)',
      '  socket = ws',
      '  ws.onopen = () => flush()',
      '  ws.onerror = () => { try { ws.close() } catch {} }',
      '  ws.onclose = () => {',
      '    if (socket === ws) socket = null',
      '    if (stopped) return',
      '    reconnects += 1',
      '    setTimeout(() => connect(url), 1500)',
      '  }',
      '}',
      'self.onmessage = async event => {',
      '  const message = event.data',
      '  if (message.type === "probe") {',
      '    postMessage({ type: "probe", supported: typeof MediaStreamTrackProcessor !== "undefined" })',
      '    return',
      '  }',
      '  if (message.type === "stop") {',
      '    stopped = true',
      '    try { track && track.stop() } catch {}',
      '    try { socket && socket.close() } catch {}',
      '    return',
      '  }',
      '  if (message.type !== "start") return',
      '  track = message.track',
      '  env = message.env || ""',
      '  connect(message.url)',
      '  setInterval(() => {',
      '    if (!socket || socket.readyState !== 1) return',
      '    const payload = { type: "stats", sent: sent / 16000, dropped: dropped / 16000, reconnects, queued: queued / 16000, state: "worker" }',
      '    if (!envSent) { envSent = true; if (env) payload.env = env }',
      '    try { socket.send(JSON.stringify(payload)) } catch {}',
      '  }, 5000)',
      '  try {',
      '    const processor = new MediaStreamTrackProcessor({ track })',
      '    const reader = processor.readable.getReader()',
      '    postMessage({ type: "started" })',
      '    while (!stopped) {',
      '      const result = await reader.read()',
      '      if (result.done) break',
      '      const audio = result.value',
      '      const frames = audio.numberOfFrames',
      '      const rate = audio.sampleRate',
      '      const data = new Float32Array(frames)',
      '      audio.copyTo(data, { planeIndex: 0, format: "f32-planar" })',
      '      audio.close()',
      '      const ratio = rate / 16000',
      '      const pcm = new Int16Array(Math.floor(frames / ratio))',
      '      for (let i = 0; i < pcm.length; i += 1) {',
      '        const value = Math.max(-1, Math.min(1, data[Math.floor(i * ratio)] || 0))',
      '        pcm[i] = value * 32767',
      '      }',
      '      const merged = new Int16Array(carry.length + pcm.length)',
      '      merged.set(carry)',
      '      merged.set(pcm, carry.length)',
      '      let offset = 0',
      '      while (merged.length - offset >= FLUSH) { enqueue(merged.slice(offset, offset + FLUSH)); offset += FLUSH }',
      '      carry = merged.slice(offset)',
      '    }',
      '  } catch (error) {',
      '    postMessage({ type: "error", message: String(error) })',
      '  }',
      '}',
    ].join('\n')

    /** Stream the microphone into the engine as PCM16 @16 kHz while recording. */
    function useMicrophone(recording) {
      React.useEffect(() => {
        if (!recording) return undefined
        let stream = null
        let audio = null
        let node = null
        let gain = null
        let socket = null
        let worker = null
        let disposed = false
        let reconnectTimer = null
        let statsTimer = null
        const queue = []
        let queued = 0
        let carry = new Int16Array(0)
        let sentSamples = 0
        let droppedSamples = 0
        let reconnects = 0
        let fallbackNote = 'worker-not-tried'
        let keepAlive = null
        let keepAliveGain = null
        let reportedPath = false

        const MAX_QUEUED = 16000 * 20
        const FLUSH_SAMPLES = 640
        const MIC = { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }

        const flush = () => {
          if (!socket || socket.readyState !== 1) return
          while (queue.length > 0) {
            const chunk = queue.shift()
            queued -= chunk.length
            try {
              socket.send(chunk.buffer)
              sentSamples += chunk.length
            } catch {
              return
            }
          }
        }

        const enqueue = (pcm) => {
          queue.push(pcm)
          queued += pcm.length
          while (queued > MAX_QUEUED && queue.length > 1) {
            const dropped = queue.shift()
            queued -= dropped.length
            droppedSamples += dropped.length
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
            reconnects += 1
            reconnectTimer = setTimeout(connect, 1500)
          }
        }

        const startWorker = async track => {
          const url = URL.createObjectURL(new Blob([CAPTURE_WORKER], { type: 'application/javascript' }))
          worker = new Worker(url)
          const supported = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('worker probe timeout')), 1500)
            worker.onmessage = event => {
              if (event.data && event.data.type === 'probe') {
                clearTimeout(timer)
                resolve(event.data.supported === true)
              }
            }
            worker.onerror = () => { clearTimeout(timer); reject(new Error('worker failed')) }
            worker.postMessage({ type: 'probe' })
          })
          if (!supported) throw new Error('MediaStreamTrackProcessor unavailable')
          const started = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('worker start timeout')), 2500)
            worker.onmessage = event => {
              if (event.data && event.data.type === 'started') { clearTimeout(timer); resolve() }
              if (event.data && event.data.type === 'error') { clearTimeout(timer); reject(new Error(event.data.message)) }
            }
            worker.onerror = () => { clearTimeout(timer); reject(new Error('worker failed')) }
          })
          worker.postMessage({ type: 'start', track, url: `ws://127.0.0.1:${PORT}/ingest`, env: captureEnv() }, [track])
          await started
        }

        const startFallback = async reacquire => {
          if (reacquire || !stream || stream.getAudioTracks().length === 0) {
            try { stream && stream.getTracks().forEach(track => track.stop()) } catch {}
            stream = await navigator.mediaDevices.getUserMedia(MIC)
          }
          audio = new AudioContext({ sampleRate: 16000 })
          const resumeAudio = () => {
            if (audio && audio.state === 'suspended') void audio.resume()
          }
          document.addEventListener('visibilitychange', resumeAudio)
          audio.addEventListener('statechange', resumeAudio)
          resumeAudio()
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

          statsTimer = setInterval(() => {
            if (!socket || socket.readyState !== 1) return
            const payload = {
              type: 'stats',
              sent: sentSamples / 16000,
              dropped: droppedSamples / 16000,
              reconnects,
              queued: queued / 16000,
              state: audio.state,
              hidden: document.hidden,
              focused: document.hasFocus(),
            }
            // The capture path is fixed for a recording: report it once, not every 5 s.
            if (!reportedPath) {
              reportedPath = true
              payload.note = fallbackNote
              payload.env = captureEnv()
            }
            try { socket.send(JSON.stringify(payload)) } catch {}
          }, 5000)

          gain = audio.createGain()
          gain.gain.value = 0
          source.connect(node)
          node.connect(gain)
          gain.connect(audio.destination)

          // A hidden renderer throttles audio work; a quietly playing graph keeps it
          // at full rate without anything audible (20 Hz at about -80 dB).
          keepAlive = audio.createOscillator()
          keepAlive.frequency.value = 20
          keepAliveGain = audio.createGain()
          keepAliveGain.gain.value = 0.0001
          keepAlive.connect(keepAliveGain)
          keepAliveGain.connect(audio.destination)
          keepAlive.start()
        }

        const start = async () => {
          stream = await navigator.mediaDevices.getUserMedia(MIC)
          if (disposed) return
          const track = stream.getAudioTracks()[0]
          const canUseWorker = track
            && typeof MediaStreamTrackProcessor !== 'undefined'
            && typeof Worker !== 'undefined'
          if (canUseWorker) {
            try {
              await startWorker(track)
              return
            } catch (error) {
              fallbackNote = String((error && error.message) || error)
              console.warn('[dsh-meeting] worker capture unavailable, using AudioWorklet:', fallbackNote)
              try { worker && worker.terminate() } catch {}
              worker = null
            }
          }
          await startFallback(true)
        }

        start().catch(error => console.error('[dsh-meeting] microphone unavailable:', error))
        return () => {
          disposed = true
          if (reconnectTimer) clearTimeout(reconnectTimer)
          if (statsTimer) clearInterval(statsTimer)
          try { worker && worker.postMessage({ type: 'stop' }) } catch {}
          try { worker && worker.terminate() } catch {}
          try { keepAlive && keepAlive.stop() } catch {}
          try { keepAlive && keepAlive.disconnect() } catch {}
          try { keepAliveGain && keepAliveGain.disconnect() } catch {}
          try { node && node.disconnect() } catch {}
          try { gain && gain.disconnect() } catch {}
          try { stream && stream.getTracks().forEach(track => track.stop()) } catch {}
          try { socket && socket.close() } catch {}
          try { audio && audio.close() } catch {}
        }
      }, [recording])
    }

    /** Invisible keeper: keeps the microphone streaming even when the page is closed. */
    function MicrophoneKeeper() {
      const state = useEngine()
      useMicrophone(state.status === 'recording')
      return null
    }

    function MeetingIcon() {
      return h('svg', {
        viewBox: '0 0 24 24', width: 18, height: 18, 'aria-hidden': true, focusable: 'false',
        style: { display: 'block', pointerEvents: 'none' },
      },
        h('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3, fill: 'currentColor' }),
        h('path', { d: 'M5.5 11.5a6.5 6.5 0 0 0 13 0', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
        h('path', { d: 'M12 18v3', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
        h('rect', { x: 6, y: 21, width: 12, height: 1.6, rx: 0.8, fill: 'currentColor' }),
      )
    }

    function MeetingPage(props) {
      const t = tr(props)
      const state = useEngine()
      const [tab, setTab] = React.useState('transcript')
      const [minutes, setMinutes] = React.useState(null)
      const [settings, setSettings] = React.useState({ refine: true, diarize: true, autoMinutes: true, refineMaxMinutes: 30, translateTo: ['zh', 'ja'] })
      const [highlight, setHighlight] = React.useState(null)
      const [showRefined, setShowRefined] = React.useState(false)
      const [showSettings, setShowSettings] = React.useState(false)
      const [settingsTab, setSettingsTab] = React.useState('models')
      const [downloadNote, setDownloadNote] = React.useState(null)
      const [history, setHistory] = React.useState(null)
      const [selected, setSelected] = React.useState({})
      const [viewing, setViewing] = React.useState(null)
      const [confirming, setConfirming] = React.useState(false)
      const [renaming, setRenaming] = React.useState(null)
      const [nameBook, setNameBook] = React.useState([])
      const [openRefined, setOpenRefined] = React.useState({})
      const listRef = React.useRef(null)
      const recording = state.status === 'recording'
      const captions = viewing ? viewing.captions : (state.captions || [])
      const targets = Array.isArray(settings.translateTo)
        ? settings.translateTo
        : (settings.translateTo && settings.translateTo !== 'off' ? [settings.translateTo] : [])

      const pendingTranslations = !recording && targets.length > 0
        ? (state.captions || []).reduce((count, caption) => {
          const map = caption.translations || {}
          const missing = targets.some(lang => lang !== caption.lang && !map[lang])
          return count + (missing ? 1 : 0)
        }, 0)
        : 0

      const reasonText = skipped => {
        if (!skipped) return ''
        if (skipped.code === 'off') return t('reasonOff')
        if (skipped.code === 'no-model') return t('reasonNoModel')
        if (skipped.code === 'too-long') return t('reasonTooLong', { minutes: skipped.minutes, max: skipped.max })
        return t('reasonFailed')
      }

      const loadMinutes = React.useCallback(async () => {
        try {
          const response = await fetch(`http://127.0.0.1:${PORT}/minutes`, { cache: 'no-store' })
          const value = await response.json()
          setMinutes(value.minutes || '')
        } catch {
          setMinutes('')
        }
      }, [])

      React.useEffect(() => {
        fetch(`http://127.0.0.1:${PORT}/settings`, { cache: 'no-store' })
          .then(response => response.json())
          .then(value => setSettings(value))
          .catch(() => {})
      }, [])

      // Keep the minutes tab live while auto-generation runs.
      React.useEffect(() => {
        void loadRegistry()
      }, [])

      React.useEffect(() => {
        if (tab === 'history') void loadHistory()
      }, [tab])

      React.useEffect(() => {
        if (tab !== 'minutes' || viewing) return undefined
        void loadMinutes()
        const id = setInterval(() => { void loadMinutes() }, 3000)
        return () => clearInterval(id)
      }, [tab, loadMinutes])

      React.useEffect(() => {
        const node = listRef.current
        if (node && tab === 'transcript') node.scrollTop = node.scrollHeight
      }, [captions.length, tab])

      const patchSettings = async patch => {
        setSettings(previous => ({ ...previous, ...patch }))
        try {
          const response = await fetch(`http://127.0.0.1:${PORT}/settings`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          })
          setSettings(await response.json())
        } catch {}
      }

      const toggleTarget = lang => {
        const next = targets.includes(lang) ? targets.filter(item => item !== lang) : [...targets, lang]
        void patchSettings({ translateTo: next })
      }

      const refineNow = () => fetch(`http://127.0.0.1:${PORT}/refine`, { method: 'POST' }).catch(() => {})

      const jump = segmentId => {
        setTab('transcript')
        setHighlight(segmentId)
        setTimeout(() => {
          const node = document.getElementById('mtg-' + segmentId)
          if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }, 60)
        setTimeout(() => setHighlight(null), 2200)
      }

      const copy = () => {
        const text = captions.map(c => `[${fmtTime(c.t0)}] ${c.text}`).join('\n')
        if (navigator.clipboard) navigator.clipboard.writeText(text)
      }

      const loadRegistry = async () => {
        try {
          const response = await fetch(`http://127.0.0.1:${PORT}/speakers/registry`, { cache: 'no-store' })
          const value = await response.json()
          setNameBook(value.names ?? [])
        } catch {}
      }

      const removeName = async name => {
        try {
          const response = await fetch(`http://127.0.0.1:${PORT}/speakers/registry/remove`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name }),
          })
          const value = await response.json()
          setNameBook(value.names ?? [])
        } catch {}
      }

      const requestMinutes = async () => {
        try {
          await fetch(`http://127.0.0.1:${PORT}/minutes/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(viewing ? { id: viewing.id } : {}),
          })
        } catch {}
        setTimeout(() => { if (viewing) void openMeeting(viewing.id); else void loadMinutes() }, 4000)
      }

      const commitRename = async () => {
        if (!renaming) return
        try {
          await fetch(`http://127.0.0.1:${PORT}/speakers/rename`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              id: viewing ? viewing.id : undefined,
              speaker: renaming.speaker,
              name: renaming.value,
            }),
          })
        } catch {}
        setRenaming(null)
        void loadRegistry()
        if (viewing) void openMeeting(viewing.id)
      }

      const loadHistory = async () => {
        try {
          const response = await fetch(`http://127.0.0.1:${PORT}/meetings`, { cache: 'no-store' })
          const value = await response.json()
          setHistory(value.meetings ?? [])
        } catch {
          setHistory([])
        }
      }

      const openMeeting = async id => {
        try {
          const response = await fetch(`http://127.0.0.1:${PORT}/meetings/${encodeURIComponent(id)}`, { cache: 'no-store' })
          if (!response.ok) return
          const value = await response.json()
          setViewing({ id, captions: value.captions ?? [], minutes: value.minutes ?? '' })
          setTab('transcript')
        } catch {}
      }

      const deleteSelected = async () => {
        const ids = Object.keys(selected).filter(id => selected[id])
        if (ids.length === 0) return
        try {
          await fetch(`http://127.0.0.1:${PORT}/meetings/delete`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ids }),
          })
        } catch {}
        setSelected({})
        setConfirming(false)
        if (viewing && ids.includes(viewing.id)) setViewing(null)
        void loadHistory()
      }

      const downloadPart = async part => {
        if (state.status === 'offline') {
          setDownloadNote(t('engineOfflineHint'))
          return
        }
        try {
          const response = await fetch(`http://127.0.0.1:${PORT}/models/download`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ [part]: true }),
          })
          if (!response.ok) setDownloadNote(`HTTP ${response.status}`)
        } catch (error) {
          setDownloadNote(String(error))
        }
      }

      const renderSettings = () => {
        const models = state.models || { core: false, diarization: false, whisper: false }
        const progress = state.download && state.download.active
          ? (state.download.total > 0
            ? Math.round(state.download.received / state.download.total * 100) + '%'
            : Math.max(0, Math.round(state.download.received / 1024 / 1024)) + ' MB')
          : null
        const row = (key, label, size) => h('div', {
          style: { display: 'flex', alignItems: 'center', gap: 10, padding: '7px 0', borderBottom: '1px solid rgba(255,255,255,.08)' },
        },
          h('span', { style: { flex: 1 } }, label),
          h('span', { style: { fontSize: 12, color: models[key] ? '#86efac' : '#fbbf24' } }, models[key] ? t('installed') : t('missing')),
          models[key]
            ? null
            : h('button', {
              type: 'button',
              style: { ...buttonStyle, opacity: state.status === 'offline' ? 0.5 : 1 },
              disabled: state.status === 'offline',
              title: state.status === 'offline' ? t('engineOfflineHint') : undefined,
              onClick: () => downloadPart(key),
            }, `${t('download')} ${size}`),
        )
        const section = label => h('div', { style: { fontSize: 12, color: '#9aa4b2', margin: '14px 0 6px' } }, label)
        const field = (label, control) => h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
          h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, label),
          control,
        )
        const numberInput = (value, step, min, max, onchange) => h('input', {
          type: 'number', step, min, max, value,
          onChange: event => onchange(Number(event.target.value)),
          style: { width: 78, height: 26, borderRadius: 7, fontSize: 12, background: 'rgba(255,255,255,.06)', color: '#f2f3f5', border: '1px solid rgba(255,255,255,.22)' },
        })
        const tabButton = (id, label) => h('button', {
          key: id, type: 'button', onClick: () => setSettingsTab(id),
          style: {
            ...buttonStyle, border: 'none', borderRadius: 0, padding: '5px 10px',
            borderBottom: '2px solid ' + (settingsTab === id ? '#4c6fff' : 'transparent'),
            fontWeight: settingsTab === id ? 600 : 400, opacity: settingsTab === id ? 1 : 0.7,
          },
        }, label)
        return h('div', {
          style: {
            position: 'absolute', inset: 0, zIndex: 20, background: 'rgba(8,10,16,.45)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          },
          onMouseDown: event => { if (event.target === event.currentTarget) setShowSettings(false) },
          role: 'presentation',
        },
          h('div', {
            style: {
              width: 'min(600px, 92%)', maxHeight: '84%', display: 'flex', flexDirection: 'column',
              background: '#1e222c', color: '#f2f3f5',
              border: '1px solid rgba(255,255,255,.16)',
              borderRadius: 14, boxShadow: '0 24px 70px rgba(0,0,0,.55)',
            },
            role: 'dialog', 'aria-modal': 'true', 'aria-label': t('settings'),
          },
            h('div', { style: { display: 'flex', alignItems: 'center', padding: '14px 20px 6px' } },
              h('span', { style: { fontWeight: 600, fontSize: 15 } }, t('settings')),
              h('span', { style: { flex: 1 } }),
              h('button', { type: 'button', style: buttonStyle, onClick: () => setShowSettings(false) }, t('close')),
            ),
            h('div', { style: { display: 'flex', gap: 2, padding: '0 16px', borderBottom: '1px solid rgba(255,255,255,.1)' } },
              tabButton('models', t('tabModels')),
              tabButton('minutes', t('tabMinutes')),
              tabButton('translate', t('tabTranslate')),
              tabButton('speakers', t('tabSpeakers')),
              tabButton('overlay', t('tabOverlay')),
            ),
            h('div', { style: { padding: '4px 20px 20px', overflowY: 'auto', minHeight: 280 } },

              settingsTab === 'models'
                ? h(React.Fragment, null,
                  section(t('modelsTitle')),
                  row('core', t('modelCore'), '232 MB'),
                  row('diarization', t('modelDiarization'), '34 MB'),
                  row('whisper', t('modelWhisper'), '570 MB'),
                  progress !== null
                    ? h('div', { style: { fontSize: 12, marginTop: 8 } },
                      t('downloading') + ' ' + (state.download.label || '') + ' ' + progress)
                    : null,
                  downloadNote ? h('div', { style: { fontSize: 12, color: '#f87171', marginTop: 6 } }, downloadNote) : null,
                  section(t('meetingLanguage')),
                  field(t('meetingLanguage'), h('select', {
                    value: settings.meetingLanguage || 'auto',
                    onChange: event => void patchSettings({ meetingLanguage: event.target.value }),
                    style: { height: 26, borderRadius: 7, fontSize: 12, colorScheme: 'dark', background: 'rgba(255,255,255,.06)', color: '#f2f3f5', border: '1px solid rgba(255,255,255,.22)' },
                  },
                    h('option', { value: 'auto', style: { background: '#1e222c', color: '#f2f3f5' } }, t('meetingLanguageAuto')),
                    h('option', { value: 'zh', style: { background: '#1e222c', color: '#f2f3f5' } }, '中文'),
                    h('option', { value: 'ja', style: { background: '#1e222c', color: '#f2f3f5' } }, '日本語'),
                    h('option', { value: 'en', style: { background: '#1e222c', color: '#f2f3f5' } }, 'English'),
                  )),
                  section(t('behavior')),
                  field(t('refineMax'), numberInput(settings.refineMaxMinutes ?? 30, 1, 5, 240, value => void patchSettings({ refineMaxMinutes: value }))),
                  field(t('threadsLabel'), numberInput(settings.threads ?? 14, 1, 1, 32, value => void patchSettings({ threads: value }))),
                )
                : null,

              settingsTab === 'minutes'
                ? h(React.Fragment, null,
                  h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, margin: '14px 0 10px' } },
                    h('input', { type: 'checkbox', checked: settings.autoMinutes !== false, onChange: event => void patchSettings({ autoMinutes: event.target.checked }) }),
                    t('autoMinutes'),
                  ),
                  field(t('minutesLanguage'), h('select', {
                    value: settings.minutesLanguage || 'auto',
                    onChange: event => void patchSettings({ minutesLanguage: event.target.value }),
                    style: { height: 26, borderRadius: 7, fontSize: 12, colorScheme: 'dark', background: 'rgba(255,255,255,.06)', color: '#f2f3f5', border: '1px solid rgba(255,255,255,.22)' },
                  },
                    h('option', { value: 'auto', style: { background: '#1e222c', color: '#f2f3f5' } }, t('autoLanguage')),
                    h('option', { value: 'zh', style: { background: '#1e222c', color: '#f2f3f5' } }, '\u4e2d\u6587'),
                    h('option', { value: 'ja', style: { background: '#1e222c', color: '#f2f3f5' } }, '\u65e5\u672c\u8a9e'),
                    h('option', { value: 'en', style: { background: '#1e222c', color: '#f2f3f5' } }, 'English'),
                  )),
                  state.llmRoutes && state.llmRoutes.length > 0
                    ? field(t('minutesModel'), modelSelect(settings.minutesModel || 'auto', 'minutesModel'))
                    : null,
                  h('div', { style: { marginTop: 10 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
                      h('span', { style: { fontSize: 12, color: '#9aa4b2' } }, t('minutesPromptLabel')),
                      h('span', { style: { fontSize: 11, color: '#7f8896' } }, t('minutesPromptHint')),
                    ),
                    h('textarea', {
                      defaultValue: settings.minutesPrompt ?? '',
                      placeholder: t('minutesPromptPlaceholder'),
                      rows: 8,
                      onBlur: event => void patchSettings({ minutesPrompt: event.target.value }),
                      style: {
                        width: '100%', boxSizing: 'border-box', resize: 'vertical', minHeight: 120,
                        borderRadius: 7, fontSize: 12, padding: '6px 8px', lineHeight: 1.5,
                        background: 'rgba(255,255,255,.06)', color: '#f2f3f5', border: '1px solid rgba(255,255,255,.22)',
                      },
                    }),
                  ),
                )
                : null,

              settingsTab === 'translate'
                ? h(React.Fragment, null,
                  section(t('translateTargets')),
                  h('div', { style: { display: 'flex', gap: 6 } },
                    ...[['zh', '\u4e2d'], ['ja', '\u65e5'], ['en', 'EN']].map(([lang, label]) =>
                      h('button', {
                        key: lang, type: 'button', onClick: () => toggleTarget(lang),
                        style: {
                          ...buttonStyle, minWidth: 40,
                          border: '1px solid ' + (targets.includes(lang) ? 'var(--dsw-alias-accent, #4c6fff)' : 'rgba(127,127,127,.3)'),
                          background: targets.includes(lang) ? 'rgba(76,111,255,.18)' : 'transparent',
                        },
                      }, label),
                    ),
                  ),
                  state.llmRoutes && state.llmRoutes.length > 0
                    ? h(React.Fragment, null,
                      section(t('tabTranslate')),
                      field(t('translateModel'), modelSelect(settings.translateModel || 'auto', 'translateModel')),
                    )
                    : null,
                )
                : null,

              settingsTab === 'overlay'
                ? h(React.Fragment, null,
                  field(t('overlayScaleLabel'), numberInput(settings.overlayScale ?? 1, 0.1, 0.6, 1.5, value => void patchSettings({ overlayScale: value }))),
                  h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 8 } },
                    h('input', { type: 'checkbox', checked: settings.overlayDrag === true, onChange: event => void patchSettings({ overlayDrag: event.target.checked }) }),
                    t('overlayDragLabel'),
                  ),
                  h('div', { style: { fontSize: 11, color: '#7f8896' } }, t('overlayHint')),
                )
                : null,

              settingsTab === 'speakers'
                ? h(React.Fragment, null,
                  h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, margin: '14px 0 10px' } },
                    h('input', { type: 'checkbox', checked: settings.diarize !== false, onChange: event => void patchSettings({ diarize: event.target.checked }) }),
                    t('diarizeLabel'),
                  ),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
                    h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, t('expectedSpeakers')),
                    numberInput(settings.expectedSpeakers ?? 0, 1, 0, 20, value => void patchSettings({ expectedSpeakers: value })),
                    h('span', { style: { fontSize: 11, color: '#7f8896' } }, t('expectedHint')),
                  ),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
                    h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, t('thresholdLabel')),
                    numberInput(settings.diarizationThreshold ?? 0.5, 0.05, 0.3, 0.9, value => void patchSettings({ diarizationThreshold: value })),
                    h('span', { style: { fontSize: 11, color: '#7f8896' } }, t('thresholdHint')),
                  ),
                  section(t('nameBook')),
                  h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                    nameBook.length === 0
                      ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, t('nameBookEmpty'))
                      : nameBook.map(name => h('span', {
                        key: name,
                        style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, padding: '2px 8px', borderRadius: 9, background: 'rgba(255,255,255,.08)' },
                      },
                        name,
                        h('button', {
                          type: 'button', title: t('removeName'),
                          onClick: () => void removeName(name),
                          style: { border: 'none', background: 'transparent', color: '#9aa4b2', cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: 0 },
                        }, '\u00d7'),
                      )),
                  ),
                )
                : null,
            ),
          ),
        )
      }

      const modelSelect = (value, key) => h('select', {
        value,
        onChange: event => void patchSettings({ [key]: event.target.value }),
        title: t(key),
        style: {
          height: 26, borderRadius: 7, fontSize: 12, maxWidth: 160, colorScheme: 'dark',
          background: 'rgba(255,255,255,.06)', color: '#f2f3f5', border: '1px solid rgba(255,255,255,.22)',
        },
      },
        h('option', { value: 'auto', style: { background: '#1e222c', color: '#f2f3f5' } }, t('autoModel')),
        state.llmRoutes.map(item => h('option', {
          key: `${item.provider}|${item.model}`,
          value: `${item.provider}|${item.model}`,
          style: { background: '#1e222c', color: '#f2f3f5' },
        }, item.name || item.model)),
      )

      const tabButton = (label, key) => {
        const active = tab === key
        return h('button', {
          key, type: 'button',
          onClick: () => setTab(key),
          style: {
            ...buttonStyle,
            border: '1px solid ' + (active ? 'var(--dsw-alias-accent, #4c6fff)' : 'rgba(127,127,127,.3)'),
            background: active ? 'rgba(76,111,255,.14)' : 'transparent',
            fontWeight: active ? 600 : 400,
          },
        }, label)
      }

      return h('div', { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, position: 'relative' } },
        h('div', {
          style: { display: 'flex', alignItems: 'center', gap: 10, padding: '14px 20px', borderBottom: '1px solid rgba(127,127,127,.2)', flexWrap: 'wrap' },
        },
          h('span', { style: { ...dotStyle, background: recording ? '#22c55e' : '#94a3b8' } }),
          h('span', { style: { fontWeight: 600, fontSize: 15 } }, recording ? t('recording') : t('meetingTitle')),
          h('span', { style: { fontSize: 12, opacity: 0.6 } },
            t('segments', { n: captions.length }) + (state.dir ? ' · ' + String(state.dir).split(/[\\/]/).pop() : '')),
          state.diarizing ? h('span', { style: { fontSize: 12, color: '#f59e0b' } }, t('diarizing')) : null,
          state.refining ? h('span', { style: { fontSize: 12, color: '#38bdf8' } }, t('refining')) : null,
          !state.diarizing && !state.refining && state.skipped
            ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, t('skipped', { reason: reasonText(state.skipped) }))
            : null,
          !recording && pendingTranslations > 0
            ? h('span', { style: { fontSize: 12, color: '#fbbf24' } }, t('translatingPending', { n: pendingTranslations }))
            : null,
          viewing
            ? h(React.Fragment, null,
              h('span', { style: { fontSize: 12, opacity: 0.75 } }, t('viewingHistory') + ' ' + viewing.id),
              h('button', { type: 'button', style: buttonStyle, onClick: () => setViewing(null) }, t('backToCurrent')),
            )
            : null,
          h('span', { style: { flex: 1 } }),
          h('label', {
            style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer', opacity: 0.85 },
          },
            h('input', { type: 'checkbox', checked: showRefined, onChange: event => setShowRefined(event.target.checked) }),
            t('showRefined'),
          ),
          !viewing && !recording && captions.length > 0 && !state.refining && state.whisper !== false
            ? h('button', { type: 'button', style: buttonStyle, onClick: refineNow }, t('refineNow'))
            : null,
          viewing
            ? null
            : recording
              ? h('button', { type: 'button', style: buttonStyle, onClick: () => control('stop') }, t('stop'))
              : h('button', { type: 'button', style: buttonStyle, onClick: () => control('start') }, t('start')),
          h('button', { type: 'button', style: buttonStyle, onClick: copy }, t('copy')),
          h('button', {
            type: 'button', style: buttonStyle, title: t('settings'),
            onClick: () => setShowSettings(true),
          }, '\u2699 ' + t('settings')),
        ),
        state.models && !state.models.core
          ? h('div', {
            style: {
              margin: '12px 20px 0', padding: '10px 14px', borderRadius: 10,
              border: '1px solid rgba(245,158,11,.45)', background: 'rgba(245,158,11,.1)',
              display: 'flex', alignItems: 'center', gap: 12, fontSize: 13,
            },
          },
            h('span', { style: { fontWeight: 600 } }, t('missingCore')),
            h('span', { style: { opacity: 0.75 } }, t('missingCoreHint')),
          )
          : null,
        h('datalist', { id: 'speaker-names' },
          nameBook.map(name => h('option', { key: name, value: name })),
        ),
        h('div', { style: { display: 'flex', gap: 4, padding: '10px 20px 0' } },
          tabButton(t('transcript'), 'transcript'),
          tabButton(t('minutes'), 'minutes'),
          tabButton(t('history'), 'history'),
          h('span', { style: { flex: 1 } }),
          tab === 'minutes'
            ? h(React.Fragment, null,
              h('button', {
                type: 'button',
                style: { ...buttonStyle, opacity: state.minutesGenerating ? 0.5 : 1, cursor: state.minutesGenerating ? 'default' : 'pointer' },
                disabled: !!state.minutesGenerating,
                onClick: requestMinutes,
              }, state.minutesGenerating ? t('minutesGenerating') : t('generateMinutes')),
              h('button', { type: 'button', style: buttonStyle, onClick: loadMinutes }, t('refresh')),
            )
            : null,
        ),
        h('div', { style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 20px 24px', fontSize: 14, lineHeight: 1.75 }, ref: listRef },
          tab === 'transcript' ? renderTranscript() : tab === 'minutes' ? renderMinutes() : renderHistory(),
        ),
        showSettings ? renderSettings() : null,
        h('div', { style: { padding: '6px 20px', borderTop: '1px solid rgba(127,127,127,.2)', fontSize: 11, opacity: 0.55, display: 'flex', gap: 14 } },
          h('span', null, t('engineLabel', { port: PORT })),
          h('span', null, t('overlayOn')),
        ),
      )

      function translationLines(caption) {
        const map = caption.translations
          || (caption.translation ? { [caption.translationLang || 'zh']: caption.translation } : {})
        const tags = { zh: '中', ja: '日', en: 'EN' }
        const order = ['zh', 'ja', 'en']
        return Object.keys(map)
          .sort((a, b) => order.indexOf(a) - order.indexOf(b))
          .map(lang => h('div', {
            key: 't-' + lang,
            style: { fontSize: 12.5, opacity: 0.75, color: '#9ad1ff', marginTop: 1 },
          },
            h('span', { style: { opacity: 0.65, marginRight: 4 } }, tags[lang] || lang),
            map[lang],
          ))
      }

      function renderTranscript() {
        if (captions.length === 0) {
          return h('div', { style: { opacity: 0.55, padding: 40, textAlign: 'center', fontSize: 13 } },
            state.status === 'offline' ? t('engineDown') : t('emptyTranscript'))
        }
        return captions.map(caption => h('div', {
          key: caption.id, id: 'mtg-' + caption.id,
          style: {
            display: 'flex', gap: 10, padding: '3px 6px', borderRadius: 6, alignItems: 'baseline',
            background: highlight === caption.id ? 'rgba(76,111,255,.22)' : 'transparent',
            transition: 'background .2s',
          },
        },
          h('span', { style: { flex: '0 0 auto', fontSize: 11, opacity: 0.55, fontVariantNumeric: 'tabular-nums' } }, fmtTime(caption.t0)),
          h('span', { style: { flex: '0 0 auto', fontSize: 10, opacity: 0.35, fontFamily: 'ui-monospace, monospace' } }, caption.id),
          caption.speaker
            ? (renaming && renaming.id === caption.id
              ? h('input', {
                autoFocus: true,
                list: 'speaker-names',
                value: renaming.value,
                placeholder: t('speakerPlaceholder'),
                onChange: event => setRenaming({ ...renaming, value: event.target.value }),
                onKeyDown: event => {
                  if (event.key === 'Enter') void commitRename()
                  if (event.key === 'Escape') setRenaming(null)
                },
                onBlur: () => void commitRename(),
                style: {
                  width: 96, height: 22, borderRadius: 7, fontSize: 11, padding: '0 6px',
                  background: 'rgba(127,127,127,.12)', color: 'inherit', border: '1px solid rgba(127,127,127,.35)',
                },
              })
              : h('button', {
                type: 'button',
                title: t('renameSpeaker'),
                onClick: () => setRenaming({ id: caption.id, speaker: caption.speaker, value: caption.speakerName || '' }),
                style: {
                  flex: '0 0 auto', fontSize: 11, padding: '0 7px', borderRadius: 9, cursor: 'pointer',
                  background: 'rgba(127,127,127,.18)', opacity: 0.85, border: 'none', color: 'inherit', font: 'inherit',
                },
              }, caption.speakerName || t('speaker', { n: caption.speaker })))
            : null,
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', null, caption.text),
            ...translationLines(caption),
            caption.refined
              ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: 3 } },
                h('button', {
                  type: 'button',
                  onClick: () => setOpenRefined(previous => ({ ...previous, [caption.id]: !previous[caption.id] })),
                  title: t('showRefined'),
                  style: {
                    ...buttonStyle, height: 19, minWidth: 22, padding: '0 5px', fontSize: 10.5,
                    opacity: 0.7, borderColor: 'rgba(127,127,127,.25)',
                  },
                }, t('refinedShort')),
                (showRefined || openRefined[caption.id])
                  ? h('div', { style: { fontSize: 13, color: '#a7f3d0', opacity: 0.95 } }, caption.refined)
                  : null,
              )
              : null,
          ),
        ))
      }

      function renderMinutes() {
        const source = viewing ? viewing.minutes : minutes
        if (source === null) return h('div', { style: { opacity: 0.5, padding: 24, fontSize: 13 } }, t('loading'))
        if (!source.trim()) {
          return h('div', { style: { padding: 24, fontSize: 13, lineHeight: 1.9 } },
            h('div', { style: { opacity: 0.7, marginBottom: 8 } }, t('minutesEmpty')),
            h('code', {
              style: { display: 'block', padding: '10px 12px', borderRadius: 8, background: 'rgba(127,127,127,.12)', fontSize: 12, whiteSpace: 'pre-wrap' },
            }, t('minutesHint')),
          )
        }
        return renderMarkdown(source)
      }

      function renderHistory() {
        if (history === null) return h('div', { style: { opacity: 0.5, padding: 24, fontSize: 13 } }, t('loading'))
        if (history.length === 0) return h('div', { style: { opacity: 0.55, padding: 40, textAlign: 'center', fontSize: 13 } }, t('historyEmpty'))
        const ids = history.map(item => item.id)
        const picked = Object.keys(selected).filter(id => selected[id])
        const allPicked = picked.length === ids.length
        const toggleAll = () => {
          if (allPicked) { setSelected({}); return }
          const next = {}
          for (const id of ids) next[id] = true
          setSelected(next)
        }
        const pending = history.filter(item => selected[item.id])
        return h('div', null,
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0 10px', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: buttonStyle, onClick: toggleAll }, allPicked ? t('selectNone') : t('selectAll')),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', style: buttonStyle, onClick: loadHistory }, t('refresh')),
            picked.length > 0 && !confirming
              ? h('button', { type: 'button', style: buttonStyle, onClick: () => setConfirming(true) }, `${t('deleteSelected')} (${picked.length})`)
              : null,
          ),
          confirming
            ? h('div', {
              style: { display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 8, background: 'rgba(248,113,113,.12)', border: '1px solid rgba(248,113,113,.35)', marginBottom: 8 },
            },
              h('span', { style: { fontSize: 13 } }, t('deleteConfirm', { n: pending.length })),
              h('span', { style: { flex: 1 } }),
              h('button', { type: 'button', style: buttonStyle, onClick: deleteSelected }, t('confirm')),
              h('button', { type: 'button', style: buttonStyle, onClick: () => setConfirming(false) }, t('cancel')),
            )
            : null,
          history.map(item => h('div', {
            key: item.id,
            style: {
              display: 'flex', alignItems: 'center', gap: 10, padding: '7px 8px', borderRadius: 8,
              borderBottom: '1px solid rgba(127,127,127,.12)',
              background: viewing && viewing.id === item.id ? 'rgba(76,111,255,.16)' : 'transparent',
            },
          },
            h('input', {
              type: 'checkbox', checked: !!selected[item.id],
              onChange: event => setSelected(previous => ({ ...previous, [item.id]: event.target.checked })),
            }),
            h('button', {
              type: 'button',
              onClick: () => openMeeting(item.id),
              style: { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left', font: 'inherit', flex: 1, padding: 0 },
            },
              h('div', { style: { fontSize: 13 } }, item.id.replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3 $4:$5')),
              h('div', { style: { fontSize: 11, opacity: 0.6, marginTop: 1 } },
                t('segments', { n: item.captions })
                + (item.durationSeconds ? ` · ${Math.floor(item.durationSeconds / 60)}:${String(Math.floor(item.durationSeconds % 60)).padStart(2, '0')}` : '')),
            ),
            h('span', { style: { display: 'flex', gap: 6, fontSize: 11, opacity: 0.75 } },
              item.minutes ? h('span', { style: { padding: '0 6px', borderRadius: 8, background: 'rgba(127,127,127,.18)' } }, t('badgeMinutes')) : null,
              item.refined ? h('span', { style: { padding: '0 6px', borderRadius: 8, background: 'rgba(127,127,127,.18)' } }, t('badgeRefined')) : null,
              item.diarization ? h('span', { style: { padding: '0 6px', borderRadius: 8, background: 'rgba(127,127,127,.18)' } }, t('badgeSpeaker')) : null,
            ),
          )),
        )
      }

      function renderMarkdown(markdown) {
        const lines = markdown.split('\n')
        const out = []
        let key = 0
        let table = null
        const flushTable = () => {
          if (!table) return
          const rows = table.filter(row => !/^\|[\s:|-]+\|$/.test(row))
          out.push(h('div', { key: key++, style: { margin: '6px 0 12px' } },
            rows.map((row, index) => {
              const cells = row.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
              return h('div', {
                key: index,
                style: {
                  display: 'grid', gridTemplateColumns: `repeat(${cells.length}, minmax(0,1fr))`, gap: 10,
                  padding: '5px 8px', borderBottom: '1px solid rgba(127,127,127,.14)',
                  fontWeight: index === 0 ? 600 : 400, fontSize: 13,
                },
              }, cells.map((cell, cellIndex) => h('span', { key: cellIndex }, inline(cell))))
            }),
          ))
          table = null
        }
        for (const raw of lines) {
          const line = raw.trimEnd()
          if (line.startsWith('|')) { table = table || []; table.push(line.trim()); continue }
          flushTable()
          if (!line.trim()) { out.push(h('div', { key: key++, style: { height: 6 } })); continue }
          if (line.startsWith('# ')) out.push(h('div', { key: key++, style: { fontSize: 19, fontWeight: 700, margin: '4px 0 10px' } }, inline(line.slice(2))))
          else if (line.startsWith('## ')) out.push(h('div', { key: key++, style: { fontSize: 15, fontWeight: 600, margin: '14px 0 6px' } }, inline(line.slice(3))))
          else if (line.startsWith('### ')) out.push(h('div', { key: key++, style: { fontSize: 14, fontWeight: 600, margin: '10px 0 4px' } }, inline(line.slice(4))))
          else if (line.startsWith('> ')) out.push(h('div', { key: key++, style: { opacity: 0.65, fontSize: 12, margin: '2px 0 10px', paddingLeft: 10, borderLeft: '2px solid rgba(127,127,127,.4)' } }, inline(line.slice(2))))
          else if (line.startsWith('- ')) out.push(h('div', { key: key++, style: { display: 'flex', gap: 8, margin: '3px 0' } }, h('span', { style: { opacity: 0.5 } }, '•'), h('span', null, inline(line.slice(2)))))
          else if (line.startsWith('---')) out.push(h('div', { key: key++, style: { borderTop: '1px solid rgba(127,127,127,.25)', margin: '14px 0' } }))
          else out.push(h('div', { key: key++, style: { margin: '4px 0' } }, inline(line)))
        }
        flushTable()
        return out
      }

      function inline(text) {
        const parts = []
        const pattern = /\[([^\]]+)\]\(#([^)]+)\)/g
        let last = 0
        let match
        let index = 0
        while ((match = pattern.exec(text)) !== null) {
          if (match.index > last) parts.push(text.slice(last, match.index))
          const label = match[1]
          const target = match[2]
          parts.push(h('button', {
            key: 'a' + index++,
            type: 'button',
            onClick: () => jump(target),
            style: {
              border: 'none', background: 'transparent', padding: 0, cursor: 'pointer',
              color: 'var(--dsw-alias-accent, #7ea2ff)', font: 'inherit', textDecoration: 'underline', textUnderlineOffset: 2,
            },
          }, label))
          last = pattern.lastIndex
        }
        if (last < text.length) parts.push(text.slice(last))
        return parts.length ? parts : text
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICT), 'meeting: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.slots.register({
          name: 'shell.overlay', id: 'dsh-meeting-mic', order: 60,
        }, MicrophoneKeeper), 'meeting: microphone keeper')
        ctx.effect(() => ctx.slots.register({
          name: 'sidebar.panellist', id: 'meeting', order: 20, locale: NS,
          label: () => t('title'),
        }, MeetingIcon), 'meeting: sidebar entry')
        ctx.effect(() => ctx.slots.register({
          name: 'main', key: 'meeting', locale: NS,
        }, MeetingPage), 'meeting: page')
      },
    }
  },
})
