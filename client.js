;(() => {
  // lib/contracts.js
  var ENGINE_HOST = '127.0.0.1'
  var DEFAULT_ENGINE_PORT = 41871
  var TRACK_IDS = Object.freeze(['mic', 'remote'])
  var TRACK_FILES = Object.freeze({ mic: 'mic.wav', remote: 'remote.wav' })
  var TRACKS_FILE = 'tracks.json'
  var MINUTES_FILE = 'minutes.md'
  var MINUTES_AUDIT_FILE = 'minutes.audit.json'
  var MEETING_FILES = Object.freeze({
    audio: 'audio.wav',
    tracks: TRACKS_FILE,
    transcript: 'transcript.jsonl',
    finalTranscript: 'transcript.final.jsonl',
    whisperTranscript: 'transcript.whisper.jsonl',
    aiCorrections: 'ai-corrections.json',
    meta: 'meta.json',
    translations: 'translations.json',
    speakers: 'speakers.json',
    speakerNames: 'speaker-names.json',
    minutes: MINUTES_FILE,
    minutesAudit: MINUTES_AUDIT_FILE,
  })
  var DEFAULT_SETTINGS = Object.freeze({
    refine: false,
    refineMaxMinutes: 30,
    threads: 14,
    translateTo: Object.freeze([]),
    autoMinutes: true,
    minRms: 2e-3,
    expectedSpeakers: 0,
    micExpectedSpeakers: 0,
    remoteExpectedSpeakers: 0,
    voiceprintMatching: false,
    overlayEnabled: true,
    overlayScale: 1,
    overlayDrag: false,
    overlayLines: 3,
    streamingPreview: false,
    meetingLanguage: 'auto',
    minutesModel: 'auto',
    minutesLanguage: 'auto',
    minutesEffort: 'auto',
    minutesPrompt: '',
    translateModel: 'auto',
    translateEffort: 'off',
    translateContext: 2,
    aiCorrect: false,
    aiCorrectModel: 'auto',
    aiCorrectEffort: 'off',
    aiCorrectPrompt: '',
    retranslateModel: 'auto',
    retranslateEffort: 'auto',
    retranslateBudget: 8e3,
    remoteMeeting: true,
    micProcessing: 'clean',
    micDeviceId: '',
  })

  // src/client/api.js
  var TOKEN_PATH = '/dsh-meeting/token'
  function createEngineApi({ port = DEFAULT_ENGINE_PORT, token = '', fetchImpl, tokenPath = TOKEN_PATH } = {}) {
    const baseUrl = `http://${ENGINE_HOST}:${port}`
    const request = fetchImpl ?? ((...args) => globalThis.fetch(...args))
    let capability = typeof token === 'string' ? token : ''
    let tokenPending = null
    const getToken = async (force = false) => {
      if (!force && capability) return capability
      if (tokenPending) return tokenPending
      tokenPending = (async () => {
        try {
          const response = await request(tokenPath, { cache: 'no-store', credentials: 'same-origin' })
          if (!response.ok) return ''
          const payload = await response.json()
          const next = typeof payload?.token === 'string' ? payload.token : ''
          if (next) capability = next
          return next
        } catch {
          return ''
        }
      })()
      try {
        return await tokenPending
      } finally {
        tokenPending = null
      }
    }
    const engineRequest = async (path, init = {}, retried = false) => {
      const auth = await getToken()
      const response = await request(`${baseUrl}${path}`, {
        ...init,
        headers: {
          ...(auth ? { authorization: `Bearer ${auth}` } : {}),
          ...(init.headers ?? {}),
        },
      })
      if (response.status !== 401 || retried) return response
      capability = ''
      if (!(await getToken(true))) return response
      return engineRequest(path, init, true)
    }
    const getJson = async path => {
      try {
        const response = await engineRequest(path, { cache: 'no-store' })
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      }
    }
    const postAction = async (path, body) => {
      try {
        const response = await engineRequest(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body === void 0 ? {} : body),
        })
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      }
    }
    const postJson = async (path, body) => {
      try {
        const response = await engineRequest(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body === void 0 ? {} : body),
        })
        const payload = await response.json().catch(() => ({}))
        return { ok: response.ok, status: response.status, data: payload }
      } catch (error) {
        return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
      }
    }
    const postControl = async path => {
      try {
        const response = await engineRequest(path, { method: 'POST' })
        const payload = await response.json().catch(() => ({}))
        return { ok: response.ok, status: response.status, data: payload }
      } catch (error) {
        return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
      }
    }
    return { baseUrl, getJson, postAction, postJson, postControl, request: engineRequest, getToken }
  }

  // src/client/format.js
  var LANGS = [
    { code: 'zh', short: '中', name: '中文' },
    { code: 'ja', short: '日', name: '日本語' },
    { code: 'en', short: 'EN', name: 'English' },
  ]
  var LANG_TAGS = Object.fromEntries(LANGS.map(lang => [lang.code, lang.short]))
  var NAME_LIST_ID = 'speaker-names'
  var domKey = (prefix, value) => `${prefix}-${value}`
  var stripAnchors = text => String(text).replace(/<a\s+id="[^"]*"><\/a>/gi, '')
  var displayText = caption =>
    caption && caption.ai && typeof caption.ai.text === 'string' && caption.ai.text
      ? caption.ai.text
      : String(caption?.text ?? '')
  function fmtTime(seconds) {
    const m = Math.floor((seconds || 0) / 60)
    const s = Math.floor((seconds || 0) % 60)
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }

  // src/client/i18n.js
  var DICT = {
    zh: {
      title: '会议',
      meetingTitle: '会议记录',
      recording: '会议录音中',
      start: '开始新会议',
      stop: '停止',
      copyTranscript: '复制转写',
      copyMinutes: '复制纪要',
      refine: '精修',
      transcript: '转写',
      minutes: '纪要',
      refresh: '刷新纪要',
      refreshHistory: '刷新列表',
      loading: '读取中…',
      emptyTranscript: '还没有字幕。点「开始新会议」，然后说话。',
      engineDown: '会议引擎未启动。刷新页面或检查插件日志。',
      minutesEmpty: '纪要生成中，或尚未生成。也可在对话里让 DSH 写。',
      minutesHint:
        '用 meeting_transcript 读取转写，再用 meeting_write_minutes 提交带原文引用的候选条目；通过核实后写入 minutes.md。',
      autoMinutes: '自动纪要',
      translateModel: '翻译模型',
      translateEffort: '翻译思考',
      translateEffortHint: '关闭最快；字幕场景建议保持关闭，其它档会明显变慢。',
      translateContext: '翻译 / AI 参考上文',
      translateContextHint: '附带前面几句原始转写，供翻译与 AI校正参考，略增延迟；推荐 2 句。',
      aiCorrectLabel: 'AI校正',
      aiCorrectHint:
        '开启后先显示原始转写，再由下方选择的校正模型按提示词校正，删除与新增内容会以红绿上色显示；原文仍保留。翻译开启时，校正与翻译也由该模型在同一次调用中完成。仅处理开启之后的新字幕。',
      aiCorrectModel: '校正模型',
      aiCorrectEffort: '校正思考',
      aiCorrectEffortHint: '关闭最快；字幕场景建议保持关闭，其它档会明显变慢。',
      aiCorrectPromptLabel: '校正提示词',
      aiCorrectPromptHint: '发送给模型的会议背景、人名、术语或整理要求；留空时只纠正明显的识别错误。',
      aiCorrectPromptPlaceholder:
        '本次会议是产品评审，与会人员：张明、李娜。\n术语：……\n请纠正明显的同音错字，统一人名译法，可删去重复的口吃和语气词。不要改变事实、数字和原意；不确定时保留原文。',
      contextOff: '关闭',
      contextLines: '前 {n} 句',
      minutesLanguage: '纪要语言',
      minutesPromptLabel: '纪要附加提示',
      minutesPromptHint: '会原样附加到生成纪要的提示词；可写别名、术语与纠偏要求。',
      minutesPromptPlaceholder:
        '本次为研发/自动化方向的日报会。\n下文出现的与会人员与术语模糊音请尽可能纠偏，同人/同义请归一。\n与会人员：\n1. “张工”=“張さん”；\n2. “贺工”。\n术语：“车铣复合”、“外圆磨”。\n列表之外的名称、术语与同义关系不要擅自改动。',
      generateMinutes: '生成纪要',
      minutesGenerating: '生成中…',
      minutesFailed: '生成纪要失败，请稍后重试',
      minutesTimeout: '生成超时，请稍后重试（长会议需要更久）',
      minutesVerified: '引用已核实 · {n} 条',
      minutesPartial: '部分待确认：{n} 条已核实，{pending} 条已在原位批注',
      minutesReview: '待人工确认：{n} 条已在原位批注',
      minutesUnverified: '未校验：没有可用的校验记录',
      minutesStale: '校验已过期：转写、说话人或 AI 校正在这份纪要生成后发生了变更',
      minutesRepaired: '自动修复引用 {n} 处',
      minutesVerifying: 'AI 草稿 · 尚未核实完毕，正在核实证据与引用…',
      minutesVerifyingHint: '以下是根据第一次模型结果生成的草稿；核实完成后会自动替换为正式纪要。',
      renameSpeaker: '修改姓名',
      nameBook: '名字簿',
      nameBookEmpty: '还没有保存的名字',
      removeName: '移除',
      speakerPlaceholder: '输入姓名',
      expectedSpeakers: '预计人数',
      expectedHint: '0 为自动估计；填了就按这个人数分',
      micExpectedSpeakers: '麦克风预计人数',
      remoteExpectedSpeakers: '远程预计人数',
      speakerTrackHint: '两条轨分别分组，只计实际讲话的人；0 为自动估计，填了就按这个人数分。',
      micSpeaker: '麦克风发言人 {n}',
      remoteSpeaker: '远程端发言人 {n}',
      sourceMic: '麦克风',
      sourceRemote: '远程',
      recognizing: '识别中…',
      autoLanguage: '自动（会议主导语言）',
      minutesModel: '纪要模型',
      minutesEffort: '纪要思考',
      minutesEffortHint: '默认跟随模型；关闭会更快更省，但纪要质量可能下降。',
      autoModel: '自动',
      effortAuto: '自动（模型默认）',
      effortOff: '关闭',
      effortLow: '低',
      effortHigh: '高',
      effortMax: '最高',
      showRefined: '显示精修',
      refinedShort: '精',
      history: '历史',
      historyEmpty: '还没有保存的会议。',
      selectAll: '全选',
      selectNone: '取消全选',
      selectMeeting: '选择这场会议',
      deleteSelected: '删除选中',
      deleteConfirm: '确认删除 {n} 场会议？会议目录会被永久删除。',
      confirm: '删除',
      cancel: '取消',
      viewingHistory: '正在查看历史会议',
      backToCurrent: '返回当前',
      badgeMinutes: '纪要',
      badgeMinutesRecut: '精切版有纪要',
      badgeRefined: '精修',
      badgeSpeaker: '分离',
      diarizeNow: '区分说话人',
      recut: '重新精切',
      recutCreate: '生成精切',
      recutting: '精切中…',
      recutDone: '已生成精切版 {id}',
      recutAiMissed:
        '有 {n} 条原版 AI 校正未在精切版中自动重新应用（精切原文可能已正确，或文字未能对齐）；原版仍保留。',
      recutFailed: '精切失败',
      recutNoModel: '未安装分段模型，无法精切',
      recutNoEngine: '精切所需组件未就绪，请在设置里下载',
      recutNeedsRestart: '分段模型刚装好，重启 DSH 后可用',
      recutHint: '按整场重新切分并重新识别，写入原会议的精切版；再次精切会覆盖它，原会议不变',
      openOriginal: '打开原版',
      openRecut: '打开精切版',
      diarizeAgain: '重新区分',
      diarizeDelete: '删除区分',
      diarizeDeleteConfirm: '确认删除区分结果？',
      diarizingProgress: '区分中 {n}%',
      diarizingStage: '区分中 {n}% · {stage}',
      diarizeStageSegmentation: '分析录音',
      diarizeStageFeatures: '准备声纹特征',
      diarizeStageEmbedding: '提取声纹',
      diarizeStageClustering: '聚类说话人',
      diarizeStageReconstruction: '整理发言片段',
      diarizeStageDone: '完成',
      diarizeCancelled: '已取消说话人区分',
      diarizeTimedOut:
        '区分说话人已超时停止：长时间没有收到进度。请重试；若录音很长，可调大 DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS。',
      diarizeRejected: '区分可信度低，已忽略结果。请检查录音后重试，或手动指定发言人。',
      diarizeRejectedTrack: '{track}轨的区分可信度低，已忽略该轨结果。请检查录音后重试，或手动指定发言人。',
      diarizeDetailHint: '{track}已归属 {assigned}/{units} 句，{unknown} 句待确定，{mixed} 句跨越多个说话人。',
      diarizeDetailTitle:
        '待确定可能来自跨说话人均分、语音覆盖不足或置信度低；可点发言人标签手动指定。跨越多个说话人的整句无法靠模型拆开，建议先“精切”再重新区分。',
      diarizeCountMismatch: '{track}自动识别为 {actual} 人，与预计的 {requested} 人不一致（预计人数仅作核对）。',
      diarizeFailed: '区分失败，请重试',
      diarizeNoModel: '未安装说话人模型',
      speakerUnknown: '未确定',
      speakerEmpty: '还没有区分结果。停止会议后点标题栏的「区分说话人」。',
      speakerAssign: '这句改为',
      speakerMerge: '把「{name}」合并到',
      speakerNew: '新建',
      speakerClear: '未确定',
      speakerHint: '点句子里的发言人标签，可改名、改归属或合并',
      voiceprintMatchingLabel: '会中自动匹配声纹',
      voiceprintMatchingHint:
        '开会时用已保存的声纹异步匹配新字幕；匹配到的已知发言人以临时姓名显示，最终以会后说话人分离结果为准。',
      voiceprintSaved: '已有声纹记录',
      voiceprintSavedHint: '该发言人在当前音轨已有本机保存的声纹模板',
      matchVoiceprints: '匹配声纹',
      matchVoiceprintsHint: '用已保存的声纹匹配当前已区分的发言人',
      voiceprintMatchDone: '已匹配 {matched}/{total} 位发言人',
      voiceprintMatchFailed: '声纹匹配失败',
      voiceprintNoProfiles: '尚未保存任何声纹',
      reasonNeedSpeakers: '请先区分说话人',
      voiceprintRemembered: '已保存「{name}」的声纹',
      voiceprintRememberFailed: '声纹保存失败（发言太短或模型不可用）',
      voiceprintRemoved: '已移除「{name}」的名称和声纹',
      voiceprintTabHint: '声纹模板和试听片段只保存在本机，不上传。删除模板、档案或清空声纹时，对应片段一并删除。',
      voiceprintEmpty: '还没有保存的声纹。先在会议中区分并命名发言人，再到「说话人」页签点「试听并记住…」。',
      voiceprintProfileMeta: '{n} 条模板 · 更新于 {at}',
      voiceprintTemplateMeta: '{source} · 有效语音 {seconds} 秒 · {at}',
      voiceprintSourceLegacy: '旧版单轨',
      voiceprintTemplateOrigins: '来自会议 {ids}',
      voiceprintPlaySample: '试听',
      voiceprintStopSample: '停止',
      voiceprintNoSample: '无可试听片段',
      voiceprintNoSampleHint: '升级前保存的模板没有试听片段；重新点「试听并记住…」可生成带试听的新模板。',
      voiceprintRename: '改名',
      voiceprintSave: '保存',
      voiceprintDeleteTemplate: '删除模板',
      voiceprintDeleteProfile: '删除档案',
      voiceprintClear: '清空全部声纹',
      voiceprintMerge: '合并…',
      voiceprintMergeFrom: '把「{name}」合并到',
      voiceprintMergeTarget: '保留并合并到',
      voiceprintMergeNameLabel: '保留的名字',
      voiceprintMergeConfirm: '确认合并',
      voiceprintMergeHint: '模板并入保留的档案；同源且很接近的模板会再次合并。此操作不可撤销。',
      voiceprintConfirmDeleteTemplate: '删除这条模板？它的试听片段也会一并删除。',
      voiceprintConfirmDeleteProfile: '删除「{name}」的声纹档案及全部 {n} 条模板？试听片段也会一并删除。',
      voiceprintConfirmClear: '清空全部声纹档案和试听片段？此操作不可撤销。',
      voiceprintManageFailed: '操作失败，请重试',
      voiceprintProfileOption: '{name}（{n} 条模板）',
      voiceprintChooseTitle: '把「{name}」的声纹保存到哪个档案？',
      voiceprintChooseExisting: '保存到所选档案',
      voiceprintChooseNew: '新建档案「{name}」',
      voiceprintRememberAdded: '已保存「{name}」的声纹（新增模板）',
      voiceprintRememberUpdated: '已保存「{name}」的声纹（更新已有模板）',
      voiceprintRememberReplaced: '已保存「{name}」的声纹（替换模板）',
      voiceprintTemplateLimit: '「{name}」在此音轨已有 {n} 条模板。选一条替换，或取消。',
      voiceprintReplace: '替换这条',
      previewVoiceprint: '试听并记住…',
      previewVoiceprintHint: '打开试听面板：核对片段，再确认合并或新增模板',
      voiceprintPreviewTitle: '试听「{name}」的声纹片段',
      voiceprintPreviewHint: '共 {count} 段，约 {seconds} 秒。只有勾选的片段会参与声纹向量计算。',
      voiceprintPreviewLoading: '正在提取并准备试听片段…',
      voiceprintPreviewSelected: '已选 {count} 段，共 {seconds} 秒',
      voiceprintPreviewInclude: '包含第 {index} 段',
      voiceprintPreviewTooShort: '至少需要保留 {seconds} 秒语音，请再勾选一些片段。',
      voiceprintPreviewPlanning: '正在计算这一步会影响哪些模板…',
      voiceprintPreviewExpired: '本次试听已过期，请重新点「试听」',
      voiceprintPreviewStale: '声纹库刚刚发生变化，已重新计算影响，请再次确认。',
      voiceprintPreviewMergeImpact:
        '将合并进「{name}」的已有模板：原模板累计 {old} 秒，本次样本 {add} 秒；本次在合并向量中的权重约占 {share}%（合并后模板累计记为 {total} 秒）。原模板的声纹向量会被原地改写，不能撤销。',
      voiceprintPreviewAddedImpact: '将在「{name}」中新增一条模板（本次 {seconds} 秒），不会改动已有模板。',
      voiceprintPreviewReplaceImpact:
        '将用本次 {seconds} 秒的样本替换「{name}」中一条已有模板（原 {old} 秒）。替换后原模板的声纹向量不能恢复。',
      voiceprintPreviewAlsoReplaces: '同时会删除你选为替换目标的旧模板（原 {old} 秒）。',
      voiceprintPreviewConfirmMerge: '确认合并到已有模板',
      voiceprintPreviewConfirmAdd: '确认新增模板',
      voiceprintPreviewConfirmReplace: '确认替换这条模板',
      voiceprintPreviewAddInstead: '仅新增模板，不改已有模板',
      voiceprintPreviewNoNewSlot:
        '这个音轨的模板已满，不能另存为新模板；可以合并到已有模板，或取消后在声纹库里删除旧模板。',
      deleteConfirmVoiceprints:
        '删除选中的 {n} 场会议？其中 {v} 条声纹模板出自这些会议；选择删声纹会整条删除这些模板（包括合并过其他会议的）。',
      deleteMeetingsKeepVoiceprints: '仅删会议（保留声纹）',
      deleteMeetingsAndVoiceprints: '同时删声纹（{v}）',
      voiceprintLiveHint: '会中声纹匹配，待会后确认',
      playClip: '播放这句',
      stopClip: '停止播放',
      searchPlaceholder: '搜索转写…',
      searchNoMatch: '无匹配',
      searchPrev: '上一个',
      searchNext: '下一个',
      searchClear: '清除搜索',
      settings: '设置',
      tabModels: '模型',
      tabMinutes: '纪要',
      tabTranslate: '翻译',
      tabAi: 'AI校正',
      tabSpeakers: '说话人',
      tabVoiceprints: '声纹',
      tabOverlay: '浮窗',
      tabAudio: '音频',
      meetingLanguage: '会议语言',
      meetingLanguageAuto: '自动（多语会议）',
      streamingPreviewLabel: '流式临时字幕（实验）',
      streamingPreviewHint:
        '说话时在页面和浮窗持续刷新临时识别文本；翻译仍等完整字幕。开启会额外加载一份 SenseVoice 并占用一个推理线程，默认关闭。',
      overlayEnabledLabel: '显示悬浮字幕',
      overlayEnabledHint: '关闭后不显示悬浮窗；录音、转写、翻译和纪要仍照常运行。',
      overlayScaleLabel: '浮窗大小',
      overlayDragLabel: '可拖动（关闭点击穿透）',
      overlayLinesLabel: '浮窗行数',
      overlayHint: '修改后浮窗会重启；拖动时抓住顶部的小横条。',
      close: '关闭',
      modelsTitle: '本地模型',
      modelCore: '语音识别（必需）',
      modelDiarization: '说话人分离',
      modelSegmentation: '重新精切分段',
      modelWhisper: 'Whisper 精修',
      installed: '已安装',
      missing: '未安装',
      download: '下载',
      downloading: '下载中',
      translateTargets: '翻译目标',
      behavior: '行为',
      remoteMeetingLabel: '远程会议（采集电脑内部声音）',
      remoteMeetingHint: '开启后电脑输出单独记为远程轨，与麦克风分别识别、分别区分说话人；建议戴耳机。下一场会议生效。',
      remoteMeetingOn: '远程会议 · 双轨',
      remoteAudioStarting: '正在准备系统声音采集…首次使用需要允许「音频录制」。',
      remoteAudioReady: '系统声音采集已就绪',
      remoteAudioUnavailable: '此系统不支持系统声音采集（需要 macOS 14.2 或更高版本）。',
      remoteAudioMissing: '系统声音采集组件缺失或不可用。',
      remoteAudioFailed: '系统声音采集不可用：{reason}。请检查「系统设置 → 隐私与安全性 → 音频录制」，然后重试。',
      remoteAudioRetry: '重试系统声音',
      remoteAudioFallback: '系统声音未接入 · 本场仅麦克风',
      audioMic: '麦克风',
      audioSystem: '系统声音',
      micDeviceLabel: '输入设备',
      micDeviceDefault: '系统默认',
      micDeviceFallback: '麦克风 {n}',
      micDeviceHint: '下一场会议生效；优先选择离说话人更近的设备。',
      micProcessingLabel: '麦克风处理',
      micProcessingClean: '清晰（关闭降噪）',
      micProcessingRaw: '原始（不做处理）',
      micProcessingCall: '通话（全部开启）',
      micProcessingHint: '清晰档关闭降噪；原始档关闭全部处理。',
      refineMax: '精修上限（分钟）',
      threadsLabel: 'Whisper 线程',
      missingCore: '尚未安装语音识别模型',
      missingCoreHint: '请在设置页面下载（约 232 MB）。',
      diarizing: '分离说话人中…',
      refiningProgress: '精修中 {n}%',
      skipped: '未精修：{reason}',
      speaker: '发言人 {n}',
      segments: '{n} 段',
      translatingPending: '翻译补全中 · 还剩 {n} 条',
      translatingFailed: '翻译失败 {n} 条',
      retryTranslate: '重试失败',
      retranslate: '重新翻译',
      retranslateRunning: '重译中 {done}/{total}',
      retranslateCancel: '取消重译',
      retranslateFailed: '重译失败 {n} 条',
      retranslateMissing: '{n} 行缺译文',
      retranslateModel: '重译模型',
      retranslateEffort: '重译思考',
      retranslateEffortHint: '会后重译不怕慢：换成思考模型质量更高；默认跟随模型。',
      retranslateBudget: '重译批量（tokens）',
      retranslateBudgetHint: '单次请求的预估输出上限，越大一次翻的行越多；过大被截断时会自动拆小重试。',
      retranslateHint: '新加的语言不会自动补翻译；用「重新翻译」把整场补成这个语言。',
      retranslateNote: '重译未能开始：{reason}',
      retranslateRecording: '会议进行中，结束后才能重译',
      retranslateNothing: '没有可重译的字幕',
      retranslateNoTargets: '先在设置里选翻译目标',
      retranslateAlready: '已有重译任务在进行',
      engineOfflineHint:
        '引擎未启动，暂时无法下载模型。请查看插件目录下的 engine.log；源码目录安装时，先在该目录执行 pnpm install --prod。',
      overlayOn: '浮窗字幕已开启',
      overlayOff: '浮窗字幕已关闭',
      engineLabel: '引擎 127.0.0.1:{port}',
      reasonOff: '精修已关闭',
      reasonNoModel: '未安装 Whisper 模型',
      reasonTooLong: '会议 {minutes} 分钟，超过 {max} 分钟上限',
      reasonFailed: 'Whisper 运行失败',
      refineHint: '用 Whisper 重新识别并精修屏幕上的这场会议；历史会议同样可用',
      refineNote: '精修未能开始：{reason}',
      refineDone: '已精修 {id}',
      refineDoneCurrent: '已精修',
      refiningOn: '精修 {id} 中 {n}%',
      refineAlready: '已有精修任务在进行',
      refineRecording: '会议进行中，结束后才能精修',
      refineNoModel: '未安装 Whisper 模型',
      refineNoAudio: '这场会议没有可用的录音',
      refineNoCaptions: '没有可精修的字幕',
      refineNoMeeting: '找不到这场会议',
      refineFailed: '精修失败',
      reasonRecording: '录音中，结束后可用',
      reasonRefining: '精修进行中',
      reasonDiarizing: '区分说话人进行中',
      reasonRecutting: '精切进行中',
      reasonNoWhisper: '未安装 Whisper 模型（设置中下载）',
      reasonNoDiarization: '未安装说话人模型或运行库（设置中下载）',
      reasonNoSegmentation: '未安装分段模型（设置中下载）',
      reasonNoCaptions: '还没有字幕',
      reasonGenerating: '纪要生成中',
      reasonMinutesVerifying: '正在核实纪要，暂不能复制',
      reasonNoMinutes: '还没有纪要',
      reasonBusy: '有任务进行中',
      reasonOffline: '引擎未启动',
      reasonNoCoreModel: '尚未安装语音识别模型',
      reasonSelectMeetings: '先选择会议',
      startBlocked: '后台任务进行中，完成后再开始',
      startFailed: '无法开始会议：{reason}',
      deleteFailed: '删除失败：{reason}',
      micRecoveryTitle: '麦克风已断开',
      micRecoveryReconnectingTitle: '正在重新连接麦克风',
      micRecoveryFailedTitle: '麦克风连接失败',
      micRecoveryBody: '会议录音仍在继续，断连期间麦克风轨为静音。原麦克风「{device}」重新连上后会自动接回。',
      micRecoveryBodyUnknown: '会议录音仍在继续，断连期间麦克风轨为静音。请选择要使用的麦克风。',
      micRecoveringAuto: '正在重新连接原麦克风「{device}」…',
      micRecoveringManual: '正在切换到「{device}」…',
      micRecoveryFailedAuto: '无法重新打开原麦克风「{device}」（{reason}），会自动重试。也可选择其他麦克风。',
      micRecoveryFailedManual: '无法打开「{device}」（{reason}）。录音仍在继续，期间为静音。',
      micRecoveryChoose: '选择要使用的麦克风（仅本场会议）',
      micRecoveryNoDevices: '没有发现可用的麦克风。插入后会出现在这里。',
      micRecoveryRetry: '重试「{device}」',
      micRecoveryCollapse: '收起提示',
      micRecoveryCompactWaiting:
        '麦克风已断开，录音继续，期间静音。正在等待原麦克风「{device}」返回，重新连上后会自动接回。',
      micRecoveryCompactConnecting: '正在重新连接麦克风「{device}」…',
      micRecoveryShow: '选择麦克风',
      micRecoveryUnnamed: '未命名的麦克风',
      dismissNotice: '关闭通知',
    },
    en: {
      title: 'Meeting',
      meetingTitle: 'Meeting notes',
      recording: 'Recording',
      start: 'New meeting',
      stop: 'Stop',
      copyTranscript: 'Copy transcript',
      copyMinutes: 'Copy minutes',
      refine: 'Refine',
      transcript: 'Transcript',
      minutes: 'Minutes',
      refresh: 'Refresh minutes',
      refreshHistory: 'Refresh list',
      loading: 'Loading…',
      emptyTranscript: 'No captions yet. Press “New meeting” and start talking.',
      engineDown: 'Engine is not running. Reload the page or check the plugin log.',
      minutesEmpty: 'Minutes are being generated, or not generated yet. You can also ask DSH in the chat.',
      minutesHint:
        'Use meeting_transcript to read the meeting, then submit cited claims to meeting_write_minutes. The tool writes minutes.md only after verification.',
      autoMinutes: 'Auto minutes',
      translateModel: 'Translate model',
      translateEffort: 'Translation reasoning',
      translateEffortHint: 'Off is fastest; keep it off for subtitles, other levels are noticeably slower.',
      translateContext: 'Translation / AI context',
      translateContextHint:
        'Send the preceding raw subtitles as context for translation and AI correction; slightly slower. 2 lines works well.',
      aiCorrectLabel: 'AI correction',
      aiCorrectHint:
        'The raw subtitle appears first, then the correction model selected below revises it using your instructions; deleted and added text is shown in red and green while the raw words are kept. With translation on, that same model does both in one call. Only captions spoken after you enable it are revised.',
      aiCorrectModel: 'Correction model',
      aiCorrectEffort: 'Correction thinking',
      aiCorrectEffortHint: 'Off is fastest; keep it off for subtitles, other levels are noticeably slower.',
      aiCorrectPromptLabel: 'Correction prompt',
      aiCorrectPromptHint:
        'Meeting context, names, terms or editing instructions for the model. Leave empty to fix only clear recognition errors.',
      aiCorrectPromptPlaceholder:
        'This is a product review. Participants: Ming Zhang, Li Na.\nTerms: ...\nFix clear homophone errors, use one spelling for each name, and remove repeated stutters or fillers. Do not change facts, numbers or intent; keep the raw wording when unsure.',
      contextOff: 'Off',
      contextLines: 'Previous {n}',
      minutesLanguage: 'Minutes language',
      minutesPromptLabel: 'Extra minutes instructions',
      minutesPromptHint: 'Appended to the minutes prompt; use it for aliases, terms and corrections.',
      minutesPromptPlaceholder:
        'This is a daily stand-up in software/automation.\nFix homophones for the people and terms below wherever possible, and normalise aliases to one form.\nPeople:\n1. "Zhang" = "張さん";\n2. "He".\nTerms: "turn-mill", "cylindrical grinding".\nDo not change names, terms or synonym pairs outside this list.',
      generateMinutes: 'Generate minutes',
      minutesGenerating: 'Generating…',
      minutesFailed: 'Could not generate minutes; try again later.',
      minutesTimeout: 'Generation timed out; try again later (long meetings take longer).',
      minutesVerified: 'Citations verified · {n} items',
      minutesPartial: 'Some need review: {n} verified, {pending} annotated in place',
      minutesReview: 'Needs review: {n} items annotated in place',
      minutesUnverified: 'Not verified: this minutes file has no usable verification record',
      minutesStale:
        'Verification is stale: the transcript, a speaker or AI corrections changed after these minutes were generated',
      minutesRepaired: 'Citations repaired automatically: {n}',
      minutesVerifying: 'AI draft · Not verified yet — checking evidence and citations…',
      minutesVerifyingHint:
        'This draft comes from the first model response. The verified minutes will replace it automatically when checking finishes.',
      renameSpeaker: 'Rename',
      nameBook: 'Name book',
      nameBookEmpty: 'No saved names yet',
      removeName: 'Remove',
      speakerPlaceholder: 'Name',
      expectedSpeakers: 'Expected speakers',
      expectedHint: '0 = automatic; a value is used as the exact count',
      micExpectedSpeakers: 'Microphone expected speakers',
      remoteExpectedSpeakers: 'Remote expected speakers',
      speakerTrackHint:
        'The two tracks are grouped separately, counting only people who actually speak. 0 = automatic; a value is used as the exact count.',
      micSpeaker: 'Microphone speaker {n}',
      remoteSpeaker: 'Remote-end speaker {n}',
      sourceMic: 'Microphone',
      sourceRemote: 'Remote',
      recognizing: 'Recognizing…',
      autoLanguage: 'Auto (meeting language)',
      minutesModel: 'Minutes model',
      minutesEffort: 'Minutes reasoning',
      minutesEffortHint: 'Follows the model by default; off is faster and cheaper but may reduce quality.',
      autoModel: 'Auto',
      effortAuto: 'Auto (model default)',
      effortOff: 'Off',
      effortLow: 'Low',
      effortHigh: 'High',
      effortMax: 'Max',
      showRefined: 'Show refined',
      refinedShort: 'R',
      history: 'History',
      historyEmpty: 'No saved meetings yet.',
      selectAll: 'Select all',
      selectNone: 'Clear selection',
      selectMeeting: 'Select this meeting',
      deleteSelected: 'Delete selected',
      deleteConfirm: 'Delete {n} meetings? Their folders are removed permanently.',
      confirm: 'Delete',
      cancel: 'Cancel',
      viewingHistory: 'Viewing a saved meeting',
      backToCurrent: 'Back to current',
      badgeMinutes: 'minutes',
      badgeMinutesRecut: 'the re-cut has minutes',
      badgeRefined: 'refined',
      badgeSpeaker: 'speakers',
      diarizeNow: 'Separate speakers',
      recut: 'Re-cut',
      recutCreate: 'Generate re-cut',
      recutting: 'Re-cutting…',
      recutDone: 're-cut version {id} created',
      recutAiMissed:
        '{n} original AI corrections were not reapplied in the re-cut (its fresh raw text may already be correct, or the wording did not line up). The original keeps them.',
      recutFailed: 'Re-cut failed',
      recutNoModel: 'segmentation model missing',
      recutNoEngine: 'the re-cut component is not ready; download it in Settings',
      recutNeedsRestart: 'model installed; restart DSH to use it',
      recutHint:
        'Re-segments and re-transcribes the whole recording into the original meeting’s re-cut; a second run replaces it, the original is kept',
      openOriginal: 'Open original',
      openRecut: 'Open re-cut',
      diarizeAgain: 'Separate again',
      diarizeDelete: 'Delete speakers',
      diarizeDeleteConfirm: 'Delete the speaker labels?',
      diarizingProgress: 'Separating {n}%',
      diarizingStage: 'Separating {n}% · {stage}',
      diarizeStageSegmentation: 'analysing audio',
      diarizeStageFeatures: 'preparing voice features',
      diarizeStageEmbedding: 'extracting voiceprints',
      diarizeStageClustering: 'clustering speakers',
      diarizeStageReconstruction: 'building turns',
      diarizeStageDone: 'finishing',
      diarizeCancelled: 'Speaker separation cancelled',
      diarizeTimedOut:
        'Speaker separation stopped after making no progress for too long. Retry, or increase DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS for very long recordings.',
      diarizeRejected:
        'The split was not trustworthy, so nothing was stored. Check the recording and try again, or assign speakers manually.',
      diarizeRejectedTrack:
        'The {track} split was not trustworthy, so that track’s labels were not stored. Check the recording and try again, or assign speakers manually.',
      diarizeDetailHint:
        '{track}Assigned {assigned}/{units} captions; {unknown} need review and {mixed} span multiple speakers.',
      diarizeDetailTitle:
        'Unassigned lines may be ties, have too little diarized speech, or low confidence. Click a speaker chip to assign them manually. A caption spanning speakers cannot be split by the model; generate a re-cut and separate again for finer lines.',
      diarizeCountMismatch:
        '{track}Automatic separation found {actual} speakers, not the expected {requested}. The expected count is only checked, not enforced.',
      diarizeFailed: 'Speaker separation failed; try again',
      diarizeNoModel: 'Speaker model is not installed',
      speakerUnknown: 'Unknown',
      speakerEmpty: 'No speaker labels yet. Stop the meeting, then press “Separate speakers” in the header.',
      speakerAssign: 'This caption',
      speakerMerge: 'Merge “{name}” into',
      speakerNew: 'New',
      speakerClear: 'Unknown',
      speakerHint: 'Click a speaker chip to rename it, reassign this caption, or merge speakers',
      voiceprintMatchingLabel: 'Match voiceprints during meetings',
      voiceprintMatchingHint:
        'New captions are matched asynchronously against saved voiceprints during a meeting. Known speakers are shown with a provisional name; post-meeting speaker separation remains the final result.',
      voiceprintSaved: 'Voiceprint saved',
      voiceprintSavedHint: 'A local voiceprint template already exists for this speaker on this track',
      matchVoiceprints: 'Match voiceprints',
      matchVoiceprintsHint: 'Match the speakers already separated in this meeting against saved voiceprints',
      voiceprintMatchDone: 'Matched {matched}/{total} speakers',
      voiceprintMatchFailed: 'Voiceprint matching failed',
      voiceprintNoProfiles: 'No saved voiceprints yet',
      reasonNeedSpeakers: 'Separate speakers first',
      voiceprintRemembered: 'Saved the voiceprint for “{name}”',
      voiceprintRememberFailed: 'Could not save the voiceprint (too little speech or model unavailable)',
      voiceprintRemoved: 'Removed “{name}” from the name book',
      voiceprintTabHint:
        'Voiceprint templates and audition clips stay on this computer and are never uploaded. Deleting a template, a profile, or clearing all voiceprints also deletes the matching clips.',
      voiceprintEmpty:
        'No saved voiceprints yet. Separate and name speakers in a meeting, then click “Listen & remember…” on the Speakers tab.',
      voiceprintProfileMeta: '{n} templates · updated {at}',
      voiceprintTemplateMeta: '{source} · {seconds}s of speech · {at}',
      voiceprintSourceLegacy: 'Legacy single track',
      voiceprintTemplateOrigins: 'From meetings {ids}',
      voiceprintPlaySample: 'Play sample',
      voiceprintStopSample: 'Stop',
      voiceprintNoSample: 'No sample',
      voiceprintNoSampleHint:
        'Templates saved before this upgrade have no audition sample; click “Listen & remember…” again to make a new template with one.',
      voiceprintRename: 'Rename',
      voiceprintSave: 'Save',
      voiceprintDeleteTemplate: 'Delete template',
      voiceprintDeleteProfile: 'Delete profile',
      voiceprintClear: 'Clear all voiceprints',
      voiceprintMerge: 'Merge…',
      voiceprintMergeFrom: 'Merge “{name}” into',
      voiceprintMergeTarget: 'Keep and merge into',
      voiceprintMergeNameLabel: 'Name to keep',
      voiceprintMergeConfirm: 'Merge profiles',
      voiceprintMergeHint:
        'Templates move into the kept profile; close templates from the same source are merged too. This cannot be undone.',
      voiceprintConfirmDeleteTemplate: 'Delete this template? Its audition sample will be deleted too.',
      voiceprintConfirmDeleteProfile:
        'Delete the voiceprint profile “{name}” and all {n} of its templates? The audition samples will be deleted too.',
      voiceprintConfirmClear: 'Clear all voiceprint profiles and audition samples? This cannot be undone.',
      voiceprintManageFailed: 'The action failed. Please try again.',
      voiceprintProfileOption: '{name} ({n} templates)',
      voiceprintChooseTitle: 'Which profile should “{name}” be saved to?',
      voiceprintChooseExisting: 'Save to selected profile',
      voiceprintChooseNew: 'Create “{name}” profile',
      voiceprintRememberAdded: 'Saved the voiceprint for “{name}” (new template)',
      voiceprintRememberUpdated: 'Saved the voiceprint for “{name}” (existing template updated)',
      voiceprintRememberReplaced: 'Saved the voiceprint for “{name}” (template replaced)',
      voiceprintTemplateLimit: '“{name}” already has {n} templates for this track. Choose one to replace, or cancel.',
      voiceprintReplace: 'Replace this one',
      previewVoiceprint: 'Listen & remember…',
      previewVoiceprintHint: 'Open the audition: review the clips, then confirm a merge or a new template',
      voiceprintPreviewTitle: 'Audition voiceprint clips for “{name}”',
      voiceprintPreviewHint:
        'Clips: {count}, about {seconds}s. Only the checked clips will contribute to the voiceprint vector.',
      voiceprintPreviewLoading: 'Extracting clips for audition…',
      voiceprintPreviewSelected: '{count} clips selected, {seconds}s total',
      voiceprintPreviewInclude: 'Include clip {index}',
      voiceprintPreviewTooShort: 'Keep at least {seconds}s of speech. Check more clips to continue.',
      voiceprintPreviewPlanning: 'Working out which templates this would affect…',
      voiceprintPreviewExpired: 'This audition has expired. Press Listen again.',
      voiceprintPreviewStale: 'The voiceprint library just changed. The impact was refreshed; please confirm again.',
      voiceprintPreviewMergeImpact:
        'This will merge into the existing “{name}” template: {old}s accumulated so far, {add}s from this sample; this sample will carry about {share}% of the merged vector (the template’s accumulated seconds will read {total}s). That template’s vector is rewritten in place and cannot be undone.',
      voiceprintPreviewAddedImpact:
        'This will add a new template to “{name}” ({seconds}s). Existing templates are left unchanged.',
      voiceprintPreviewReplaceImpact:
        'This will replace an existing “{name}” template ({old}s) with this {seconds}s sample. The replaced template’s vector cannot be restored.',
      voiceprintPreviewAlsoReplaces: 'The template you chose to replace ({old}s) will also be deleted.',
      voiceprintPreviewConfirmMerge: 'Merge into existing template',
      voiceprintPreviewConfirmAdd: 'Add new template',
      voiceprintPreviewConfirmReplace: 'Replace this template',
      voiceprintPreviewAddInstead: 'Add as a new template only',
      voiceprintPreviewNoNewSlot:
        'This track is at the template limit, so a new slot is not available. Merge into the existing template, or cancel and delete a template in the voiceprint library first.',
      deleteConfirmVoiceprints:
        'Delete the selected {n} meetings? {v} voiceprint templates came from them; deleting voiceprints removes those templates whole, including any merged with other meetings.',
      deleteMeetingsKeepVoiceprints: 'Meetings only (keep voiceprints)',
      deleteMeetingsAndVoiceprints: 'Also delete voiceprints ({v})',
      voiceprintLiveHint: 'Live voiceprint match; confirmed after the meeting',
      playClip: 'Play this caption',
      stopClip: 'Stop playback',
      searchPlaceholder: 'Search transcript…',
      searchNoMatch: 'No match',
      searchPrev: 'Previous',
      searchNext: 'Next',
      searchClear: 'Clear search',
      settings: 'Settings',
      tabModels: 'Models',
      tabMinutes: 'Minutes',
      tabTranslate: 'Translation',
      tabAi: 'AI correction',
      tabSpeakers: 'Speakers',
      tabVoiceprints: 'Voiceprints',
      tabOverlay: 'Overlay',
      tabAudio: 'Audio',
      meetingLanguage: 'Meeting language',
      meetingLanguageAuto: 'Auto (multilingual meeting)',
      streamingPreviewLabel: 'Streaming provisional captions (experimental)',
      streamingPreviewHint:
        'Refresh a provisional transcription in the page and overlay while speaking; translation still waits for the final caption. This loads a second SenseVoice copy and uses one inference thread. Off by default.',
      overlayEnabledLabel: 'Show floating captions',
      overlayEnabledHint:
        'When off, the floating window stays hidden. Recording, transcription, translation and minutes still run.',
      overlayScaleLabel: 'Overlay size',
      overlayDragLabel: 'Draggable (turns off click-through)',
      overlayLinesLabel: 'Overlay lines',
      overlayHint: 'The overlay restarts after a change; drag it by the small bar at the top.',
      close: 'Close',
      modelsTitle: 'Local models',
      modelCore: 'Speech recognition (required)',
      modelDiarization: 'Speaker separation',
      modelSegmentation: 'Re-cut segmentation',
      modelWhisper: 'Whisper refinement',
      installed: 'installed',
      missing: 'missing',
      download: 'Download',
      downloading: 'Downloading',
      translateTargets: 'Translation targets',
      behavior: 'Behavior',
      remoteMeetingLabel: 'Remote meeting (capture system audio)',
      remoteMeetingHint:
        'The computer output is recorded as a separate remote track, transcribed and separated independently from the microphone; headphones recommended. Applies to the next meeting.',
      remoteMeetingOn: 'Remote meeting · two tracks',
      remoteAudioStarting: 'Preparing system audio capture… the first use asks for Audio Recording permission.',
      remoteAudioReady: 'System audio capture is ready',
      remoteAudioUnavailable: 'System audio capture is not available on this OS (macOS 14.2 or later is required).',
      remoteAudioMissing: 'The system audio capture helper is missing or unavailable.',
      remoteAudioFailed:
        'System audio capture is unavailable: {reason}. Check System Settings → Privacy & Security → Audio Recording, then retry.',
      remoteAudioRetry: 'Retry system audio',
      remoteAudioFallback: 'System audio not connected · microphone only',
      audioMic: 'Microphone',
      audioSystem: 'System audio',
      micDeviceLabel: 'Input device',
      micDeviceDefault: 'System default',
      micDeviceFallback: 'Microphone {n}',
      micDeviceHint: 'Applies from the next meeting; a microphone closer to the speakers is better.',
      micProcessingLabel: 'Microphone processing',
      micProcessingClean: 'Clean (no noise suppression)',
      micProcessingRaw: 'Raw (no processing)',
      micProcessingCall: 'Call (everything on)',
      micProcessingHint: 'Clean turns only noise suppression off; Raw applies nothing.',
      refineMax: 'Refine limit (minutes)',
      threadsLabel: 'Whisper threads',
      missingCore: 'Speech recognition model is missing',
      missingCoreHint: 'Download it from Settings (about 232 MB).',
      diarizing: 'Separating speakers…',
      refiningProgress: 'Refining {n}%',
      skipped: 'Not refined: {reason}',
      speaker: 'Speaker {n}',
      segments: '{n} captions',
      translatingPending: 'Translating · {n} left',
      translatingFailed: '{n} translations failed',
      retryTranslate: 'Retry failed',
      retranslate: 'Retranslate',
      retranslateRunning: 'Retranslating {done}/{total}',
      retranslateCancel: 'Cancel',
      retranslateFailed: '{n} retranslations failed',
      retranslateMissing: '{n} lines without a translation',
      retranslateModel: 'Retranslate model',
      retranslateEffort: 'Retranslation reasoning',
      retranslateEffortHint:
        'A finished meeting can afford to be slow: a thinking model gives better results. Default follows the model.',
      retranslateBudget: 'Retranslate batch (tokens)',
      retranslateBudgetHint:
        'Estimated output per request; bigger means more lines at once, and a truncated reply is split and retried.',
      retranslateHint:
        'A newly added language is not backfilled automatically; use Retranslate to cover the whole meeting.',
      retranslateNote: 'Retranslation did not start: {reason}',
      retranslateRecording: 'the meeting is still being recorded',
      retranslateNothing: 'no captions to retranslate',
      retranslateNoTargets: 'pick a translation target first',
      retranslateAlready: 'a retranslation is already running',
      engineOfflineHint:
        'The engine is not running, so models cannot be downloaded. Check engine.log in the plugin folder; for a source-directory install, run pnpm install --prod there first.',
      overlayOn: 'Floating captions on',
      overlayOff: 'Floating captions off',
      engineLabel: 'Engine 127.0.0.1:{port}',
      reasonOff: 'refinement is off',
      reasonNoModel: 'Whisper model not installed',
      reasonTooLong: 'meeting is {minutes} min, over the {max} min limit',
      reasonFailed: 'Whisper failed',
      refineHint: 'Re-recognise and refine the meeting on screen with Whisper; saved meetings work too',
      refineNote: 'Refinement did not start: {reason}',
      refineDone: 'Refined {id}',
      refineDoneCurrent: 'Refined',
      refiningOn: 'Refining {id} {n}%',
      refineAlready: 'a refinement is already running',
      refineRecording: 'the meeting is still being recorded',
      refineNoModel: 'Whisper model is not installed',
      refineNoAudio: 'this meeting has no recording',
      refineNoCaptions: 'no captions to refine',
      refineNoMeeting: 'meeting not found',
      refineFailed: 'refinement failed',
      reasonRecording: 'recording; available after it stops',
      reasonRefining: 'refinement is running',
      reasonDiarizing: 'speaker separation is running',
      reasonRecutting: 'a re-cut is running',
      reasonNoWhisper: 'Whisper model is missing (download it in Settings)',
      reasonNoDiarization: 'speaker model or runtime is missing (download it in Settings)',
      reasonNoSegmentation: 'segmentation model is missing (download it in Settings)',
      reasonNoCaptions: 'no captions yet',
      reasonGenerating: 'minutes are being generated',
      reasonMinutesVerifying: 'minutes are still being verified; copying is unavailable',
      reasonNoMinutes: 'no minutes yet',
      reasonBusy: 'a job is running',
      reasonOffline: 'engine is not running',
      reasonNoCoreModel: 'speech recognition model is missing',
      reasonSelectMeetings: 'select meetings first',
      startBlocked: 'a background job is running; wait for it to finish',
      startFailed: 'could not start the meeting: {reason}',
      deleteFailed: 'could not delete: {reason}',
      micRecoveryTitle: 'Microphone disconnected',
      micRecoveryReconnectingTitle: 'Reconnecting microphone',
      micRecoveryFailedTitle: 'Microphone connection failed',
      micRecoveryBody:
        'Recording continues, but the microphone track is silent while disconnected. The original microphone “{device}” reconnects automatically when it returns.',
      micRecoveryBodyUnknown:
        'Recording continues, but the microphone track is silent while disconnected. Choose the microphone to use.',
      micRecoveringAuto: 'Reconnecting original microphone “{device}”…',
      micRecoveringManual: 'Switching to “{device}”…',
      micRecoveryFailedAuto:
        'Could not reopen the original microphone “{device}” ({reason}). Retrying automatically; you can also choose another microphone.',
      micRecoveryFailedManual:
        'Could not open “{device}” ({reason}). Recording continues and the microphone track stays silent.',
      micRecoveryChoose: 'Choose the microphone to use (this meeting only)',
      micRecoveryNoDevices: 'No microphones are available. A connected microphone appears here.',
      micRecoveryRetry: 'Retry “{device}”',
      micRecoveryCollapse: 'Collapse notice',
      micRecoveryCompactWaiting:
        'Microphone disconnected. Recording continues in silence while waiting for the original microphone “{device}” to return.',
      micRecoveryCompactConnecting: 'Reconnecting microphone “{device}”…',
      micRecoveryShow: 'Choose microphone',
      micRecoveryUnnamed: 'Unnamed microphone',
      dismissNotice: 'Dismiss notification',
    },
    ja: {
      title: '会議',
      meetingTitle: '会議ノート',
      recording: '録音中',
      start: '新しい会議',
      stop: '停止',
      copyTranscript: '文字起こしをコピー',
      copyMinutes: '議事録をコピー',
      refine: '精修',
      transcript: '文字起こし',
      minutes: '議事録',
      refresh: '更新',
      refreshHistory: '一覧を更新',
      loading: '読み込み中…',
      emptyTranscript: '字幕はまだありません。「新しい会議」を押して話してください。',
      engineDown: 'エンジンが起動していません。ページを再読み込みするか、プラグインのログを確認してください。',
      minutesEmpty: '議事録は生成中か、まだありません。チャットで DSH に依頼することもできます。',
      minutesHint:
        'meeting_transcript で会議を読み、原文引用付きの項目を meeting_write_minutes に渡してください。検証後に minutes.md へ書き込まれます。',
      autoMinutes: '自動議事録',
      translateModel: '翻訳モデル',
      translateEffort: '翻訳の思考',
      translateEffortHint: 'オフが最速です。字幕ではオフ推奨、他の段階は明らかに遅くなります。',
      translateContext: '翻訳 / AI の参照文脈',
      translateContextHint: '直前の原文を翻訳と AI 補正の参考として送ります。少し遅くなります。2 件がおすすめです。',
      aiCorrectLabel: 'AI 補正',
      aiCorrectHint:
        '元の字幕を先に表示し、下で選んだ補正モデルが指示に沿って補正します。削除は赤、追加は緑で示し、元の文字も残します。翻訳が有効な場合はそのモデルが同じ呼び出しで補正と翻訳を行います。有効にした後に話した字幕だけが対象です。',
      aiCorrectModel: '補正モデル',
      aiCorrectEffort: '補正の思考',
      aiCorrectEffortHint: 'オフが最速です。字幕ではオフ推奨、他の段階は明らかに遅くなります。',
      aiCorrectPromptLabel: '補正プロンプト',
      aiCorrectPromptHint:
        '会議の背景、人名、用語、整文の指示をモデルに渡します。空欄なら明確な認識エラーのみ補正します。',
      aiCorrectPromptPlaceholder:
        '製品レビューの会議です。参加者：張明、李娜。\n用語：……\n明確な同音異字を直し、人名の表記を統一し、繰り返しのどもりや不要なフィラーは削除して構いません。事実・数字・意図は変えず、確信がなければ原文のままにしてください。',
      contextOff: 'オフ',
      contextLines: '直前 {n} 件',
      minutesLanguage: '議事録の言語',
      minutesPromptLabel: '議事録の追加指示',
      minutesPromptHint: '議事録生成のプロンプトにそのまま追加されます。別名や用語の修正に使えます。',
      minutesPromptPlaceholder:
        '本回はソフトウェア開発/自動化の日報会です。\n以下の参加者と用語の同音誤りはできるだけ補正し、同一人物/同義は一つに統一してください。\n参加者：\n1. 「張工」＝「張さん」；\n2. 「贺工」。\n用語：「車銑複合」、「外円研削」。\nリスト外の名前・用語・同義関係は変更しないでください。',
      generateMinutes: '議事録を生成',
      minutesGenerating: '生成中…',
      minutesFailed: '議事録の生成に失敗しました。後でもう一度お試しください。',
      minutesTimeout: '生成がタイムアウトしました。後でもう一度お試しください（長い会議ほど時間がかかります）。',
      minutesVerified: '引用を検証済み · {n} 件',
      minutesPartial: '一部確認待ち：{n} 件を検証済み、{pending} 件は本文中に注記',
      minutesReview: '確認待ち：{n} 件を本文中に注記',
      minutesUnverified: '未検証：利用できる検証記録がありません',
      minutesStale: '検証が古くなっています：議事録の生成後に文字起こし、話者、または AI 補正が変更されました',
      minutesRepaired: '引用を自動修正：{n} 件',
      minutesVerifying: 'AI 下書き · まだ検証が完了していません。根拠と引用を確認中…',
      minutesVerifyingHint:
        '最初のモデル応答から作った下書きです。確認が終わると検証済みの議事録に自動で置き換わります。',
      renameSpeaker: '名前を変更',
      nameBook: '名前帳',
      nameBookEmpty: '保存された名前はまだありません',
      removeName: '削除',
      speakerPlaceholder: '名前',
      expectedSpeakers: '想定人数',
      expectedHint: '0 は自動。値を入れるとその人数で分けます',
      micExpectedSpeakers: 'マイクの想定人数',
      remoteExpectedSpeakers: 'リモートの想定人数',
      speakerTrackHint:
        '2 本のトラックを別々に分けます。数えるのは実際に話した人だけです。0 は自動、値を入れるとその人数で分けます。',
      micSpeaker: 'マイク側話者 {n}',
      remoteSpeaker: 'リモート話者 {n}',
      sourceMic: 'マイク',
      sourceRemote: 'リモート',
      recognizing: '認識中…',
      autoLanguage: '自動（会議の言語）',
      minutesModel: '議事録モデル',
      minutesEffort: '議事録の思考',
      minutesEffortHint: '既定はモデルに従います。オフは速く安い代わりに品質が下がる場合があります。',
      autoModel: '自動',
      effortAuto: '自動（モデルの既定）',
      effortOff: 'オフ',
      effortLow: '低',
      effortHigh: '高',
      effortMax: '最高',
      showRefined: '精修を表示',
      refinedShort: '精',
      history: '履歴',
      historyEmpty: '保存された会議はまだありません。',
      selectAll: 'すべて選択',
      selectNone: '選択を解除',
      selectMeeting: 'この会議を選択',
      deleteSelected: '選択を削除',
      deleteConfirm: '{n} 件の会議を削除しますか？フォルダは完全に削除されます。',
      confirm: '削除',
      cancel: 'キャンセル',
      viewingHistory: '保存済みの会議を表示中',
      backToCurrent: '現在に戻る',
      badgeMinutes: '議事録',
      badgeMinutesRecut: '再分割版に議事録があります',
      badgeRefined: '精修',
      badgeSpeaker: '話者',
      diarizeNow: '話者を分ける',
      recut: '再分割',
      recutCreate: '再分割を生成',
      recutting: '再分割中…',
      recutDone: '再分割版 {id} を作成しました',
      recutAiMissed:
        '{n} 件の元版 AI 補正は再分割版に自動適用されませんでした（新しい原文がすでに正しいか、文字列が対応しなかったため）。元版には保持されています。',
      recutFailed: '再分割に失敗しました',
      recutNoModel: 'セグメンテーションモデルがありません',
      recutNoEngine: '再分割に必要なコンポーネントが未準備です。設定からダウンロードしてください',
      recutNeedsRestart: 'モデルを追加しました。DSH の再起動後に使えます',
      recutHint:
        '録音全体を切り直して再認識し、元の会議の再分割版に書き込みます。再実行すると上書きされ、元の会議は残ります',
      openOriginal: '元を開く',
      openRecut: '再分割版を開く',
      diarizeAgain: 'もう一度分ける',
      diarizeDelete: '話者を削除',
      diarizeDeleteConfirm: '話者の区別を削除しますか？',
      diarizingProgress: '分離中 {n}%',
      diarizingStage: '分離中 {n}% · {stage}',
      diarizeStageSegmentation: '音声を分析中',
      diarizeStageFeatures: '声紋特徴を準備中',
      diarizeStageEmbedding: '声紋を抽出中',
      diarizeStageClustering: '話者をクラスタリング中',
      diarizeStageReconstruction: '発言区間を整理中',
      diarizeStageDone: '完了',
      diarizeCancelled: '話者の区別をキャンセルしました',
      diarizeTimedOut:
        '話者の区別は長時間進捗がなかったため停止しました。再試行するか、非常に長い録音では DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS を増やしてください。',
      diarizeRejected:
        '分離の信頼度が低いため保存しませんでした。録音を確認して再試行するか、手動で話者を指定してください。',
      diarizeRejectedTrack:
        '{track}トラックの分離の信頼度が低いため、その結果を保存しませんでした。録音を確認して再試行するか、手動で話者を指定してください。',
      diarizeDetailHint:
        '{track}{units} 行中 {assigned} 行を割り当て済み、{unknown} 行が未確定、{mixed} 行が複数話者にまたがっています。',
      diarizeDetailTitle:
        '未確定は、話者が均等に分かれた・声紋でカバーされた音声が少ない・信頼度が低いことが原因です。発言者ラベルを押して手動で指定できます。複数話者にまたがる 1 行はモデルでは分割できないため、再分割してから再度分けることをおすすめします。',
      diarizeCountMismatch:
        '{track}自動分離では {actual} 人と判定されました（想定 {requested} 人）。想定人数は照合用で、強制はしません。',
      diarizeFailed: '話者分離に失敗しました。再試行してください',
      diarizeNoModel: '話者モデルが未導入です',
      speakerUnknown: '未定',
      speakerEmpty: 'まだ話者の区別がありません。会議を停止し、ヘッダーの「話者を分ける」を押してください。',
      speakerAssign: 'この行を',
      speakerMerge: '「{name}」を統合',
      speakerNew: '新規',
      speakerClear: '未定',
      speakerHint: '話者タグをクリックすると、改名・この行の変更・統合ができます',
      voiceprintMatchingLabel: '会中に声紋を自動照合',
      voiceprintMatchingHint:
        '会議中、新しく確定した字幕を保存済みの声紋と非同期に照合します。一致した既知の話者は仮の名前で表示され、会議後の話者分離結果が優先されます。',
      voiceprintSaved: '声紋の記録あり',
      voiceprintSavedHint: 'この話者の声紋テンプレートがこの音声トラックに保存されています',
      matchVoiceprints: '声紋を照合',
      matchVoiceprintsHint: '保存済みの声紋で、この会議の区別済み話者を照合',
      voiceprintMatchDone: '{matched}/{total} 人の話者を照合しました',
      voiceprintMatchFailed: '声紋の照合に失敗しました',
      voiceprintNoProfiles: '保存済みの声紋がありません',
      reasonNeedSpeakers: '先に話者を分けてください',
      voiceprintRemembered: '「{name}」の声紋を保存しました',
      voiceprintRememberFailed: '声紋を保存できませんでした（発言が短いか、モデルがありません）',
      voiceprintRemoved: '「{name}」を名前帳から削除しました',
      voiceprintTabHint:
        '声紋テンプレートと試聴用クリップはこのパソコンだけに保存され、アップロードされません。テンプレートやプロフィールの削除、声紋の全消去では対応するクリップも削除されます。',
      voiceprintEmpty:
        '保存された声紋はまだありません。会議で話者を区別して名前を付け、「話者」タブの「試聴して記憶…」を押してください。',
      voiceprintProfileMeta: 'テンプレート {n} 件 · 更新 {at}',
      voiceprintTemplateMeta: '{source} · 有効音声 {seconds} 秒 · {at}',
      voiceprintSourceLegacy: '旧シングルトラック',
      voiceprintTemplateOrigins: '会議 {ids} より',
      voiceprintPlaySample: '試聴',
      voiceprintStopSample: '停止',
      voiceprintNoSample: '試聴クリップなし',
      voiceprintNoSampleHint:
        'アップグレード前のテンプレートには試聴クリップがありません。「試聴して記憶…」をもう一度押すと、試聴付きの新しいテンプレートを作れます。',
      voiceprintRename: '名前を変更',
      voiceprintSave: '保存',
      voiceprintDeleteTemplate: 'テンプレートを削除',
      voiceprintDeleteProfile: 'プロフィールを削除',
      voiceprintClear: '声紋をすべて消去',
      voiceprintMerge: '統合…',
      voiceprintMergeFrom: '「{name}」を次へ統合',
      voiceprintMergeTarget: '保持して統合する先',
      voiceprintMergeNameLabel: '保持する名前',
      voiceprintMergeConfirm: 'プロフィールを統合',
      voiceprintMergeHint:
        'テンプレートは保持するプロフィールに統合され、同系統でよく似たテンプレートはさらにまとめられます。この操作は元に戻せません。',
      voiceprintConfirmDeleteTemplate: 'このテンプレートを削除しますか？試聴クリップも削除されます。',
      voiceprintConfirmDeleteProfile:
        '「{name}」の声紋プロフィールと全 {n} 件のテンプレートを削除しますか？試聴クリップも削除されます。',
      voiceprintConfirmClear: 'すべての声紋プロフィールと試聴クリップを消去しますか？この操作は元に戻せません。',
      voiceprintManageFailed: '操作に失敗しました。もう一度お試しください',
      voiceprintProfileOption: '{name}（テンプレート {n} 件）',
      voiceprintChooseTitle: '「{name}」の声紋をどのプロフィールに保存しますか？',
      voiceprintChooseExisting: '選択したプロフィールに保存',
      voiceprintChooseNew: '「{name}」のプロフィールを新規作成',
      voiceprintRememberAdded: '「{name}」の声紋を保存しました（テンプレートを追加）',
      voiceprintRememberUpdated: '「{name}」の声紋を保存しました（既存テンプレートを更新）',
      voiceprintRememberReplaced: '「{name}」の声紋を保存しました（テンプレートを置換）',
      voiceprintTemplateLimit:
        '「{name}」にはこのトラックのテンプレートがすでに {n} 件あります。置き換えるものを 1 つ選ぶか、キャンセルしてください。',
      voiceprintReplace: 'これと置き換える',
      previewVoiceprint: '試聴して記憶…',
      previewVoiceprintHint: '試聴パネルを開き、クリップを確認してから統合か新規テンプレートを確定します',
      voiceprintPreviewTitle: '「{name}」の声紋クリップを試聴',
      voiceprintPreviewHint: '全 {count} 件、約 {seconds} 秒。チェックしたクリップだけが声紋ベクトルに使われます。',
      voiceprintPreviewLoading: '試聴用クリップを準備しています…',
      voiceprintPreviewSelected: '{count} 件選択中、合計 {seconds} 秒',
      voiceprintPreviewInclude: '{index} 番目のクリップを含める',
      voiceprintPreviewTooShort: '少なくとも {seconds} 秒の音声が必要です。クリップを追加でチェックしてください。',
      voiceprintPreviewPlanning: '影響するテンプレートを計算しています…',
      voiceprintPreviewExpired: 'この試聴は期限切れです。「試聴」をもう一度押してください。',
      voiceprintPreviewStale: '声紋ライブラリが更新されました。影響を再計算したので、もう一度確認してください。',
      voiceprintPreviewMergeImpact:
        '「{name}」の既存テンプレートに統合します：既存の累計 {old} 秒、今回のサンプル {add} 秒。今回分は統合後のベクトルの約 {share}% を占めます（統合後の累計は {total} 秒として記録されます）。既存テンプレートのベクトルは上書きされ、元に戻せません。',
      voiceprintPreviewAddedImpact:
        '「{name}」に新しいテンプレートを追加します（今回 {seconds} 秒）。既存テンプレートは変更されません。',
      voiceprintPreviewReplaceImpact:
        '「{name}」の既存テンプレート（{old} 秒）を今回の {seconds} 秒のサンプルで置き換えます。置き換えたテンプレートのベクトルは復元できません。',
      voiceprintPreviewAlsoReplaces: '置き換え先に選んだ既存テンプレート（{old} 秒）も削除されます。',
      voiceprintPreviewConfirmMerge: '既存テンプレートに統合する',
      voiceprintPreviewConfirmAdd: '新しいテンプレートを追加する',
      voiceprintPreviewConfirmReplace: 'このテンプレートを置き換える',
      voiceprintPreviewAddInstead: '新しいテンプレートだけを追加',
      voiceprintPreviewNoNewSlot:
        'このトラックはテンプレートの上限に達しているため、新しい枠は追加できません。既存テンプレートに統合するか、キャンセルして声紋ライブラリでテンプレートを削除してください。',
      deleteConfirmVoiceprints:
        '選択した {n} 件の会議を削除しますか？うち {v} 件の声紋テンプレートはこれらの会議から作成されています。声紋も削除すると、他の会議と統合したものを含めテンプレートを丸ごと削除します。',
      deleteMeetingsKeepVoiceprints: '会議のみ削除（声紋は保持）',
      deleteMeetingsAndVoiceprints: '声紋も削除（{v}）',
      voiceprintLiveHint: '会中の声紋照合（会議後に確定）',
      playClip: 'この行を再生',
      stopClip: '再生を止める',
      searchPlaceholder: '文字起こしを検索…',
      searchNoMatch: '該当なし',
      searchPrev: '前へ',
      searchNext: '次へ',
      searchClear: '検索をクリア',
      settings: '設定',
      tabModels: 'モデル',
      tabMinutes: '議事録',
      tabTranslate: '翻訳',
      tabAi: 'AI 補正',
      tabSpeakers: '話者',
      tabVoiceprints: '声紋',
      tabOverlay: 'オーバーレイ',
      tabAudio: '音声',
      meetingLanguage: '会議の言語',
      meetingLanguageAuto: '自動（多言語会議）',
      streamingPreviewLabel: 'ストリーミングの暫定字幕（実験的）',
      streamingPreviewHint:
        '発話中にページとオーバーレイへ暫定テキストを更新表示します。翻訳は確定字幕を待ちます。有効にすると SenseVoice をもう 1 つ読み込み、推論スレッドを 1 本使用します。既定はオフです。',
      overlayEnabledLabel: 'フローティング字幕を表示',
      overlayEnabledHint:
        'オフにするとオーバーレイは表示されません。録音・文字起こし・翻訳・議事録はそのまま動作します。',
      overlayScaleLabel: 'オーバーレイの大きさ',
      overlayDragLabel: 'ドラッグ可（クリックスルー解除）',
      overlayLinesLabel: '表示行数',
      overlayHint: '変更するとオーバーレイが再起動します。上部の細いバーをつかんで移動します。',
      close: '閉じる',
      modelsTitle: 'ローカルモデル',
      modelCore: '音声認識（必須）',
      modelDiarization: '話者分離',
      modelSegmentation: '再分割セグメンテーション',
      modelWhisper: 'Whisper 精修',
      installed: '導入済み',
      missing: '未導入',
      download: 'ダウンロード',
      downloading: 'ダウンロード中',
      translateTargets: '翻訳先',
      behavior: '動作',
      remoteMeetingLabel: 'リモート会議（システム音声を取得）',
      remoteMeetingHint:
        'PC の出力音声をリモート用トラックとして別に録音し、マイクとは別々に文字起こし・話者分離します。ヘッドホン推奨。次回の会議から有効です。',
      remoteMeetingOn: 'リモート会議 · 2 トラック',
      remoteAudioStarting: 'システム音声の取得を準備中… 初回は「音声の録音」の許可が必要です。',
      remoteAudioReady: 'システム音声の取得準備完了',
      remoteAudioUnavailable: 'この OS ではシステム音声を取得できません（macOS 14.2 以降が必要です）。',
      remoteAudioMissing: 'システム音声の取得コンポーネントが見つからないか利用できません。',
      remoteAudioFailed:
        'システム音声を取得できません：{reason}。「システム設定 → プライバシーとセキュリティ → 音声の録音」を確認して再試行してください。',
      remoteAudioRetry: 'システム音声を再試行',
      remoteAudioFallback: 'システム音声未接続 · 今回はマイクのみ',
      audioMic: 'マイク',
      audioSystem: 'システム音声',
      micDeviceLabel: '入力デバイス',
      micDeviceDefault: 'システム既定',
      micDeviceFallback: 'マイク {n}',
      micDeviceHint: '次の会議から有効。話者に近いデバイスを選んでください。',
      micProcessingLabel: 'マイク処理',
      micProcessingClean: 'クリーン（ノイズ抑制なし）',
      micProcessingRaw: '原音（処理なし）',
      micProcessingCall: '通話（すべて有効）',
      micProcessingHint: 'クリーンはノイズ抑制のみオフ、原音はすべての処理を切ります。',
      refineMax: '精修の上限（分）',
      threadsLabel: 'Whisper スレッド',
      missingCore: '音声認識モデルがありません',
      missingCoreHint: '設定ページからダウンロードしてください（約 232 MB）。',
      diarizing: '話者を分離中…',
      refiningProgress: '精修中 {n}%',
      skipped: '精修なし：{reason}',
      speaker: '話者 {n}',
      segments: '{n} 件',
      translatingPending: '翻訳を補完中 · 残り {n} 件',
      translatingFailed: '翻訳に失敗 {n} 件',
      retryTranslate: '失敗を再試行',
      retranslate: '再翻訳',
      retranslateRunning: '再翻訳中 {done}/{total}',
      retranslateCancel: '中止',
      retranslateFailed: '再翻訳に失敗 {n} 件',
      retranslateMissing: '未翻訳 {n} 行',
      retranslateModel: '再翻訳モデル',
      retranslateEffort: '再翻訳の思考',
      retranslateEffortHint:
        '会議後の再翻訳は時間をかけられます。思考モデルにすると品質が上がります。既定はモデル準拠。',
      retranslateBudget: '再翻訳バッチ（tokens）',
      retranslateBudgetHint:
        '1 リクエストの推定出力上限。大きいほど一度に多く翻訳します。切り捨てられた場合は自動で分割して再試行します。',
      retranslateHint: '後から追加した言語は自動補完されません。「再翻訳」で会議全体を補ってください。',
      retranslateNote: '再翻訳を開始できませんでした：{reason}',
      retranslateRecording: '会議中です。終了後に実行できます',
      retranslateNothing: '再翻訳できる字幕がありません',
      retranslateNoTargets: '先に設定で翻訳先を選んでください',
      retranslateAlready: '再翻訳が実行中です',
      engineOfflineHint:
        'エンジンが起動していないためダウンロードできません。プラグインの engine.log を確認してください。ソースディレクトリから入れた場合は、そこで pnpm install --prod を実行してください。',
      overlayOn: 'フローティング字幕オン',
      overlayOff: 'フローティング字幕オフ',
      engineLabel: 'エンジン 127.0.0.1:{port}',
      reasonOff: '精修がオフです',
      reasonNoModel: 'Whisper モデルが未導入です',
      reasonTooLong: '会議が {minutes} 分で上限 {max} 分を超えています',
      reasonFailed: 'Whisper の実行に失敗しました',
      refineHint: 'Whisper で画面上の会議を再認識して精修します。保存済みの会議にも使えます',
      refineNote: '精修を開始できません：{reason}',
      refineDone: '{id} を精修しました',
      refineDoneCurrent: '精修しました',
      refiningOn: '{id} を精修中 {n}%',
      refineAlready: '精修タスクが実行中です',
      refineRecording: '会議中です。終了後に精修できます',
      refineNoModel: 'Whisper モデルが未導入です',
      refineNoAudio: 'この会議には利用できる録音がありません',
      refineNoCaptions: '精修する字幕がありません',
      refineNoMeeting: '会議が見つかりません',
      refineFailed: '精修に失敗しました',
      reasonRecording: '録音中。終了後に使えます',
      reasonRefining: '精修中です',
      reasonDiarizing: '話者分離中です',
      reasonRecutting: '再分割中です',
      reasonNoWhisper: 'Whisper モデルがありません（設定からダウンロード）',
      reasonNoDiarization: '話者モデルまたはランタイムがありません（設定からダウンロード）',
      reasonNoSegmentation: 'セグメンテーションモデルがありません（設定からダウンロード）',
      reasonNoCaptions: '字幕はまだありません',
      reasonGenerating: '議事録を生成中です',
      reasonMinutesVerifying: '議事録を確認中です。コピーはまだできません',
      reasonNoMinutes: '議事録はまだありません',
      reasonBusy: 'タスクが実行中です',
      reasonOffline: 'エンジンが起動していません',
      reasonNoCoreModel: '音声認識モデルがありません',
      reasonSelectMeetings: '先に会議を選択してください',
      startBlocked: 'バックグラウンドタスクの完了後に開始できます',
      startFailed: '会議を開始できません：{reason}',
      deleteFailed: '削除できません：{reason}',
      micRecoveryTitle: 'マイクが切断されました',
      micRecoveryReconnectingTitle: 'マイクを再接続中',
      micRecoveryFailedTitle: 'マイクに接続できません',
      micRecoveryBody:
        '会議の録音は続行中で、切断中のマイクトラックは無音です。元のマイク「{device}」が戻ると自動的に再接続します。',
      micRecoveryBodyUnknown:
        '会議の録音は続行中で、切断中のマイクトラックは無音です。使用するマイクを選択してください。',
      micRecoveringAuto: '元のマイク「{device}」に再接続中…',
      micRecoveringManual: '「{device}」に切り替え中…',
      micRecoveryFailedAuto:
        '元のマイク「{device}」を開き直せません（{reason}）。自動的に再試行します。別のマイクも選択できます。',
      micRecoveryFailedManual: '「{device}」を開けません（{reason}）。録音は続行中で、その間は無音です。',
      micRecoveryChoose: '使用するマイクを選択（この会議のみ）',
      micRecoveryNoDevices: '利用できるマイクがありません。接続するとここに表示されます。',
      micRecoveryRetry: '「{device}」を再試行',
      micRecoveryCollapse: '通知を折りたたむ',
      micRecoveryCompactWaiting:
        'マイクが切断されました。録音は続行中で無音です。元のマイク「{device}」が戻ると自動的に再接続します。',
      micRecoveryCompactConnecting: 'マイク「{device}」に再接続中…',
      micRecoveryShow: 'マイクを選択',
      micRecoveryUnnamed: '名前のないマイク',
      dismissNotice: '通知を閉じる',
    },
  }
  var fallback = key => key
  var tr = props => (props && typeof props.t === 'function' ? props.t : fallback)

  // src/client/initial-settings.js
  var initialClientSettings = () => ({
    autoMinutes: DEFAULT_SETTINGS.autoMinutes,
    refineMaxMinutes: DEFAULT_SETTINGS.refineMaxMinutes,
    translateTo: [...DEFAULT_SETTINGS.translateTo],
    overlayEnabled: DEFAULT_SETTINGS.overlayEnabled,
  })

  // src/client/text-view.js
  function createTextView({
    h,
    LANGS: LANGS2,
    LANG_TAGS: LANG_TAGS2,
    domKey: domKey2,
    stripAnchors: stripAnchors2,
    ACCENT,
    TRANSLATION_COLOR,
  }) {
    const skippedReason = (t, skipped) => {
      if (!skipped) return ''
      if (skipped.code === 'off') return t('reasonOff')
      if (skipped.code === 'no-model') return t('reasonNoModel')
      if (skipped.code === 'too-long') return t('reasonTooLong', { minutes: skipped.minutes, max: skipped.max })
      return t('reasonFailed')
    }
    const translationLines = caption => {
      const map = caption.translations || {}
      const order = LANGS2.map(lang => lang.code)
      return Object.keys(map)
        .sort((a, b) => order.indexOf(a) - order.indexOf(b))
        .map(lang =>
          h(
            'div',
            {
              key: domKey2('t', lang),
              style: { fontSize: 12.5, color: TRANSLATION_COLOR, marginTop: 1 },
            },
            h('span', { style: { fontWeight: 600, marginRight: 4 } }, LANG_TAGS2[lang] || lang),
            map[lang],
          ),
        )
    }
    const highlightMatches = (text, query) => {
      const value = String(text || '')
      if (!query) return value
      const lower = value.toLowerCase()
      const parts = []
      let last = 0
      let at = lower.indexOf(query)
      let key = 0
      while (at >= 0) {
        if (at > last) parts.push(value.slice(last, at))
        parts.push(
          h(
            'mark',
            {
              key: domKey2('m', key++),
              style: { background: 'rgba(250,204,21,.38)', color: 'inherit', borderRadius: 3, padding: '0 1px' },
            },
            value.slice(at, at + query.length),
          ),
        )
        last = at + query.length
        at = lower.indexOf(query, last)
      }
      if (parts.length === 0) return value
      if (last < value.length) parts.push(value.slice(last))
      return parts
    }
    const renderCaptionText = (caption, query) => {
      const spans = caption?.ai?.diff
      if (!Array.isArray(spans) || spans.length === 0) return highlightMatches(displayText(caption), query)
      const out = []
      for (let index = 0; index < spans.length; index++) {
        const span = spans[index]
        const text = typeof span?.text === 'string' ? span.text : ''
        if (!text) continue
        const content = span.op === 'del' ? text : query ? highlightMatches(text, query) : text
        if (span.op === 'del') {
          out.push(
            h(
              'span',
              {
                key: domKey2('d', index),
                style: {
                  color: '#f87171',
                  background: 'rgba(248,113,113,.12)',
                  textDecoration: 'line-through',
                },
              },
              content,
            ),
          )
        } else if (span.op === 'ins') {
          out.push(
            h(
              'span',
              {
                key: domKey2('d', index),
                style: { color: '#86efac', background: 'rgba(134,239,172,.14)', fontWeight: 600 },
              },
              content,
            ),
          )
        } else {
          out.push(h('span', { key: domKey2('d', index) }, content))
        }
      }
      return out.length > 0 ? out : displayText(caption)
    }
    const inline = (text, onJump) => {
      text = stripAnchors2(text)
      const parts = []
      const pattern = /\[([^\]]+)\]\(#([^)]+)\)|〔([^〕]+)〕/g
      let last = 0
      let match
      let index = 0
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) parts.push(text.slice(last, match.index))
        if (match[1] !== void 0) {
          const label = match[1]
          const target = match[2]
          parts.push(
            h(
              'button',
              {
                key: domKey2('a', index++),
                type: 'button',
                onClick: () => onJump(target),
                style: {
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  color: ACCENT,
                  font: 'inherit',
                  textDecoration: 'underline',
                  textUnderlineOffset: 2,
                },
              },
              label,
            ),
          )
        } else {
          parts.push(
            h(
              'span',
              {
                key: domKey2('a', index++),
                style: {
                  color: 'inherit',
                  background: 'rgba(245,158,11,.14)',
                  border: '1px solid rgba(217,119,6,.30)',
                  borderRadius: 4,
                  padding: '0 3px',
                  fontSize: '0.92em',
                },
              },
              match[0],
            ),
          )
        }
        last = pattern.lastIndex
      }
      if (last < text.length) parts.push(text.slice(last))
      return parts.length ? parts : text
    }
    const renderMarkdown = (markdown, onJump) => {
      const lines = markdown.split('\n')
      const out = []
      let key = 0
      let table = null
      const flushTable = () => {
        if (!table) return
        const rows = table.filter(row => !/^\|[\s:|-]+\|$/.test(row))
        out.push(
          h(
            'div',
            { key: key++, style: { margin: '6px 0 12px' } },
            rows.map((row, index) => {
              const cells = row
                .replace(/^\||\|$/g, '')
                .split('|')
                .map(cell => cell.trim())
              return h(
                'div',
                {
                  key: index,
                  style: {
                    display: 'grid',
                    gridTemplateColumns: `repeat(${cells.length}, minmax(0,1fr))`,
                    gap: 10,
                    padding: '5px 8px',
                    borderBottom: '1px solid rgba(127,127,127,.14)',
                    fontWeight: index === 0 ? 600 : 400,
                    fontSize: 13,
                  },
                },
                cells.map((cell, cellIndex) => h('span', { key: cellIndex }, inline(cell, onJump))),
              )
            }),
          ),
        )
        table = null
      }
      for (const raw of lines) {
        const line = stripAnchors2(raw).replace(/^\s+/, '').trimEnd()
        if (line.startsWith('|')) {
          table = table || []
          table.push(line.trim())
          continue
        }
        flushTable()
        if (!line.trim()) {
          out.push(h('div', { key: key++, style: { height: 6 } }))
          continue
        }
        if (line.startsWith('# '))
          out.push(
            h(
              'div',
              { key: key++, style: { fontSize: 19, fontWeight: 700, margin: '4px 0 10px' } },
              inline(line.slice(2), onJump),
            ),
          )
        else if (line.startsWith('## '))
          out.push(
            h(
              'div',
              { key: key++, style: { fontSize: 15, fontWeight: 600, margin: '14px 0 6px' } },
              inline(line.slice(3), onJump),
            ),
          )
        else if (line.startsWith('### '))
          out.push(
            h(
              'div',
              { key: key++, style: { fontSize: 14, fontWeight: 600, margin: '10px 0 4px' } },
              inline(line.slice(4), onJump),
            ),
          )
        else if (line.startsWith('> '))
          out.push(
            h(
              'div',
              {
                key: key++,
                style: {
                  opacity: 0.65,
                  fontSize: 12,
                  margin: '2px 0 10px',
                  paddingLeft: 10,
                  borderLeft: '2px solid rgba(127,127,127,.4)',
                },
              },
              inline(line.slice(2), onJump),
            ),
          )
        else if (line.startsWith('- '))
          out.push(
            h(
              'div',
              { key: key++, style: { display: 'flex', gap: 8, margin: '3px 0' } },
              h('span', { style: { opacity: 0.5 } }, '•'),
              h('span', null, inline(line.slice(2), onJump)),
            ),
          )
        else if (line.startsWith('---'))
          out.push(h('div', { key: key++, style: { borderTop: '1px solid rgba(127,127,127,.25)', margin: '14px 0' } }))
        else out.push(h('div', { key: key++, style: { margin: '4px 0' } }, inline(line, onJump)))
      }
      flushTable()
      return out
    }
    return { skippedReason, translationLines, highlightMatches, renderCaptionText, renderMarkdown }
  }

  // src/client/capture-worklet.js
  var CAPTURE_WORKLET_SOURCE = `
// Two raw source channels on one AudioContext clock. The microphone
// passes through untouched; the remote queue is held briefly and then
// consumed at exactly the microphone's sample rate. No sum or limiter
// happens here: only the compatibility mix is derived in the engine.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.remote = []
    this.remoteOffset = 0
    this.remoteCount = 0
    this.mixing = false
    // The page stamps each microphone attachment with a new epoch. Frames keep
    // flowing while no input is connected so an outage becomes real silence on
    // the shared timeline and the main thread can tell a new source is audible.
    this.epoch = 0
    // Frames here are at the AudioContext rate, not always 16 kHz.
    // Keep the documented one-second cap and ~50 ms prebuffer at
    // whatever rate the graph actually runs at.
    const rate = Number(options && options.processorOptions && options.processorOptions.sampleRate) || 16000
    this.maxRemote = Math.max(1, Math.round(rate))
    this.prebuffer = Math.max(1, Math.round(rate * 0.05))
    this.port.onmessage = event => {
      const incoming = event.data
      if (!incoming) return
      if (incoming.type === 'micEpoch') {
        const epoch = Number(incoming.epoch)
        if (Number.isFinite(epoch)) this.epoch = epoch
        return
      }
      let float
      if (incoming.pcmFloat) {
        float = incoming.pcmFloat instanceof Float32Array
          ? incoming.pcmFloat
          : new Float32Array(incoming.pcmFloat)
      } else if (incoming.pcm) {
        const pcm = new Int16Array(incoming.pcm)
        float = new Float32Array(pcm.length)
        for (let i = 0; i < pcm.length; i++) float[i] = pcm[i] / 32768
      } else {
        return
      }
      const queued = this.remoteCount - this.remoteOffset
      // Recovery beats keeping a stale backlog. If one slow batch
      // overflows the real-time queue, discard the oldest queued
      // audio down to the prebuffer, then append the new chunk. This
      // keeps accepting live audio; a gap accumulator would instead
      // never catch up with a steady producer. Lost samples are
      // reported, and the remote track may shift by that amount.
      if (queued + float.length > this.maxRemote) {
        // Keep the queue near the prebuffer after adding the new
        // chunk, so an overflow also sheds its accumulated latency.
        const target = Math.max(0, Math.min(this.prebuffer - float.length, this.maxRemote - float.length))
        const dropped = this.dropOldest(queued - target)
        if (dropped > 0) this.port.postMessage({ type: 'dropped', samples: dropped })
      }
      this.remote.push(float)
      this.remoteCount += float.length
    }
  }
  dropOldest(count) {
    let dropped = 0
    while (count > 0 && this.remote.length > 0) {
      const front = this.remote[0]
      const available = front.length - this.remoteOffset
      if (available <= count) {
        this.remote.shift()
        this.remoteOffset = 0
        this.remoteCount -= front.length
        count -= available
        dropped += available
      } else {
        this.remoteOffset += count
        dropped += count
        count = 0
      }
    }
    return dropped
  }
  takeRemote() {
    while (this.remote.length > 0) {
      const chunk = this.remote[0]
      if (this.remoteOffset < chunk.length) return chunk[this.remoteOffset++]
      this.remote.shift()
      this.remoteOffset = 0
      this.remoteCount -= chunk.length
    }
    return 0
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    const micInput = Boolean(channel && channel.length > 0)
    const frames = micInput ? channel.length : 128
    const mic = new Float32Array(frames)
    if (micInput) mic.set(channel)
    const remote = new Float32Array(frames)
    if (!this.mixing && this.remoteCount - this.remoteOffset >= this.prebuffer) this.mixing = true
    if (this.mixing) {
      for (let i = 0; i < remote.length; i++) remote[i] = this.takeRemote()
    }
    this.port.postMessage({ mic, remote, epoch: this.epoch, micInput }, [mic.buffer, remote.buffer])
    return true
  }
}
registerProcessor('dsh-meeting-capture', CaptureProcessor)
`

  // src/client/mic-recovery.js
  var MIC_RECOVERY_IDLE = Object.freeze({
    phase: 'idle',
    device: null,
    pending: null,
    choice: null,
    mode: null,
    error: null,
    attempt: 0,
    promptOpen: false,
  })
  var SYNTHETIC_MIC_IDS = /* @__PURE__ */ new Set(['default', 'communications'])
  function isPhysicalMicDeviceId(deviceId) {
    return typeof deviceId === 'string' && deviceId.length > 0 && !SYNTHETIC_MIC_IDS.has(deviceId.toLowerCase())
  }
  function normalizeMicLabel(label) {
    return String(label || '')
      .trim()
      .replace(/^(?:default|communications)\s*[-–—:]\s*/i, '')
      .trim()
  }
  function findPhysicalMicrophone(inputs, current) {
    const list = Array.isArray(inputs) ? inputs : []
    const physical = list.filter(item => item && item.kind === 'audioinput' && isPhysicalMicDeviceId(item.deviceId))
    if (physical.length === 0) return null
    const identity = current || {}
    const byGroup = groupId => {
      if (!groupId) return null
      const matches = physical.filter(item => item.groupId === groupId)
      return matches.length > 0 ? matches[0] : null
    }
    const directGroup = byGroup(identity.groupId)
    if (directGroup) return directGroup
    const defaultEntry = list.find(item => item && item.kind === 'audioinput' && item.deviceId === 'default')
    const defaultGroup = defaultEntry ? byGroup(defaultEntry.groupId) : null
    if (defaultGroup) return defaultGroup
    const labels = new Set([identity.label, defaultEntry && defaultEntry.label].map(normalizeMicLabel).filter(Boolean))
    for (const label of labels) {
      const matches = physical.filter(item => normalizeMicLabel(item.label) === label)
      if (matches.length === 1) return matches[0]
    }
    return null
  }
  function normalizeDevice(device) {
    return {
      deviceId: device && typeof device.deviceId === 'string' ? device.deviceId : '',
      label: device && typeof device.label === 'string' ? device.label : '',
    }
  }
  function isMicRecoveryActive(state) {
    return state.phase === 'waiting' || state.phase === 'connecting'
  }
  function capturingMic(device) {
    return { ...MIC_RECOVERY_IDLE, phase: 'capturing', device: normalizeDevice(device) }
  }
  function micRecoveryReducer(state, action) {
    switch (action.type) {
      case 'start':
        return capturingMic(action.device)
      case 'stop':
        return state.phase === 'idle' ? state : MIC_RECOVERY_IDLE
      case 'lost':
        if (state.phase !== 'capturing') return state
        return {
          ...state,
          phase: 'waiting',
          pending: null,
          choice: null,
          mode: null,
          error: null,
          promptOpen: true,
        }
      case 'dismissPrompt':
        if (!isMicRecoveryActive(state) || !state.promptOpen) return state
        return { ...state, promptOpen: false }
      case 'openPrompt':
        if (!isMicRecoveryActive(state) || state.promptOpen) return state
        return { ...state, promptOpen: true }
      case 'requestAuto':
        if (state.phase !== 'waiting' || state.choice || !isPhysicalMicDeviceId(state.device.deviceId)) return state
        return {
          ...state,
          phase: 'connecting',
          pending: state.device,
          mode: 'auto',
          error: null,
          attempt: state.attempt + 1,
        }
      case 'requestManual': {
        if (!isMicRecoveryActive(state)) return state
        const next = normalizeDevice(action.device)
        if (!isPhysicalMicDeviceId(next.deviceId)) return state
        return {
          ...state,
          phase: 'connecting',
          pending: next,
          choice: next,
          mode: 'manual',
          error: null,
          attempt: state.attempt + 1,
          promptOpen: true,
        }
      }
      case 'attemptFailed':
        if (state.phase !== 'connecting' || action.attempt !== state.attempt) return state
        return {
          ...state,
          phase: 'waiting',
          pending: null,
          error: typeof action.error === 'string' && action.error ? action.error : 'Error',
        }
      case 'attemptSucceeded':
        if (state.phase !== 'connecting' || action.attempt !== state.attempt) return state
        return {
          ...state,
          phase: 'capturing',
          device: normalizeDevice(action.device ?? state.pending),
          pending: null,
          choice: null,
          mode: null,
          error: null,
          promptOpen: false,
        }
      default:
        return state
    }
  }
  function micErrorName(error) {
    return error && typeof error.name === 'string' && error.name ? error.name : 'Error'
  }

  // src/client/notice-policy.js
  var NOTICE_TTL = {
    progress: 0,
    success: 5e3,
    info: 8e3,
    warning: 12e3,
    error: 0,
    confirm: 0,
  }
  var noticeSignature = notice => String(notice.signature ?? `${notice.tone}:${notice.text}`)
  var noticeTtl = notice => {
    if (typeof notice.ttl === 'number') return notice.ttl
    return NOTICE_TTL[notice.tone] ?? 0
  }
  var noticeExpired = (notice, at, now) => {
    const ttl = noticeTtl(notice)
    return ttl > 0 && now - at >= ttl
  }

  // src/client/resampler.js
  var RESAMPLE_TAPS = 96
  var RESAMPLE_PHASES = 256
  var RESAMPLE_PASS = 0.92
  function resampleTable(ratio) {
    const cutoff = ratio > 1 ? (0.5 * RESAMPLE_PASS) / ratio : 0.5 * RESAMPLE_PASS
    const table = new Float32Array(RESAMPLE_PHASES * RESAMPLE_TAPS)
    const half = RESAMPLE_TAPS / 2
    for (let phase = 0; phase < RESAMPLE_PHASES; phase++) {
      const row = phase * RESAMPLE_TAPS
      let sum = 0
      for (let tap = 0; tap < RESAMPLE_TAPS; tap++) {
        const u = tap - half + 1 - phase / RESAMPLE_PHASES
        const x = 2 * cutoff * u
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
        const n = (tap + 0.5) / RESAMPLE_TAPS
        const window2 = 0.42 - 0.5 * Math.cos(2 * Math.PI * n) + 0.08 * Math.cos(4 * Math.PI * n)
        const value = sinc * window2
        table[row + tap] = value
        sum += value
      }
      for (let tap = 0; tap < RESAMPLE_TAPS; tap++) table[row + tap] /= sum
    }
    return table
  }
  function createResampler(rateIn, rateOut = 16e3) {
    const ratio = rateIn / rateOut
    const table = resampleTable(ratio)
    const half = RESAMPLE_TAPS / 2
    const history = { data: new Float32Array(half), start: -half }
    let read = 0
    return {
      /** @param {Float32Array} input @returns {Float32Array} */
      push(input) {
        const merged = new Float32Array(history.data.length + input.length)
        merged.set(history.data)
        merged.set(input, history.data.length)
        history.data = merged
        const out = new Float32Array(Math.ceil(input.length / ratio) + 2)
        let count = 0
        for (;;) {
          const base = Math.floor(read)
          if (base + half - history.start >= history.data.length) break
          const phase = Math.min(RESAMPLE_PHASES - 1, Math.round((read - base) * RESAMPLE_PHASES))
          const row = phase * RESAMPLE_TAPS
          const from = base - half + 1 - history.start
          let sum = 0
          for (let tap = 0; tap < RESAMPLE_TAPS; tap++) sum += history.data[from + tap] * table[row + tap]
          out[count++] = sum
          read += ratio
        }
        const keep = Math.floor(read) - half + 1
        if (keep - history.start > 4096) {
          history.data = history.data.slice(keep - history.start)
          history.start = keep
        }
        return out.subarray(0, count)
      },
    }
  }

  // src/client/caption-cache.js
  var fullCaptionsStale = (previous, next) =>
    ['diarizationRev', 'refineRev', 'speakerNamesRev'].some(key => (previous?.[key] ?? 0) !== (next?.[key] ?? 0))

  // src/client/speakers.js
  var sourceOfCaption = caption =>
    caption && (caption.source === 'mic' || caption.source === 'remote') ? caption.source : null
  var speakerKeyOf = caption => {
    if (!caption || caption.speaker == null) return null
    const source = sourceOfCaption(caption)
    return `${source ? `${source}:` : ''}${caption.speaker}`
  }
  var parseSpeakerRef = key => {
    const text = String(key)
    const at = text.indexOf(':')
    if (at < 0) return { source: null, speaker: Number(text) }
    const source = text.slice(0, at)
    return {
      source: source === 'mic' || source === 'remote' ? source : null,
      speaker: Number(text.slice(at + 1)),
    }
  }
  var autoSpeakerLabel = (t, source, n) =>
    source === 'mic' ? t('micSpeaker', { n }) : source === 'remote' ? t('remoteSpeaker', { n }) : t('speaker', { n })
  var captionSpeakerLabel = (t, caption) =>
    caption.speakerName ||
    (caption.speaker == null ? caption.voiceMatch?.name : null) ||
    autoSpeakerLabel(t, sourceOfCaption(caption), caption.speaker)
  var speakerRefLabel = (t, key, name) => {
    if (name) return name
    const parsed = parseSpeakerRef(key)
    return autoSpeakerLabel(t, parsed.source, parsed.speaker)
  }
  var hasVoiceprintFor = (profiles, name, source) => {
    const target = String(name ?? '')
      .trim()
      .toLocaleLowerCase()
    if (!target) return false
    const profile = (profiles ?? []).find(
      item =>
        String(item?.name ?? '')
          .trim()
          .toLocaleLowerCase() === target,
    )
    if (!profile) return false
    const track = source === 'mic' || source === 'remote' ? source : 'legacy'
    return (profile.templates ?? []).some(template => template?.source === track)
  }

  // src/client.js
  window.__ModuleLoader__.load({
    id: 'dsh-meeting-plugin',
    factory(require2) {
      const React = require2('react')
      const h = React.createElement
      const PORT = DEFAULT_ENGINE_PORT
      const HTTP_ORIGIN = `http://${ENGINE_HOST}:${PORT}`
      const WS_ORIGIN = `ws://${ENGINE_HOST}:${PORT}`
      const NS = 'meeting'
      const buttonStyle = {
        height: 28,
        padding: '0 12px',
        borderRadius: 8,
        cursor: 'pointer',
        fontSize: 12.5,
        border: '1px solid rgba(127,127,127,.3)',
        background: 'transparent',
        color: 'inherit',
      }
      const selectStyle = {
        height: 26,
        borderRadius: 7,
        fontSize: 12,
        colorScheme: 'dark',
        background: 'rgba(255,255,255,.06)',
        color: '#f2f3f5',
        border: '1px solid rgba(255,255,255,.22)',
      }
      const optionStyle = { background: '#1e222c', color: '#f2f3f5' }
      const smallButtonStyle = { height: 22, padding: '0 8px', borderRadius: 7, fontSize: 11 }
      const ACCENT = 'var(--dsw-alias-accent, #4c6fff)'
      const SUPPORTS_COLOR_MIX =
        typeof CSS !== 'undefined' &&
        typeof CSS.supports === 'function' &&
        CSS.supports('color', 'color-mix(in srgb, red 50%, blue)')
      const TRANSLATION_COLOR = SUPPORTS_COLOR_MIX
        ? 'color-mix(in srgb, var(--dsw-alias-link, #4176e6) 80%, var(--dsw-alias-label-primary, #0f1115))'
        : 'var(--dsw-alias-link, #4176e6)'
      const { skippedReason, translationLines, renderCaptionText, renderMarkdown } = createTextView({
        h,
        LANGS,
        LANG_TAGS,
        domKey,
        stripAnchors,
        ACCENT,
        TRANSLATION_COLOR,
      })
      const memo = component => (React.memo ? React.memo(component) : component)
      const {
        getJson,
        postAction,
        postJson,
        postControl,
        request: engineRequest,
        getToken: getEngineToken,
      } = createEngineApi()
      function useNoticeLifecycle(entries, onScreenId) {
        const [hidden, setHidden] = React.useState({})
        const [, tick] = React.useState(0)
        const seen = React.useRef(null)
        const present = React.useRef(null)
        if (!seen.current) seen.current = /* @__PURE__ */ new Map()
        if (!present.current) present.current = /* @__PURE__ */ new Set()
        const now = Date.now()
        const visible = []
        const current = /* @__PURE__ */ new Set()
        let expiring = false
        for (const entry of entries) {
          if (entry.meetingId && entry.meetingId !== onScreenId) continue
          current.add(entry.key)
          const signature = noticeSignature(entry)
          const previous = seen.current.get(entry.key)
          if (!previous || previous.signature !== signature) seen.current.set(entry.key, { signature, at: now })
          const at = seen.current.get(entry.key).at
          if (hidden[entry.key] === signature) continue
          if (noticeExpired(entry, at, now)) continue
          if (noticeTtl(entry) > 0) expiring = true
          visible.push(entry)
        }
        for (const key of present.current) if (!current.has(key)) seen.current.delete(key)
        present.current = current
        React.useEffect(() => {
          if (!expiring) return void 0
          const id = setInterval(() => tick(value => value + 1), 500)
          return () => clearInterval(id)
        }, [expiring])
        const dismiss = React.useCallback(entry => {
          const signature = noticeSignature(entry)
          setHidden(previous => ({ ...previous, [entry.key]: signature }))
        }, [])
        return { notices: visible, dismiss }
      }
      const meetingKeyOf = dir => {
        if (!dir) return null
        const parts = String(dir).split(/[\\/]/).filter(Boolean)
        const last = parts[parts.length - 1]
        return last === 'recut' && parts.length > 1 ? `${parts[parts.length - 2]}/recut` : last
      }
      let noticeSerial = 0
      const eventNotice = (key, text, tone, options = {}) => ({
        key,
        text,
        tone,
        meetingId: options.meetingId ?? null,
        signature: `e${++noticeSerial}`,
        title: options.title,
        actions: options.actions,
        ttl: options.ttl,
      })
      const engineStore = {
        state: { status: 'offline', captions: [], count: 0 },
        listeners: /* @__PURE__ */ new Set(),
        started: false,
        closed: false,
        inFlight: false,
        timer: null,
        refreshTimer: null,
        reconnectTimer: null,
        socket: null,
        session: 0,
        snapshot: '',
        fullDir: null,
        fullCaptions: [],
      }
      const engineNotify = () => {
        for (const listener of engineStore.listeners) {
          try {
            listener(engineStore.state)
          } catch {}
        }
      }
      const mergeCaptions = (fresh, full) => {
        if (!Array.isArray(full) || full.length === 0) return fresh
        if (!Array.isArray(fresh) || fresh.length === 0) return full
        const merged = new Map(full.map(caption => [caption.id, caption]))
        for (const caption of fresh) merged.set(caption.id, caption)
        return [...merged.values()]
      }
      const engineFetch = async () => {
        if (engineStore.inFlight) return
        engineStore.inFlight = true
        try {
          const response = await engineRequest('/state', {
            cache: 'no-store',
            // A hung request must not latch `inFlight` forever and stop the poll.
            signal: AbortSignal.timeout(4e3),
          })
          if (!response.ok) return
          const value = await response.json()
          if (fullCaptionsStale(engineStore.state, value)) {
            engineStore.fullDir = null
            engineStore.fullCaptions = []
          }
          if (engineStore.fullDir && value.dir !== engineStore.fullDir) {
            engineStore.fullDir = null
            engineStore.fullCaptions = []
          }
          if (engineStore.state.status === 'recording' && value.status !== 'recording') {
            engineStore.fullDir = null
            engineStore.fullCaptions = []
          }
          const recorded = value.countTotal ?? value.count ?? 0
          const missing = value.dir && recorded > (value.captions || []).length
          if (missing && value.dir !== engineStore.fullDir) {
            const id = String(value.dir).split(/[\\/]/).pop()
            try {
              const detail = await (
                await engineRequest(`/meetings/${encodeURIComponent(id)}`, {
                  cache: 'no-store',
                })
              ).json()
              if (Array.isArray(detail.captions)) {
                engineStore.fullDir = value.dir
                engineStore.fullCaptions = detail.captions
              }
            } catch {}
          }
          if (engineStore.fullDir === value.dir && engineStore.fullCaptions.length > 0) {
            value.captions = mergeCaptions(value.captions, engineStore.fullCaptions)
          }
          const snapshot = JSON.stringify(value)
          if (snapshot === engineStore.snapshot) return
          engineStore.snapshot = snapshot
          engineStore.state = value
        } catch {
          if (engineStore.state.status !== 'offline') {
            engineStore.snapshot = ''
            engineStore.state = { status: 'offline', captions: [], count: 0 }
          }
        } finally {
          engineStore.inFlight = false
        }
        engineNotify()
      }
      const engineRefreshSoon = () => {
        if (engineStore.refreshTimer) return
        engineStore.refreshTimer = setTimeout(() => {
          engineStore.refreshTimer = null
          void engineFetch()
        }, 250)
      }
      const engineConnect = () => {
        if (engineStore.closed) return
        const SocketImpl = globalThis.WebSocket
        if (!SocketImpl) return
        const session = engineStore.session
        void getEngineToken()
          .then(token => {
            if (engineStore.closed || engineStore.session !== session) return
            let socket
            try {
              socket = new SocketImpl(`${WS_ORIGIN}/ingest?token=${encodeURIComponent(token)}`)
            } catch {
              engineStore.reconnectTimer = setTimeout(engineConnect, 2e3)
              return
            }
            engineStore.socket = socket
            socket.addEventListener('message', event => {
              try {
                const message = JSON.parse(String(event.data))
                if (
                  message &&
                  (message.type === 'caption' ||
                    message.type === 'partial' ||
                    message.type === 'status' ||
                    message.type === 'translations' ||
                    message.type === 'ai' ||
                    message.type === 'minutes' ||
                    message.type === 'speakers' ||
                    message.type === 'voiceprints' ||
                    message.type === 'diarization' ||
                    message.type === 'retranslate')
                ) {
                  engineRefreshSoon()
                }
              } catch {}
            })
            socket.addEventListener('error', () => {
              try {
                socket.close()
              } catch {}
            })
            socket.addEventListener('close', () => {
              if (engineStore.socket === socket) engineStore.socket = null
              if (!engineStore.closed && engineStore.session === session) {
                engineStore.reconnectTimer = setTimeout(engineConnect, 2e3)
              }
            })
          })
          .catch(() => {
            if (!engineStore.closed && engineStore.session === session) {
              engineStore.reconnectTimer = setTimeout(engineConnect, 2e3)
            }
          })
      }
      const engineStart = () => {
        if (engineStore.started) return
        engineStore.started = true
        engineStore.closed = false
        engineStore.session += 1
        void engineFetch()
        engineStore.timer = setInterval(() => void engineFetch(), 5e3)
        engineConnect()
      }
      const engineStop = () => {
        engineStore.started = false
        engineStore.closed = true
        engineStore.session += 1
        if (engineStore.timer) clearInterval(engineStore.timer)
        engineStore.timer = null
        if (engineStore.refreshTimer) clearTimeout(engineStore.refreshTimer)
        engineStore.refreshTimer = null
        if (engineStore.reconnectTimer) clearTimeout(engineStore.reconnectTimer)
        engineStore.reconnectTimer = null
        try {
          engineStore.socket && engineStore.socket.close()
        } catch {}
        engineStore.socket = null
      }
      const engineSubscribe = listener => {
        engineStore.listeners.add(listener)
        engineStart()
        listener(engineStore.state)
        return () => {
          engineStore.listeners.delete(listener)
          if (engineStore.listeners.size === 0) engineStop()
        }
      }
      function useEngineState() {
        const [state, setState] = React.useState(engineStore.state)
        React.useEffect(() => engineSubscribe(setState), [])
        return state
      }
      function control(action) {
        void postControl(`/${action}`)
      }
      const MIC_MODES = {
        clean: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
        raw: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        call: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      }
      const micConstraints = (mode, deviceId) => ({
        audio: {
          channelCount: 1,
          sampleRate: { ideal: 48e3 },
          ...(MIC_MODES[mode] ?? MIC_MODES.clean),
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        },
      })
      const openMicrophone = async (mode, deviceId, allowFallback = true) => {
        try {
          return await navigator.mediaDevices.getUserMedia(micConstraints(mode, deviceId))
        } catch (error) {
          const gone = error && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')
          if (!allowFallback || !deviceId || !gone) throw error
          console.warn('[dsh-meeting] the saved microphone is unavailable, using the system default')
          return navigator.mediaDevices.getUserMedia(micConstraints(mode, ''))
        }
      }
      const micRecovery = {
        state: MIC_RECOVERY_IDLE,
        listeners: /* @__PURE__ */ new Set(),
        controller: null,
        dispatch(action) {
          const next = micRecoveryReducer(micRecovery.state, action)
          if (next === micRecovery.state) return next
          micRecovery.state = next
          for (const listener of micRecovery.listeners) {
            try {
              listener(next)
            } catch {}
          }
          return next
        },
        subscribe(listener) {
          micRecovery.listeners.add(listener)
          listener(micRecovery.state)
          return () => micRecovery.listeners.delete(listener)
        },
        choose(device) {
          const controller = micRecovery.controller
          return controller ? controller.choose(device) : Promise.resolve(false)
        },
        dismissPrompt() {
          micRecovery.dispatch({ type: 'dismissPrompt' })
        },
        openPrompt() {
          micRecovery.dispatch({ type: 'openPrompt' })
        },
      }
      function useMicrophone(recording) {
        React.useEffect(() => {
          if (!recording) return void 0
          let stream = null
          let activeTrack = null
          let source = null
          let pendingAttach = null
          let micEpoch = 0
          let acceptingFrames = false
          let micMode = 'clean'
          let audio = null
          let node = null
          let gain = null
          let socket = null
          let disposed = false
          let reconnectTimer = null
          let statsTimer = null
          const queue = []
          let queued = 0
          let carry = new Int16Array(0)
          let tracked = false
          let channels = 1
          let sentSamples = 0
          let droppedSamples = 0
          let reconnects = 0
          let keepAlive = null
          let keepAliveGain = null
          let micLabel = ''
          let peak = 0
          let remotePeak = 0
          let remoteDropped = 0
          let lastDropStatsAt = 0
          let detachAudio = null
          const remoteAudioState = engineStore.state.remoteAudio
          const remoteReady =
            remoteAudioState == null ? Boolean(engineStore.state.remoteAudioPort) : remoteAudioState.status === 'ready'
          const remotePort =
            engineStore.state.remoteMeeting === true && remoteReady ? engineStore.state.remoteAudioPort : null
          let remoteSocket = null
          let remoteTimer = null
          let probeTimer = null
          let deviceCheckTimer = null
          let autoFailures = 0
          const MAX_QUEUED = 16e3 * 20
          const FLUSH_SAMPLES = 640
          const MIC_CONFIRM_TIMEOUT_MS = 2e3
          const DEVICE_DEBOUNCE_MS = 250
          const AUTO_POLL_MS = 1500
          const AUTO_RETRY_BASE_MS = 500
          const AUTO_RETRY_MAX_MS = 8e3
          const maxQueuedValues = () => MAX_QUEUED * channels
          const flushValues = () => FLUSH_SAMPLES * channels
          const flush = () => {
            if (!socket || socket.readyState !== 1) return
            while (queue.length > 0) {
              const chunk = queue.shift()
              queued -= chunk.length
              try {
                socket.send(chunk.buffer)
                sentSamples += chunk.length / channels
              } catch {
                return
              }
            }
          }
          const sendStats = () => {
            if (!socket || socket.readyState !== 1 || !audio) return
            const payload = {
              type: 'stats',
              sent: sentSamples / 16e3,
              dropped: droppedSamples / 16e3,
              reconnects,
              queued: queued / channels / 16e3,
              state: audio.state,
              hidden: document.hidden,
              focused: document.hasFocus(),
              // What the capture actually costs, so a silent quality problem is
              // visible in the engine log instead of only in the WAV: the device and
              // the graph rate, plus the loudest sample since the last frame.
              mic: micLabel,
              rate: audio.sampleRate,
              peak,
              remotePeak,
              remoteDropped,
            }
            peak = 0
            remotePeak = 0
            try {
              socket.send(JSON.stringify(payload))
            } catch {}
          }
          const reportDrop = () => {
            const now = Date.now()
            if (now - lastDropStatsAt < 500) return
            lastDropStatsAt = now
            sendStats()
          }
          const enqueue = pcm => {
            queue.push(pcm)
            queued += pcm.length
            let lost = false
            while (queued > maxQueuedValues() && queue.length > 1) {
              const dropped = queue.shift()
              queued -= dropped.length
              droppedSamples += dropped.length / channels
              lost = true
            }
            flush()
            if (lost) reportDrop()
          }
          const stopStream = value => {
            try {
              if (value) value.getTracks().forEach(track => track.stop())
            } catch {}
          }
          const clearProbeTimer = () => {
            if (probeTimer) clearTimeout(probeTimer)
            probeTimer = null
          }
          const readMicIdentity = track => {
            let settings = {}
            try {
              settings = track.getSettings() || {}
            } catch {}
            return {
              deviceId: typeof settings.deviceId === 'string' ? settings.deviceId : '',
              groupId: typeof settings.groupId === 'string' ? settings.groupId : '',
              label: track.label || '',
            }
          }
          const pinDefaultMicrophone = async (mode, inputStream, inputTrack, identity) => {
            if (isPhysicalMicDeviceId(identity.deviceId)) {
              return { stream: inputStream, track: inputTrack, deviceId: identity.deviceId, label: identity.label }
            }
            let inputs = []
            try {
              inputs = await navigator.mediaDevices.enumerateDevices()
            } catch {}
            if (disposed) {
              return { stream: inputStream, track: inputTrack, deviceId: '', label: identity.label }
            }
            const candidate = findPhysicalMicrophone(inputs, { groupId: identity.groupId, label: identity.label })
            if (!candidate) {
              console.warn(
                '[dsh-meeting] could not identify the physical microphone behind the system default; automatic recovery is disabled for this meeting',
              )
              return { stream: inputStream, track: inputTrack, deviceId: '', label: identity.label }
            }
            let pinnedStream = null
            try {
              pinnedStream = await openMicrophone(mode, candidate.deviceId, false)
              if (disposed) {
                stopStream(pinnedStream)
                return { stream: inputStream, track: inputTrack, deviceId: '', label: identity.label }
              }
              const pinnedTrack = pinnedStream.getAudioTracks()[0]
              if (!pinnedTrack || pinnedTrack.readyState !== 'live') {
                const error = new Error('the pinned microphone track is not live')
                error.name = 'NotReadableError'
                throw error
              }
              const pinnedIdentity = readMicIdentity(pinnedTrack)
              if (
                (pinnedIdentity.deviceId && !isPhysicalMicDeviceId(pinnedIdentity.deviceId)) ||
                (pinnedIdentity.deviceId && pinnedIdentity.deviceId !== candidate.deviceId)
              ) {
                const error = new Error('the microphone could not be pinned to physical hardware')
                error.name = 'DeviceMismatch'
                throw error
              }
              stopStream(inputStream)
              return {
                stream: pinnedStream,
                track: pinnedTrack,
                deviceId: isPhysicalMicDeviceId(pinnedIdentity.deviceId) ? pinnedIdentity.deviceId : candidate.deviceId,
                label: pinnedTrack.label || candidate.label || identity.label,
              }
            } catch (error) {
              if (pinnedStream) stopStream(pinnedStream)
              if (!disposed) {
                console.warn(
                  '[dsh-meeting] could not pin the system-default microphone; automatic recovery is disabled for this meeting:',
                  error,
                )
              }
              return { stream: inputStream, track: inputTrack, deviceId: '', label: identity.label }
            }
          }
          const cancelPendingAttach = () => {
            const pending = pendingAttach
            if (!pending) return
            pendingAttach = null
            clearTimeout(pending.timer)
            try {
              pending.source.disconnect()
            } catch {}
            stopStream(pending.stream)
            const error = new Error('microphone attachment superseded')
            error.name = 'AbortError'
            pending.reject(error)
          }
          const installMicrophone = (nextStream, attempt) => {
            if (!tracked) {
              const nextSource2 = audio.createMediaStreamSource(nextStream)
              nextSource2.connect(node)
              acceptingFrames = true
              return Promise.resolve(nextSource2)
            }
            const epoch = ++micEpoch
            const nextSource = audio.createMediaStreamSource(nextStream)
            return new Promise((resolve, reject) => {
              const pending = {
                attempt,
                source: nextSource,
                stream: nextStream,
                epoch,
                resolve,
                reject,
                timer: null,
              }
              pending.timer = setTimeout(() => {
                if (pendingAttach !== pending) return
                pendingAttach = null
                try {
                  nextSource.disconnect()
                } catch {}
                const error = new Error('the microphone produced no input frames')
                error.name = 'MicInputTimeout'
                reject(error)
              }, MIC_CONFIRM_TIMEOUT_MS)
              pendingAttach = pending
              node.port.postMessage({ type: 'micEpoch', epoch })
              nextSource.connect(node)
            })
          }
          const scheduleProbe = delay => {
            clearProbeTimer()
            if (disposed) return
            probeTimer = setTimeout(() => {
              probeTimer = null
              void probeRecovery()
            }, delay)
          }
          const scheduleAutoRetry = () => {
            const state = micRecovery.state
            if (disposed || state.phase !== 'waiting' || state.choice) return
            const delay = Math.min(AUTO_RETRY_MAX_MS, AUTO_RETRY_BASE_MS * 2 ** Math.min(autoFailures, 5))
            autoFailures += 1
            scheduleProbe(delay)
          }
          const handleTrackEnded = lostTrack => {
            if (disposed || !lostTrack || lostTrack !== activeTrack) return
            if (source) {
              try {
                source.disconnect()
              } catch {}
            }
            source = null
            activeTrack = null
            stopStream(stream)
            stream = null
            micLabel = ''
            micRecovery.dispatch({ type: 'lost' })
            if (micRecovery.state.phase === 'waiting') {
              autoFailures = 0
              scheduleProbe(0)
            }
          }
          const attemptMicrophone = async (target, mode) => {
            const before = micRecovery.state
            const action = mode === 'manual' ? { type: 'requestManual', device: target } : { type: 'requestAuto' }
            const next = micRecovery.dispatch(action)
            if (next === before || next.phase !== 'connecting') return false
            cancelPendingAttach()
            clearProbeTimer()
            const attempt = next.attempt
            let nextStream = null
            let nextSource = null
            let installed = false
            try {
              nextStream = await openMicrophone(micMode, target.deviceId, false)
              if (disposed || micRecovery.state.phase !== 'connecting' || micRecovery.state.attempt !== attempt) {
                stopStream(nextStream)
                return false
              }
              const nextTrack = nextStream.getAudioTracks()[0]
              if (!nextTrack || nextTrack.readyState !== 'live') {
                const error = new Error('the reopened microphone track is not live')
                error.name = 'NotReadableError'
                throw error
              }
              const reportedId = readMicIdentity(nextTrack).deviceId
              if (
                reportedId &&
                (!isPhysicalMicDeviceId(reportedId) || (target.deviceId && reportedId !== target.deviceId))
              ) {
                const error = new Error('the reopened microphone is a different device')
                error.name = 'DeviceMismatch'
                throw error
              }
              const resolved = {
                deviceId: reportedId || target.deviceId,
                label: nextTrack.label || target.label || '',
              }
              nextSource = await installMicrophone(nextStream, attempt)
              if (disposed || micRecovery.state.phase !== 'connecting' || micRecovery.state.attempt !== attempt) {
                try {
                  nextSource.disconnect()
                } catch {}
                stopStream(nextStream)
                return false
              }
              installed = true
              stream = nextStream
              activeTrack = nextTrack
              source = nextSource
              micLabel = resolved.label
              nextTrack.addEventListener('ended', () => handleTrackEnded(nextTrack))
              micRecovery.dispatch({ type: 'attemptSucceeded', attempt, device: resolved })
              autoFailures = 0
              if (nextTrack.readyState === 'ended') handleTrackEnded(nextTrack)
              return true
            } catch (error) {
              if (!installed) {
                if (nextSource) {
                  try {
                    nextSource.disconnect()
                  } catch {}
                }
                if (nextStream) stopStream(nextStream)
              }
              if (disposed) return false
              if (micRecovery.state.phase === 'connecting' && micRecovery.state.attempt === attempt) {
                console.warn('[dsh-meeting] microphone recovery failed:', error)
                micRecovery.dispatch({ type: 'attemptFailed', attempt, error: micErrorName(error) })
                if (mode === 'auto') scheduleAutoRetry()
              }
              return false
            }
          }
          const probeRecovery = async () => {
            if (disposed) return
            const state = micRecovery.state
            if (
              state.phase !== 'waiting' ||
              state.choice ||
              !state.device ||
              !isPhysicalMicDeviceId(state.device.deviceId)
            )
              return
            clearProbeTimer()
            let inputs = []
            try {
              inputs = await navigator.mediaDevices.enumerateDevices()
            } catch {}
            if (disposed) return
            const current = micRecovery.state
            if (current.phase !== 'waiting' || current.choice) return
            if (!current.device || current.device.deviceId !== state.device.deviceId) return
            const present = inputs.some(item => item.kind === 'audioinput' && item.deviceId === state.device.deviceId)
            if (!present) {
              scheduleProbe(AUTO_POLL_MS)
              return
            }
            await attemptMicrophone(state.device, 'auto')
          }
          const onDeviceChange = () => {
            if (disposed) return
            if (activeTrack && activeTrack.readyState === 'ended') handleTrackEnded(activeTrack)
            const state = micRecovery.state
            if (state.phase !== 'waiting' || state.choice) return
            if (deviceCheckTimer) clearTimeout(deviceCheckTimer)
            deviceCheckTimer = setTimeout(() => {
              deviceCheckTimer = null
              void probeRecovery()
            }, DEVICE_DEBOUNCE_MS)
          }
          const connect = async () => {
            if (disposed) return
            const token = await getEngineToken()
            if (disposed) return
            const trackQuery = tracked ? `?tracks=${channels === 2 ? 'mic,remote' : 'mic'}` : ''
            const separator = trackQuery ? '&' : '?'
            const ws = new WebSocket(`${WS_ORIGIN}/ingest${trackQuery}${separator}token=${encodeURIComponent(token)}`)
            socket = ws
            ws.onopen = () => flush()
            ws.onerror = () => {
              try {
                ws.close()
              } catch {}
            }
            ws.onclose = () => {
              if (socket === ws) socket = null
              if (disposed) return
              reconnects += 1
              reconnectTimer = setTimeout(() => void connect(), 1500)
            }
          }
          const startFallback = async () => {
            audio = new AudioContext({ sampleRate: 16e3 })
            const resumeAudio = () => {
              if (audio && audio.state === 'suspended') void audio.resume()
            }
            document.addEventListener('visibilitychange', resumeAudio)
            audio.addEventListener('statechange', resumeAudio)
            detachAudio = () => {
              document.removeEventListener('visibilitychange', resumeAudio)
              audio.removeEventListener('statechange', resumeAudio)
            }
            resumeAudio()
            tracked = Boolean(audio.audioWorklet)
            channels = tracked && remotePort ? 2 : 1
            void connect()
            const micResampler = audio.sampleRate === 16e3 ? null : createResampler(audio.sampleRate)
            const remoteResampler = audio.sampleRate === 16e3 ? null : createResampler(audio.sampleRate)
            const remoteUpsampler = audio.sampleRate === 16e3 ? null : createResampler(16e3, audio.sampleRate)
            const toPcm = (float32, resampler, which) => {
              const float = resampler ? resampler.push(float32) : float32
              if (!float || float.length === 0) return new Int16Array(0)
              const pcm = new Int16Array(float.length)
              let loudest = 0
              for (let i = 0; i < float.length; i++) {
                const value = Math.max(-1, Math.min(1, float[i] || 0))
                pcm[i] = Math.round(value * 32767)
                const level = value < 0 ? -value : value
                if (level > loudest) loudest = level
              }
              if (which === 'remote') {
                if (loudest > remotePeak) remotePeak = loudest
              } else if (loudest > peak) {
                peak = loudest
              }
              return pcm
            }
            const pushFrame = (micPcm, remotePcm) => {
              const frames = Math.max(micPcm ? micPcm.length : 0, remotePcm ? remotePcm.length : 0)
              if (frames === 0) return
              let pcm
              if (channels === 1) {
                pcm = micPcm && micPcm.length === frames ? micPcm : new Int16Array(frames)
              } else {
                pcm = new Int16Array(frames * channels)
                for (let i = 0; i < frames; i++) {
                  pcm[i * channels] = micPcm && i < micPcm.length ? micPcm[i] : 0
                  pcm[i * channels + 1] = remotePcm && i < remotePcm.length ? remotePcm[i] : 0
                }
              }
              const merged = new Int16Array(carry.length + pcm.length)
              merged.set(carry)
              merged.set(pcm, carry.length)
              let offset = 0
              while (merged.length - offset >= flushValues()) {
                enqueue(merged.slice(offset, offset + flushValues()))
                offset += flushValues()
              }
              carry = merged.slice(offset)
            }
            if (audio.audioWorklet) {
              const code = CAPTURE_WORKLET_SOURCE
              const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }))
              await audio.audioWorklet.addModule(url)
              URL.revokeObjectURL(url)
              node = new AudioWorkletNode(audio, 'dsh-meeting-capture', {
                numberOfInputs: 1,
                numberOfOutputs: 1,
                outputChannelCount: [1],
                processorOptions: { sampleRate: audio.sampleRate },
              })
              node.port.onmessage = event => {
                const message = event.data
                if (!message) return
                if (message.type === 'dropped') {
                  remoteDropped += Math.round(((Number(message.samples) || 0) * 16e3) / audio.sampleRate)
                  reportDrop()
                  return
                }
                if (!message.mic) return
                if (message.micInput) {
                  const pending = pendingAttach
                  if (pending && message.epoch === pending.epoch) {
                    pendingAttach = null
                    clearTimeout(pending.timer)
                    acceptingFrames = true
                    pending.resolve(pending.source)
                  }
                }
                if (!acceptingFrames) return
                pushFrame(
                  toPcm(message.mic, micResampler, 'mic'),
                  channels === 2 && message.remote ? toPcm(message.remote, remoteResampler, 'remote') : null,
                )
              }
            } else {
              node = audio.createScriptProcessor(4096, 1, 1)
              node.onaudioprocess = event => {
                if (!acceptingFrames) return
                pushFrame(toPcm(event.inputBuffer.getChannelData(0), micResampler, 'mic'), null)
              }
            }
            if (remotePort) {
              const remoteStillReady = () => {
                const current = engineStore.state
                if (current.remoteAudioPort !== remotePort) return false
                return !current.remoteAudio || current.remoteAudio.status === 'ready'
              }
              const connectRemote = () => {
                if (disposed) return
                if (!remoteStillReady()) {
                  remoteTimer = setTimeout(connectRemote, 1500)
                  return
                }
                let ws
                try {
                  const token = engineStore.state.remoteAudioToken || ''
                  ws = new WebSocket(
                    `ws://${ENGINE_HOST}:${remotePort}/audio${token ? `?token=${encodeURIComponent(token)}` : ''}`,
                  )
                } catch {
                  remoteTimer = setTimeout(connectRemote, 1500)
                  return
                }
                remoteSocket = ws
                ws.binaryType = 'arraybuffer'
                ws.onmessage = event => {
                  if (!node || !event.data || !event.data.byteLength) return
                  try {
                    const pcm = new Int16Array(event.data)
                    let float = new Float32Array(pcm.length)
                    for (let i = 0; i < pcm.length; i++) float[i] = pcm[i] / 32768
                    if (remoteUpsampler) float = remoteUpsampler.push(float)
                    if (float.length > 0) node.port.postMessage({ pcmFloat: float }, [float.buffer])
                  } catch {}
                }
                ws.onerror = () => {
                  try {
                    ws.close()
                  } catch {}
                }
                ws.onclose = () => {
                  if (remoteSocket === ws) remoteSocket = null
                  if (!disposed) remoteTimer = setTimeout(connectRemote, 1500)
                }
              }
              connectRemote()
            }
            statsTimer = setInterval(sendStats, 5e3)
            gain = audio.createGain()
            gain.gain.value = 0
            node.connect(gain)
            gain.connect(audio.destination)
            keepAlive = audio.createOscillator()
            keepAlive.frequency.value = 20
            keepAliveGain = audio.createGain()
            keepAliveGain.gain.value = 1e-4
            keepAlive.connect(keepAliveGain)
            keepAliveGain.connect(audio.destination)
            keepAlive.start()
            if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
              navigator.mediaDevices.addEventListener('devicechange', onDeviceChange)
            }
          }
          const controller = {
            choose: device => {
              if (disposed || !isMicRecoveryActive(micRecovery.state)) return Promise.resolve(false)
              return attemptMicrophone(device, 'manual')
            },
          }
          micRecovery.controller = controller
          const start = async () => {
            const { micProcessing, micDeviceId } = engineStore.state
            micMode = micProcessing
            const requestedId = isPhysicalMicDeviceId(micDeviceId) ? micDeviceId : ''
            const initialStream = await openMicrophone(micMode, requestedId)
            if (disposed) {
              stopStream(initialStream)
              return
            }
            const initialTrack = initialStream.getAudioTracks()[0]
            if (!initialTrack || initialTrack.readyState !== 'live') {
              stopStream(initialStream)
              const error = new Error('microphone track is not live')
              error.name = 'NotReadableError'
              throw error
            }
            const pinned = await pinDefaultMicrophone(
              micMode,
              initialStream,
              initialTrack,
              readMicIdentity(initialTrack),
            )
            const firstStream = pinned.stream
            const firstTrack = pinned.track
            micLabel = pinned.label || firstTrack.label || ''
            if (disposed) {
              stopStream(firstStream)
              return
            }
            await startFallback()
            const firstSource = await installMicrophone(firstStream, null)
            if (disposed) {
              try {
                firstSource.disconnect()
              } catch {}
              stopStream(firstStream)
              return
            }
            stream = firstStream
            activeTrack = firstTrack
            source = firstSource
            firstTrack.addEventListener('ended', () => handleTrackEnded(firstTrack))
            micRecovery.dispatch({
              type: 'start',
              device: {
                deviceId: isPhysicalMicDeviceId(pinned.deviceId) ? pinned.deviceId : '',
                label: pinned.label || firstTrack.label || '',
              },
            })
            if (firstTrack.readyState === 'ended') handleTrackEnded(firstTrack)
          }
          start().catch(error => {
            console.error('[dsh-meeting] microphone unavailable:', error)
            micRecovery.dispatch({ type: 'stop' })
          })
          return () => {
            disposed = true
            cancelPendingAttach()
            micRecovery.dispatch({ type: 'stop' })
            if (micRecovery.controller === controller) micRecovery.controller = null
            if (detachAudio) detachAudio()
            if (reconnectTimer) clearTimeout(reconnectTimer)
            if (statsTimer) clearInterval(statsTimer)
            clearProbeTimer()
            if (deviceCheckTimer) clearTimeout(deviceCheckTimer)
            if (navigator.mediaDevices && navigator.mediaDevices.removeEventListener) {
              navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange)
            }
            try {
              remoteSocket && remoteSocket.close()
            } catch {}
            if (remoteTimer) clearTimeout(remoteTimer)
            try {
              keepAlive && keepAlive.stop()
            } catch {}
            try {
              keepAlive && keepAlive.disconnect()
            } catch {}
            try {
              keepAliveGain && keepAliveGain.disconnect()
            } catch {}
            try {
              node && node.disconnect()
            } catch {}
            try {
              gain && gain.disconnect()
            } catch {}
            try {
              source && source.disconnect()
            } catch {}
            try {
              stream && stream.getTracks().forEach(track => track.stop())
            } catch {}
            try {
              socket && socket.close()
            } catch {}
            try {
              audio && audio.close()
            } catch {}
          }
        }, [recording])
      }
      function MicrophoneKeeper() {
        const state = useEngineState()
        useMicrophone(state.status === 'recording')
        return null
      }
      function useMicRecoveryUi() {
        const [recovery, setRecovery] = React.useState(micRecovery.state)
        const [devices, setDevices] = React.useState([])
        React.useEffect(() => {
          let live = true
          const unsubscribe = micRecovery.subscribe(setRecovery)
          const media = navigator.mediaDevices
          const refresh = () => {
            if (!media || !media.enumerateDevices) return
            media
              .enumerateDevices()
              .then(list => {
                if (live) {
                  setDevices(list.filter(item => item.kind === 'audioinput' && isPhysicalMicDeviceId(item.deviceId)))
                }
              })
              .catch(() => {})
          }
          refresh()
          if (media && media.addEventListener) media.addEventListener('devicechange', refresh)
          return () => {
            live = false
            unsubscribe()
            if (media && media.removeEventListener) media.removeEventListener('devicechange', refresh)
          }
        }, [])
        return {
          state: recovery,
          active: isMicRecoveryActive(recovery),
          devices,
          chooseDevice: device => void micRecovery.choose(device),
          dismissPrompt: micRecovery.dismissPrompt,
          openPrompt: micRecovery.openPrompt,
        }
      }
      function MeetingIcon() {
        return h(
          'svg',
          {
            viewBox: '0 0 24 24',
            width: 18,
            height: 18,
            'aria-hidden': true,
            focusable: 'false',
            style: { display: 'block', pointerEvents: 'none' },
          },
          h('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3, fill: 'currentColor' }),
          h('path', {
            d: 'M5.5 11.5a6.5 6.5 0 0 0 13 0',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
          }),
          h('path', { d: 'M12 18v3', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
          h('rect', { x: 6, y: 21, width: 12, height: 1.6, rx: 0.8, fill: 'currentColor' }),
        )
      }
      const section = label => h('div', { style: { fontSize: 12, color: '#9aa4b2', margin: '14px 0 6px' } }, label)
      const field = (label, control2) =>
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
          h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, label),
          control2,
        )
      const divider = () =>
        h('span', {
          style: { width: 1, height: 18, background: 'rgba(127,127,127,.28)', flex: '0 0 auto' },
        })
      const actionButton = (label, onClick, options = {}) => {
        const blocked = options.disabled === true
        return h(
          'button',
          {
            key: options.key,
            type: 'button',
            onClick: blocked ? void 0 : onClick,
            'aria-disabled': blocked ? 'true' : void 0,
            title: options.reason ?? options.title ?? options.ariaLabel,
            'aria-label': options.ariaLabel,
            style: {
              ...buttonStyle,
              ...(options.size === 'small' ? smallButtonStyle : null),
              ...(blocked ? { opacity: 0.5, cursor: 'not-allowed' } : {}),
            },
          },
          label,
        )
      }
      const smallButton = (label, onClick, key) => actionButton(label, onClick, { key, size: 'small' })
      const pageTabButton = ({ label, value, active, onSelect }) =>
        h(
          'button',
          {
            key: value,
            type: 'button',
            onClick: () => onSelect(value),
            style: {
              ...buttonStyle,
              border: `1px solid ${active ? ACCENT : 'rgba(127,127,127,.3)'}`,
              background: active ? 'rgba(76,111,255,.14)' : 'transparent',
              fontWeight: active ? 600 : 400,
            },
          },
          label,
        )
      const settingsTabButton = ({ id, label, active, onSelect }) =>
        h(
          'button',
          {
            key: id,
            type: 'button',
            onClick: () => onSelect(id),
            style: {
              ...buttonStyle,
              border: 'none',
              borderRadius: 0,
              padding: '5px 10px',
              borderBottom: `2px solid ${active ? ACCENT : 'transparent'}`,
              fontWeight: active ? 600 : 400,
              opacity: active ? 1 : 0.7,
            },
          },
          label,
        )
      const languageOptions = autoLabel => [
        h('option', { key: 'auto', value: 'auto', style: optionStyle }, autoLabel),
        ...LANGS.map(lang => h('option', { key: lang.code, value: lang.code, style: optionStyle }, lang.name)),
      ]
      const numberInput = (value, step, min, max, onchange, commitOnBlur = false) =>
        h('input', {
          type: 'number',
          step,
          min,
          max,
          ...(commitOnBlur
            ? { defaultValue: value, onBlur: event => onchange(Number(event.target.value)) }
            : { value, onChange: event => onchange(Number(event.target.value)) }),
          style: { ...selectStyle, width: 78 },
        })
      const modelRow = ({ t, modelKey, label, size, installed, offline, onDownload }) =>
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '7px 0',
              borderBottom: '1px solid rgba(255,255,255,.08)',
            },
          },
          h('span', { style: { flex: 1 } }, label),
          h(
            'span',
            { style: { fontSize: 12, color: installed ? '#86efac' : '#fbbf24' } },
            installed ? t('installed') : t('missing'),
          ),
          installed
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  style: { ...buttonStyle, opacity: offline ? 0.5 : 1 },
                  disabled: offline,
                  title: offline ? t('engineOfflineHint') : void 0,
                  onClick: () => onDownload(modelKey),
                },
                `${t('download')} ${size}`,
              ),
        )
      const EFFORT_LEVELS = [
        ['auto', 'effortAuto'],
        ['off', 'effortOff'],
        ['low', 'effortLow'],
        ['high', 'effortHigh'],
        ['max', 'effortMax'],
      ]
      const CONTEXT_LEVELS = [0, 1, 2, 3, 4, 5]
      const modelSelect = ({ t, value, settingKey, routes, onPatch }) =>
        h(
          'select',
          {
            value,
            onChange: event => void onPatch({ [settingKey]: event.target.value }),
            title: t(settingKey),
            style: { ...selectStyle, maxWidth: 160 },
          },
          h('option', { value: 'auto', style: optionStyle }, t('autoModel')),
          (routes || []).map(item =>
            h(
              'option',
              {
                key: `${item.provider}|${item.model}`,
                value: `${item.provider}|${item.model}`,
                style: optionStyle,
              },
              item.name || item.model,
            ),
          ),
        )
      const effortSelect = ({ t, value, settingKey, onPatch }) =>
        h(
          'select',
          {
            value,
            onChange: event => void onPatch({ [settingKey]: event.target.value }),
            title: t(settingKey),
            style: { ...selectStyle, maxWidth: 160 },
          },
          EFFORT_LEVELS.map(([level, label]) =>
            h('option', { key: level, value: level, style: optionStyle }, t(label)),
          ),
        )
      const contextSelect = ({ t, value, settingKey, onPatch }) =>
        h(
          'select',
          {
            value: String(value),
            onChange: event => void onPatch({ [settingKey]: Number(event.target.value) }),
            title: t(settingKey),
            style: { ...selectStyle, maxWidth: 160 },
          },
          CONTEXT_LEVELS.map(n =>
            h(
              'option',
              { key: n, value: String(n), style: optionStyle },
              n === 0 ? t('contextOff') : t('contextLines', { n }),
            ),
          ),
        )
      const effortRow = ({ t, label, hint, settingKey, value, onPatch }) =>
        h(
          'div',
          { style: { marginBottom: 10 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, label),
            effortSelect({ t, value, settingKey, onPatch }),
          ),
          h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 158, marginTop: 3 } }, hint),
        )
      const contextRow = ({ t, label, hint, settingKey, value, onPatch }) =>
        h(
          'div',
          { style: { marginBottom: 10 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, label),
            contextSelect({ t, value, settingKey, onPatch }),
          ),
          h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 158, marginTop: 3 } }, hint),
        )
      function CaptionRow({
        t,
        caption,
        query,
        highlight,
        currentMatchId,
        playingId,
        speakerIds,
        isRenaming,
        renameValue,
        refinedOpen,
        onPlay,
        onRenameInput,
        onRenameCommit,
        onRenameCancel,
        onOpenSpeakerMenu,
        onToggleRefined,
      }) {
        const liveMatchName = caption.speaker == null ? (caption.voiceMatch?.name ?? null) : null
        return h(
          'div',
          {
            key: caption.id,
            id: domKey('mtg', caption.id),
            style: {
              display: 'flex',
              gap: 10,
              padding: '3px 6px',
              borderRadius: 6,
              alignItems: 'baseline',
              background:
                highlight === caption.id
                  ? 'rgba(76,111,255,.22)'
                  : currentMatchId === caption.id
                    ? 'rgba(250,204,21,.12)'
                    : 'transparent',
              transition: 'background .2s',
            },
          },
          h(
            'button',
            {
              type: 'button',
              title: playingId === caption.id ? t('stopClip') : t('playClip'),
              'aria-label': playingId === caption.id ? t('stopClip') : t('playClip'),
              onClick: () => onPlay(caption),
              style: {
                flex: '0 0 auto',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                border: 'none',
                background: 'transparent',
                color: 'inherit',
                font: 'inherit',
                padding: 0,
                cursor: 'pointer',
                fontSize: 11,
                fontVariantNumeric: 'tabular-nums',
                opacity: playingId === caption.id ? 0.95 : 0.55,
              },
            },
            h('span', { style: { fontSize: 9, opacity: 0.8 } }, playingId === caption.id ? '■' : '▶'),
            fmtTime(caption.t0),
          ),
          h(
            'span',
            { style: { flex: '0 0 auto', fontSize: 10, opacity: 0.35, fontFamily: 'ui-monospace, monospace' } },
            caption.id,
          ),
          caption.speaker != null || caption.speakerConfidence === 0 || speakerIds.length > 0 || liveMatchName
            ? liveMatchName
              ? h(
                  'span',
                  {
                    title: t('voiceprintLiveHint'),
                    style: {
                      flex: '0 0 auto',
                      fontSize: 11,
                      padding: '0 7px',
                      borderRadius: 9,
                      background: 'rgba(127,127,127,.18)',
                      opacity: 0.85,
                    },
                  },
                  liveMatchName,
                )
              : isRenaming
                ? h('input', {
                    autoFocus: true,
                    list: NAME_LIST_ID,
                    value: renameValue,
                    placeholder: t('speakerPlaceholder'),
                    onChange: event => onRenameInput(event.target.value),
                    onKeyDown: event => {
                      if (event.key === 'Enter') void onRenameCommit()
                      if (event.key === 'Escape') onRenameCancel()
                    },
                    onBlur: () => void onRenameCommit(),
                    style: {
                      width: 96,
                      height: 22,
                      borderRadius: 7,
                      fontSize: 11,
                      padding: '0 6px',
                      background: 'rgba(127,127,127,.12)',
                      color: 'inherit',
                      border: '1px solid rgba(127,127,127,.35)',
                    },
                  })
                : h(
                    'button',
                    {
                      type: 'button',
                      title: t('speakerHint'),
                      onClick: event => onOpenSpeakerMenu(caption, event),
                      style: {
                        flex: '0 0 auto',
                        fontSize: 11,
                        padding: '0 7px',
                        borderRadius: 9,
                        cursor: 'pointer',
                        background: 'rgba(127,127,127,.18)',
                        border: 'none',
                        color: 'inherit',
                        font: 'inherit',
                        opacity: caption.speaker == null ? 0.55 : 0.85,
                      },
                    },
                    caption.speaker == null ? t('speakerUnknown') : captionSpeakerLabel(t, caption),
                  )
            : null,
          h(
            'div',
            { style: { flex: 1, minWidth: 0 } },
            h('div', null, renderCaptionText(caption, query)),
            ...translationLines(caption),
            caption.refined
              ? h(
                  'div',
                  { style: { display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: 3 } },
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => onToggleRefined(caption.id),
                      title: t('showRefined'),
                      'aria-label': t('showRefined'),
                      'aria-expanded': refinedOpen,
                      style: {
                        ...buttonStyle,
                        height: 19,
                        minWidth: 22,
                        padding: '0 5px',
                        fontSize: 10.5,
                        opacity: 0.7,
                        borderColor: 'rgba(127,127,127,.25)',
                      },
                    },
                    t('refinedShort'),
                  ),
                  refinedOpen
                    ? h('div', { style: { fontSize: 13, color: '#a7f3d0', opacity: 0.95 } }, caption.refined)
                    : null,
                )
              : null,
          ),
        )
      }
      const MemoCaptionRow = memo(CaptionRow)
      function PartialCaptionRow({ t, partial }) {
        const source =
          partial.source === 'remote' ? t('sourceRemote') : partial.source === 'mic' ? t('sourceMic') : null
        return h(
          'div',
          {
            key: `partial:${partial.source || 'mic'}`,
            style: { display: 'flex', gap: 10, padding: '3px 6px', alignItems: 'baseline', opacity: 0.78 },
          },
          h(
            'span',
            {
              style: {
                flex: '0 0 auto',
                fontSize: 11,
                opacity: 0.6,
                fontVariantNumeric: 'tabular-nums',
              },
            },
            fmtTime(partial.t0),
          ),
          source ? h('span', { style: { flex: '0 0 auto', fontSize: 11, opacity: 0.55 } }, source) : null,
          h(
            'div',
            { style: { flex: 1, minWidth: 0 } },
            h('span', { style: { fontStyle: 'italic' } }, partial.text),
            h('span', { style: { marginLeft: 8, fontSize: 11, fontStyle: 'normal', opacity: 0.5 } }, t('recognizing')),
          ),
        )
      }
      function TranscriptView({ t, captions, partials = [], status, renaming, showRefined, openRefined, ...row }) {
        if (captions.length === 0 && partials.length === 0) {
          return h(
            'div',
            { style: { opacity: 0.55, padding: 40, textAlign: 'center', fontSize: 13 } },
            status === 'offline' ? t('engineDown') : t('emptyTranscript'),
          )
        }
        return [
          ...captions.map(caption => {
            const isRenaming = Boolean(renaming && renaming.id === caption.id)
            return h(MemoCaptionRow, {
              key: caption.id,
              t,
              caption,
              ...row,
              isRenaming,
              renameValue: isRenaming ? renaming.value : '',
              refinedOpen: Boolean(showRefined || openRefined[caption.id]),
            })
          }),
          ...partials.map(partial => h(PartialCaptionRow, { t, partial })),
        ]
      }
      function MinutesAuditNotice({ t, audit }) {
        const counts = (audit && audit.counts) || {}
        const stale = Boolean(audit && audit.stale)
        const status = audit && !stale ? audit.status : 'unverified'
        const text =
          status === 'verified'
            ? t('minutesVerified', { n: counts.verified ?? 0 })
            : status === 'partial'
              ? t('minutesPartial', { n: counts.verified ?? 0, pending: counts.pending ?? 0 })
              : status === 'review'
                ? t('minutesReview', { n: counts.pending ?? 0 })
                : stale
                  ? t('minutesStale')
                  : t('minutesUnverified')
        const verified = status === 'verified'
        return h(
          'div',
          {
            role: 'status',
            style: {
              margin: '0 0 12px',
              padding: '8px 10px',
              borderRadius: 8,
              background: verified ? 'rgba(22,163,74,.10)' : 'rgba(245,158,11,.13)',
              border: `1px solid ${verified ? 'rgba(22,163,74,.28)' : 'rgba(217,119,6,.30)'}`,
              fontSize: 12,
              lineHeight: 1.6,
            },
          },
          h('div', { style: { fontWeight: 600, color: verified ? '#15803d' : '#b45309' } }, text),
          (counts.repaired ?? 0) > 0 && !stale
            ? h('div', { style: { opacity: 0.8 } }, t('minutesRepaired', { n: counts.repaired }))
            : null,
        )
      }
      function MinutesPreviewNotice({ t }) {
        return h(
          'div',
          {
            role: 'status',
            'data-minutes-state': 'verifying',
            style: {
              margin: '0 0 12px',
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(37,99,235,.12)',
              border: '1px solid rgba(37,99,235,.35)',
              fontSize: 12,
              lineHeight: 1.6,
            },
          },
          h('div', { style: { fontWeight: 600, color: '#1d4ed8' } }, t('minutesVerifying')),
          h('div', { style: { opacity: 0.85 } }, t('minutesVerifyingHint')),
        )
      }
      function MinutesPane({ t, minutes, audit, viewing, onJump, preview }) {
        const provisional =
          preview && typeof preview.text === 'string' && preview.text.trim().length > 0 ? preview.text : null
        const source = provisional !== null ? provisional : viewing ? viewing.minutes : minutes
        if (source === null) return h('div', { style: { opacity: 0.5, padding: 24, fontSize: 13 } }, t('loading'))
        if (!source.trim()) {
          return h(
            'div',
            { style: { padding: 24, fontSize: 13, lineHeight: 1.9 } },
            h('div', { style: { opacity: 0.7, marginBottom: 8 } }, t('minutesEmpty')),
            h(
              'code',
              {
                style: {
                  display: 'block',
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: 'rgba(127,127,127,.12)',
                  fontSize: 12,
                  whiteSpace: 'pre-wrap',
                },
              },
              t('minutesHint'),
            ),
          )
        }
        return h(
          'div',
          null,
          provisional !== null ? h(MinutesPreviewNotice, { t }) : h(MinutesAuditNotice, { t, audit }),
          renderMarkdown(source, onJump),
        )
      }
      function HistoryPane({ t, history, viewing, selected, setSelected, onOpen }) {
        if (history === null) return h('div', { style: { opacity: 0.5, padding: 24, fontSize: 13 } }, t('loading'))
        if (history.length === 0)
          return h(
            'div',
            { style: { opacity: 0.55, padding: 40, textAlign: 'center', fontSize: 13 } },
            t('historyEmpty'),
          )
        return h(
          'div',
          null,
          history.map(item => {
            const when = item.startedAt ? new Date(item.startedAt) : null
            const dateLabel =
              when && !Number.isNaN(when.getTime())
                ? when.toLocaleString()
                : item.id.replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3 $4:$5')
            return h(
              'div',
              {
                key: item.id,
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '7px 8px',
                  borderRadius: 8,
                  borderBottom: '1px solid rgba(127,127,127,.12)',
                  background: viewing && viewing.id === item.id ? 'rgba(76,111,255,.16)' : 'transparent',
                },
              },
              h('input', {
                type: 'checkbox',
                checked: !!selected[item.id],
                'aria-label': t('selectMeeting'),
                onChange: event => setSelected(previous => ({ ...previous, [item.id]: event.target.checked })),
              }),
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => onOpen(item.id),
                  style: {
                    border: 'none',
                    background: 'transparent',
                    color: 'inherit',
                    cursor: 'pointer',
                    textAlign: 'left',
                    font: 'inherit',
                    flex: 1,
                    minWidth: 0,
                    padding: 0,
                  },
                },
                h(
                  'div',
                  { style: { fontSize: 13, display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 } },
                  h('span', { style: { flex: '0 0 auto' } }, dateLabel),
                  // The minutes' own H1, shown after the timestamp so a long list is
                  // identifiable by topic rather than by date alone.
                  item.title ? h('span', { style: { flex: '0 0 auto', opacity: 0.35 } }, '·') : null,
                  item.title
                    ? h(
                        'span',
                        {
                          title: item.title,
                          style: {
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            fontSize: 12.5,
                            color: 'var(--dsw-alias-label-secondary, #61666b)',
                          },
                        },
                        item.title,
                      )
                    : null,
                ),
                h(
                  'div',
                  { style: { fontSize: 11, opacity: 0.6, marginTop: 1 } },
                  t('segments', { n: item.captions }) +
                    (item.durationSeconds ? ` · ${fmtTime(item.durationSeconds)}` : ''),
                ),
              ),
              h(
                'span',
                { style: { display: 'flex', gap: 6, fontSize: 11, opacity: 0.75 } },
                item.minutes || item.recutMinutes
                  ? h(
                      'span',
                      {
                        // When only the re-cut has minutes, say where they live so the
                        // badge does not promise minutes on the original's tab.
                        title: !item.minutes && item.recutMinutes ? t('badgeMinutesRecut') : void 0,
                        style: { padding: '0 6px', borderRadius: 8, background: 'rgba(127,127,127,.18)' },
                      },
                      t('badgeMinutes'),
                    )
                  : null,
                item.refined
                  ? h(
                      'span',
                      { style: { padding: '0 6px', borderRadius: 8, background: 'rgba(127,127,127,.18)' } },
                      t('badgeRefined'),
                    )
                  : null,
                item.diarization
                  ? h(
                      'span',
                      { style: { padding: '0 6px', borderRadius: 8, background: 'rgba(127,127,127,.18)' } },
                      t('badgeSpeaker'),
                    )
                  : null,
              ),
            )
          }),
        )
      }
      function SpeakerMenu({ t, menu, speakerIds, lookupSpeakerName, onClose, onAssign, onMerge, onRename }) {
        if (!menu) return null
        const current = menu.key
        const menuSpeakerIds = speakerIds.filter(id => parseSpeakerRef(id).source === menu.source)
        const labelFor = id => speakerRefLabel(t, id, lookupSpeakerName(id))
        const close = onClose
        const menuRow = (label, children) =>
          h(
            'div',
            {
              style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6 },
            },
            h('span', { style: { fontSize: 11, color: '#9aa4b2' } }, label),
            ...children,
          )
        const chips = menuSpeakerIds.map(id =>
          smallButton(
            id === current ? `[${labelFor(id)}]` : labelFor(id),
            () => onAssign(menu.id, parseSpeakerRef(id).speaker, menu.source),
            domKey('assign', id),
          ),
        )
        return h(
          React.Fragment,
          null,
          h('div', { style: { position: 'fixed', inset: 0, zIndex: 30 }, onMouseDown: close }),
          h(
            'div',
            {
              style: {
                position: 'fixed',
                left: menu.x,
                top: menu.y,
                zIndex: 31,
                width: 250,
                padding: '8px 10px 10px',
                borderRadius: 10,
                fontSize: 12,
                color: '#f2f3f5',
                background: '#1e222c',
                border: '1px solid rgba(255,255,255,.16)',
                boxShadow: '0 16px 40px rgba(0,0,0,.5)',
              },
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h(
                'span',
                { style: { fontSize: 12, fontWeight: 600 } },
                current == null ? t('speakerUnknown') : labelFor(current),
              ),
              h('span', { style: { flex: 1 } }),
              h(
                'button',
                {
                  type: 'button',
                  title: t('close'),
                  'aria-label': t('close'),
                  onClick: close,
                  style: {
                    border: 'none',
                    background: 'transparent',
                    color: '#9aa4b2',
                    cursor: 'pointer',
                    fontSize: 14,
                    padding: 0,
                    lineHeight: 1,
                  },
                },
                '×',
              ),
            ),
            current != null
              ? h(
                  'div',
                  { style: { marginTop: 6 } },
                  smallButton(
                    t('renameSpeaker'),
                    () => onRename(menu.id, current, lookupSpeakerName(current)),
                    'rename',
                  ),
                )
              : null,
            menuRow(t('speakerAssign'), [
              ...chips,
              smallButton(t('speakerNew'), () => onAssign(menu.id, 'new', menu.source), 'new'),
              current != null
                ? smallButton(t('speakerClear'), () => onAssign(menu.id, 'none', menu.source), 'clear')
                : null,
            ]),
            current != null && menuSpeakerIds.filter(id => id !== current).length > 0
              ? menuRow(
                  t('speakerMerge', { name: labelFor(current) }),
                  menuSpeakerIds
                    .filter(id => id !== current)
                    .map(id => smallButton(labelFor(id), () => onMerge(current, id, menu.source), domKey('merge', id))),
                )
              : null,
          ),
        )
      }
      function MeetingActions({
        t,
        tab,
        state,
        captions,
        recording,
        hasRecut,
        supportsDiarize,
        speakerIds,
        voiceprintCount,
        retranslate,
        retranslateActive,
        targets,
        hasMinutes,
        minutesBusy,
        minutesVerifying,
        onDiarize,
        onMatchVoiceprints,
        onAskDeleteDiarization,
        onRefine,
        onRecut,
        recutting,
        onStartRetranslate,
        onCopyTranscript,
        onRequestMinutes,
        onRefreshMinutes,
        onCopyMinutes,
      }) {
        const buttons = []
        if (tab === 'transcript') {
          const diarizeReason = recording
            ? t('reasonRecording')
            : !supportsDiarize
              ? t('reasonNoDiarization')
              : state.diarizing
                ? t('reasonDiarizing')
                : state.refining
                  ? t('reasonRefining')
                  : null
          buttons.push(
            actionButton(speakerIds.length > 0 ? t('diarizeAgain') : t('diarizeNow'), onDiarize, {
              key: 'diarize',
              disabled: diarizeReason !== null,
              reason: diarizeReason,
            }),
          )
          const voiceprintReason = !supportsDiarize
            ? t('reasonNoDiarization')
            : speakerIds.length === 0
              ? t('reasonNeedSpeakers')
              : voiceprintCount === 0
                ? t('voiceprintNoProfiles')
                : recording
                  ? t('reasonRecording')
                  : state.diarizing
                    ? t('reasonDiarizing')
                    : state.refining
                      ? t('reasonRefining')
                      : recutting
                        ? t('reasonRecutting')
                        : null
          buttons.push(
            actionButton(t('matchVoiceprints'), onMatchVoiceprints, {
              key: 'matchVoiceprints',
              disabled: voiceprintReason !== null,
              reason: voiceprintReason,
              title: t('matchVoiceprintsHint'),
            }),
          )
          if (!recording && supportsDiarize && speakerIds.length > 0) {
            buttons.push(
              actionButton(t('diarizeDelete'), onAskDeleteDiarization, {
                key: 'diarizeDelete',
                disabled: state.diarizing,
                reason: state.diarizing ? t('reasonDiarizing') : void 0,
              }),
            )
          }
          const refineReason = recording
            ? t('reasonRecording')
            : state.refining
              ? t('reasonRefining')
              : state.diarizing
                ? t('reasonDiarizing')
                : recutting
                  ? t('reasonRecutting')
                  : state.whisper === false
                    ? t('reasonNoWhisper')
                    : captions.length === 0
                      ? t('reasonNoCaptions')
                      : null
          buttons.push(
            actionButton(t('refine'), onRefine, {
              key: 'refine',
              disabled: refineReason !== null,
              reason: refineReason,
              title: t('refineHint'),
            }),
          )
          const recutReason = recording
            ? t('reasonRecording')
            : recutting
              ? t('reasonRecutting')
              : state.diarizing
                ? t('reasonDiarizing')
                : state.refining
                  ? t('reasonRefining')
                  : null
          buttons.push(
            actionButton(recutting ? t('recutting') : hasRecut ? t('recut') : t('recutCreate'), onRecut, {
              key: 'recut',
              disabled: recutReason !== null,
              reason: recutReason,
              title: t('recutHint'),
            }),
          )
          const retranslateReason = retranslateActive
            ? t('retranslateAlready')
            : recording
              ? t('reasonRecording')
              : (targets || []).length === 0
                ? t('retranslateNoTargets')
                : null
          buttons.push(
            actionButton(
              retranslateActive
                ? t('retranslateRunning', { done: retranslate.done || 0, total: retranslate.total || 0 })
                : t('retranslate'),
              () => void onStartRetranslate(),
              {
                key: 'retranslate',
                disabled: retranslateReason !== null,
                reason: retranslateReason,
                title: t('retranslateHint'),
              },
            ),
          )
          buttons.push(
            actionButton(t('copyTranscript'), onCopyTranscript, {
              key: 'copyTranscript',
              disabled: captions.length === 0,
              reason: captions.length === 0 ? t('reasonNoCaptions') : void 0,
            }),
          )
        } else if (tab === 'minutes') {
          const generatingMinutes = minutesBusy === true || state.minutesGenerating === true
          buttons.push(
            actionButton(generatingMinutes ? t('minutesGenerating') : t('generateMinutes'), onRequestMinutes, {
              key: 'generate',
              disabled: generatingMinutes,
              reason: generatingMinutes ? t('reasonGenerating') : void 0,
            }),
          )
          buttons.push(actionButton(t('refresh'), onRefreshMinutes, { key: 'refresh' }))
          buttons.push(
            actionButton(t('copyMinutes'), onCopyMinutes, {
              key: 'copyMinutes',
              disabled: !hasMinutes || minutesVerifying === true,
              reason: minutesVerifying ? t('reasonMinutesVerifying') : !hasMinutes ? t('reasonNoMinutes') : void 0,
            }),
          )
        }
        return buttons
      }
      const NOTICE_STYLE = {
        progress: { color: '#38bdf8' },
        success: { color: '#86efac' },
        info: { color: 'inherit', opacity: 0.65 },
        warning: { color: '#fbbf24' },
        error: { color: '#f87171' },
        confirm: {
          color: '#f87171',
          padding: '6px 10px',
          borderRadius: 8,
          background: 'rgba(248,113,113,.12)',
          border: '1px solid rgba(248,113,113,.35)',
        },
      }
      function NoticeItem({ t, notice, onDismiss }) {
        const canDismiss = notice.dismissible !== false && notice.tone !== 'progress' && notice.tone !== 'confirm'
        return h(
          'span',
          {
            key: notice.key,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              maxWidth: 520,
              ...NOTICE_STYLE[notice.tone],
            },
          },
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' }, title: notice.title }, notice.text),
          ...(notice.actions || []).map(action =>
            actionButton(action.label, action.onClick, { key: action.key ?? action.label, size: 'small' }),
          ),
          canDismiss
            ? h(
                'button',
                {
                  type: 'button',
                  title: t('dismissNotice'),
                  'aria-label': t('dismissNotice'),
                  onClick: () => onDismiss(notice),
                  style: {
                    border: 'none',
                    background: 'transparent',
                    color: 'inherit',
                    cursor: 'pointer',
                    fontSize: 14,
                    lineHeight: 1,
                    padding: 0,
                    opacity: 0.7,
                  },
                },
                '×',
              )
            : null,
        )
      }
      function StatusStrip({ t, notices, onDismiss }) {
        if (notices.length === 0) return null
        return h(
          'div',
          {
            role: 'status',
            'aria-live': 'polite',
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              rowGap: 4,
              flexWrap: 'wrap',
              padding: '6px 20px',
              borderBottom: '1px solid rgba(127,127,127,.12)',
              background: 'rgba(127,127,127,.04)',
              fontSize: 12,
            },
          },
          ...notices.map(notice => h(NoticeItem, { key: notice.key, t, notice, onDismiss })),
        )
      }
      function MicrophoneRecoveryPanel({ t, ui, onChoose, onDismiss }) {
        const state = ui.state
        if (!ui.active || !state.promptOpen) return null
        const target = state.pending || state.choice || state.device
        const name = target && target.label ? target.label : t('micRecoveryUnnamed')
        const canIdentify = Boolean(state.device && state.device.deviceId)
        let message
        if (state.phase === 'connecting') {
          message = t(state.mode === 'manual' ? 'micRecoveringManual' : 'micRecoveringAuto', { device: name })
        } else if (state.error) {
          message = t(state.mode === 'manual' || state.choice ? 'micRecoveryFailedManual' : 'micRecoveryFailedAuto', {
            device: name,
            reason: state.error,
          })
        } else {
          message = canIdentify ? t('micRecoveryBody', { device: name }) : t('micRecoveryBodyUnknown')
        }
        const deviceButtons = ui.devices.map((item, index) => {
          const label = item.label || t('micDeviceFallback', { n: index + 1 })
          const busy =
            state.phase === 'connecting' &&
            state.mode === 'manual' &&
            state.pending &&
            state.pending.deviceId === item.deviceId
          return actionButton(label, () => onChoose({ deviceId: item.deviceId, label: item.label || '' }), {
            key: `mic-${item.deviceId}`,
            size: 'small',
            disabled: busy,
          })
        })
        return h(
          'div',
          {
            role: 'alert',
            'aria-live': 'assertive',
            style: {
              margin: '10px 20px 0',
              padding: '10px 14px',
              borderRadius: 10,
              border: '1px solid rgba(245,158,11,.45)',
              background: 'rgba(245,158,11,.1)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              fontSize: 13,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'flex-start', gap: 12 } },
            h(
              'div',
              { style: { flex: 1, minWidth: 0 } },
              h(
                'div',
                { style: { fontWeight: 600, fontSize: 13 } },
                t(
                  state.phase === 'connecting'
                    ? 'micRecoveryReconnectingTitle'
                    : state.error
                      ? 'micRecoveryFailedTitle'
                      : 'micRecoveryTitle',
                ),
              ),
              h('div', { style: { fontSize: 12.5, lineHeight: 1.55, marginTop: 2 } }, message),
            ),
            actionButton(t('micRecoveryCollapse'), onDismiss, {
              key: 'collapseMicRecovery',
              size: 'small',
              title: t('micRecoveryCollapse'),
            }),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 12, opacity: 0.8 } }, t('micRecoveryChoose')),
            deviceButtons.length > 0
              ? deviceButtons
              : h('span', { style: { fontSize: 12, opacity: 0.75 } }, t('micRecoveryNoDevices')),
          ),
          state.phase === 'waiting' && state.choice && state.error
            ? actionButton(t('micRecoveryRetry', { device: name }), () => onChoose(state.choice), {
                key: 'retryMicRecovery',
                size: 'small',
              })
            : null,
        )
      }
      function MeetingActionBar({ context, actions, search }) {
        return h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              padding: '8px 20px',
              borderBottom: '1px solid rgba(127,127,127,.12)',
              background: 'rgba(127,127,127,.03)',
            },
          },
          ...context,
          // `actions` is one element (a tab's action component) or an array (the
          // history batch), so it is rendered as a child rather than spread.
          context.length > 0 && actions ? divider() : null,
          actions,
          h('span', { style: { flex: 1 } }),
          search,
        )
      }
      function MeetingSearchBox({ t, search, query, occurrences, safeMatchIndex, onSearch, onStep }) {
        return h(
          React.Fragment,
          null,
          h('input', {
            type: 'text',
            value: search,
            placeholder: t('searchPlaceholder'),
            onChange: event => onSearch(event.target.value),
            onKeyDown: event => {
              if (event.nativeEvent && event.nativeEvent.isComposing) return
              if (event.key === 'Enter') {
                event.preventDefault()
                onStep(event.shiftKey ? -1 : 1)
              }
              if (event.key === 'Escape') onSearch('')
            },
            style: {
              width: 220,
              height: 26,
              borderRadius: 7,
              fontSize: 12,
              padding: '0 8px',
              background: 'rgba(127,127,127,.10)',
              color: 'inherit',
              border: '1px solid rgba(127,127,127,.3)',
            },
          }),
          query
            ? h(
                'span',
                { style: { fontSize: 11, opacity: 0.65, fontVariantNumeric: 'tabular-nums' } },
                occurrences.length > 0 ? `${safeMatchIndex + 1}/${occurrences.length}` : t('searchNoMatch'),
              )
            : null,
          query
            ? actionButton('◀', () => onStep(-1), { key: 'prev', title: t('searchPrev'), ariaLabel: t('searchPrev') })
            : null,
          query
            ? actionButton('▶', () => onStep(1), { key: 'next', title: t('searchNext'), ariaLabel: t('searchNext') })
            : null,
          query
            ? actionButton('×', () => onSearch(''), {
                key: 'clear',
                title: t('searchClear'),
                ariaLabel: t('searchClear'),
              })
            : null,
        )
      }
      function MeetingToolbar({
        t,
        tab,
        onSelectTab,
        recording,
        captions,
        showRefined,
        onSetShowRefined,
        onStart,
        onStop,
        startReason,
        stopReason,
        onOpenSettings,
      }) {
        return h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '10px 20px',
              borderBottom: '1px solid rgba(127,127,127,.2)',
              flexWrap: 'wrap',
            },
          },
          h('span', {
            style: {
              width: 8,
              height: 8,
              borderRadius: 4,
              flex: '0 0 auto',
              background: recording ? '#22c55e' : '#94a3b8',
            },
          }),
          h('span', { style: { fontWeight: 600, fontSize: 15 } }, recording ? t('recording') : t('meetingTitle')),
          h('span', { style: { fontSize: 12, opacity: 0.6 } }, t('segments', { n: captions.length })),
          divider(),
          pageTabButton({
            label: t('transcript'),
            value: 'transcript',
            active: tab === 'transcript',
            onSelect: onSelectTab,
          }),
          pageTabButton({ label: t('minutes'), value: 'minutes', active: tab === 'minutes', onSelect: onSelectTab }),
          pageTabButton({ label: t('history'), value: 'history', active: tab === 'history', onSelect: onSelectTab }),
          h('span', { style: { flex: 1 } }),
          h(
            'label',
            {
              style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer', opacity: 0.85 },
            },
            h('input', {
              type: 'checkbox',
              checked: showRefined,
              onChange: event => onSetShowRefined(event.target.checked),
            }),
            t('showRefined'),
          ),
          actionButton(t(recording ? 'stop' : 'start'), recording ? onStop : onStart, {
            key: 'record',
            disabled: recording ? stopReason !== null : startReason !== null,
            reason: recording ? stopReason : startReason,
          }),
          h(
            'button',
            {
              type: 'button',
              style: buttonStyle,
              title: t('settings'),
              onClick: onOpenSettings,
            },
            `⚙ ${t('settings')}`,
          ),
        )
      }
      function PageFooter({ t, state, settings }) {
        return h(
          'div',
          {
            style: {
              padding: '6px 20px',
              borderTop: '1px solid rgba(127,127,127,.2)',
              fontSize: 11,
              opacity: 0.55,
              display: 'flex',
              gap: 14,
            },
          },
          h('span', null, t('engineLabel', { port: PORT })),
          state.dir ? h('span', null, String(state.dir).split(/[\\/]/).pop()) : null,
          h('span', null, t(settings?.overlayEnabled === false ? 'overlayOff' : 'overlayOn')),
        )
      }
      function SettingsDialog({
        t,
        settings,
        settingsTab,
        onSelectTab,
        onClose,
        state,
        targets,
        onToggleTarget,
        onPatch,
        downloadNote,
        onDownload,
        nameBook,
        onRemoveName,
        speakerIds,
        lookupSpeakerName,
        speakerCountText,
        onMergeSpeaker,
        onVoiceprintRequest,
        voiceprintProfiles,
        voiceprintLibrary,
        modelInstalled,
      }) {
        return h(
          'div',
          {
            style: {
              position: 'absolute',
              inset: 0,
              zIndex: 20,
              background: 'rgba(8,10,16,.45)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            },
            onMouseDown: event => {
              if (event.target === event.currentTarget) onClose()
            },
            role: 'presentation',
          },
          h(
            'div',
            {
              style: {
                width: 'min(600px, 92%)',
                maxHeight: '84%',
                display: 'flex',
                flexDirection: 'column',
                background: '#1e222c',
                color: '#f2f3f5',
                border: '1px solid rgba(255,255,255,.16)',
                borderRadius: 14,
                boxShadow: '0 24px 70px rgba(0,0,0,.55)',
              },
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': t('settings'),
              onKeyDown: event => {
                if (event.key === 'Escape') onClose()
              },
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', padding: '14px 20px 6px' } },
              h('span', { style: { fontWeight: 600, fontSize: 15 } }, t('settings')),
              h('span', { style: { flex: 1 } }),
              h('button', { type: 'button', style: buttonStyle, autoFocus: true, onClick: onClose }, t('close')),
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 2,
                  padding: '0 16px',
                  borderBottom: '1px solid rgba(255,255,255,.1)',
                },
              },
              settingsTabButton({
                id: 'models',
                label: t('tabModels'),
                active: settingsTab === 'models',
                onSelect: onSelectTab,
              }),
              settingsTabButton({
                id: 'audio',
                label: t('tabAudio'),
                active: settingsTab === 'audio',
                onSelect: onSelectTab,
              }),
              settingsTabButton({
                id: 'minutes',
                label: t('tabMinutes'),
                active: settingsTab === 'minutes',
                onSelect: onSelectTab,
              }),
              settingsTabButton({
                id: 'translate',
                label: t('tabTranslate'),
                active: settingsTab === 'translate',
                onSelect: onSelectTab,
              }),
              settingsTabButton({
                id: 'ai',
                label: t('tabAi'),
                active: settingsTab === 'ai',
                onSelect: onSelectTab,
              }),
              settingsTabButton({
                id: 'speakers',
                label: t('tabSpeakers'),
                active: settingsTab === 'speakers',
                onSelect: onSelectTab,
              }),
              settingsTabButton({
                id: 'voiceprints',
                label: t('tabVoiceprints'),
                active: settingsTab === 'voiceprints',
                onSelect: onSelectTab,
              }),
              settingsTabButton({
                id: 'overlay',
                label: t('tabOverlay'),
                active: settingsTab === 'overlay',
                onSelect: onSelectTab,
              }),
            ),
            h(
              'div',
              { style: { padding: '4px 20px 20px', overflowY: 'auto', minHeight: 280 } },
              settingsTab === 'models'
                ? h(SettingsModels, { t, settings, state, onPatch, downloadNote, onDownload, modelInstalled })
                : null,
              settingsTab === 'audio' ? h(SettingsAudio, { t, settings, state, onPatch }) : null,
              settingsTab === 'minutes' ? h(SettingsMinutes, { t, settings, state, onPatch }) : null,
              settingsTab === 'translate'
                ? h(SettingsTranslate, { t, settings, state, targets, onToggleTarget, onPatch })
                : null,
              settingsTab === 'ai' ? h(SettingsAi, { t, settings, state, onPatch }) : null,
              settingsTab === 'overlay' ? h(SettingsOverlay, { t, settings, onPatch }) : null,
              settingsTab === 'voiceprints'
                ? h(SettingsVoiceprints, { t, settings, onPatch, voiceprintLibrary })
                : null,
              settingsTab === 'speakers'
                ? h(SettingsSpeakers, {
                    t,
                    settings,
                    onPatch,
                    nameBook,
                    onRemoveName,
                    speakerIds,
                    lookupSpeakerName,
                    speakerCountText,
                    onMergeSpeaker,
                    onVoiceprintRequest,
                    voiceprintProfiles,
                  })
                : null,
            ),
          ),
        )
      }
      function SettingsModels({ t, settings, state, onPatch, downloadNote, onDownload, modelInstalled }) {
        const progress =
          state.download && state.download.active
            ? state.download.total > 0
              ? Math.round((state.download.received / state.download.total) * 100) + '%'
              : Math.max(0, Math.round(state.download.received / 1024 / 1024)) + ' MB'
            : null
        const offline = state.status === 'offline'
        const canRecut = !state.support || state.support.recut !== false
        const canDiarize = !state.support || state.support.recut !== false
        const canWhisper = !state.support || state.support.whisper !== false
        return h(
          React.Fragment,
          null,
          section(t('modelsTitle')),
          modelRow({
            t,
            modelKey: 'core',
            label: t('modelCore'),
            size: '232 MB',
            installed: modelInstalled('core'),
            offline,
            onDownload,
          }),
          canDiarize
            ? modelRow({
                t,
                modelKey: 'diarization',
                label: t('modelDiarization'),
                size: '34 MB + ONNX Runtime',
                installed: modelInstalled('diarization'),
                offline,
                onDownload,
              })
            : null,
          canRecut
            ? modelRow({
                t,
                modelKey: 'segmentation',
                label: t('modelSegmentation'),
                size: '116 MB',
                installed: modelInstalled('segmentation'),
                offline,
                onDownload,
              })
            : null,
          canWhisper
            ? modelRow({
                t,
                modelKey: 'whisper',
                label: t('modelWhisper'),
                size: '570 MB',
                installed: modelInstalled('whisper'),
                offline,
                onDownload,
              })
            : null,
          progress !== null
            ? h(
                'div',
                { style: { fontSize: 12, marginTop: 8 } },
                `${t('downloading')} ${state.download.label || ''} ${progress}`,
              )
            : null,
          downloadNote ? h('div', { style: { fontSize: 12, color: '#f87171', marginTop: 6 } }, downloadNote) : null,
          section(t('meetingLanguage')),
          field(
            t('meetingLanguage'),
            h(
              'select',
              {
                value: settings.meetingLanguage || 'auto',
                onChange: event => void onPatch({ meetingLanguage: event.target.value }),
                style: selectStyle,
              },
              languageOptions(t('meetingLanguageAuto')),
            ),
          ),
          section(t('behavior')),
          field(
            t('refineMax'),
            numberInput(settings.refineMaxMinutes ?? 30, 1, 5, 240, value => void onPatch({ refineMaxMinutes: value })),
          ),
          field(
            t('threadsLabel'),
            numberInput(settings.threads ?? 14, 1, 1, 32, value => void onPatch({ threads: value })),
          ),
        )
      }
      function SettingsMinutes({ t, settings, state, onPatch }) {
        return h(
          React.Fragment,
          null,
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, margin: '14px 0 10px' } },
            h('input', {
              type: 'checkbox',
              checked: settings.autoMinutes !== false,
              onChange: event => void onPatch({ autoMinutes: event.target.checked }),
            }),
            t('autoMinutes'),
          ),
          field(
            t('minutesLanguage'),
            h(
              'select',
              {
                value: settings.minutesLanguage || 'auto',
                onChange: event => void onPatch({ minutesLanguage: event.target.value }),
                style: selectStyle,
              },
              languageOptions(t('autoLanguage')),
            ),
          ),
          state.llmRoutes && state.llmRoutes.length > 0
            ? h(
                React.Fragment,
                null,
                field(
                  t('minutesModel'),
                  modelSelect({
                    t,
                    value: settings.minutesModel || 'auto',
                    settingKey: 'minutesModel',
                    routes: state.llmRoutes,
                    onPatch,
                  }),
                ),
                effortRow({
                  t,
                  label: t('minutesEffort'),
                  hint: t('minutesEffortHint'),
                  settingKey: 'minutesEffort',
                  value: settings.minutesEffort || 'auto',
                  onPatch,
                }),
              )
            : null,
          h(
            'div',
            { style: { marginTop: 10 } },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
              h('span', { style: { fontSize: 12, color: '#9aa4b2' } }, t('minutesPromptLabel')),
              h('span', { style: { fontSize: 11, color: '#7f8896' } }, t('minutesPromptHint')),
            ),
            h('textarea', {
              defaultValue: settings.minutesPrompt ?? '',
              placeholder: t('minutesPromptPlaceholder'),
              rows: 8,
              onBlur: event => void onPatch({ minutesPrompt: event.target.value }),
              style: {
                width: '100%',
                boxSizing: 'border-box',
                resize: 'vertical',
                minHeight: 120,
                borderRadius: 7,
                fontSize: 12,
                padding: '6px 8px',
                lineHeight: 1.5,
                background: 'rgba(255,255,255,.06)',
                color: '#f2f3f5',
                border: '1px solid rgba(255,255,255,.22)',
              },
            }),
          ),
        )
      }
      function SettingsAi({ t, settings, state, onPatch }) {
        const routes = state.llmRoutes && state.llmRoutes.length > 0
        return h(
          React.Fragment,
          null,
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, margin: '14px 0 4px' } },
            h('input', {
              type: 'checkbox',
              checked: settings.aiCorrect === true,
              onChange: event => void onPatch({ aiCorrect: event.target.checked }),
            }),
            t('aiCorrectLabel'),
          ),
          h(
            'div',
            { style: { fontSize: 11, color: '#7f8896', marginLeft: 22, lineHeight: 1.6, marginBottom: 14 } },
            t('aiCorrectHint'),
          ),
          routes
            ? h(
                React.Fragment,
                null,
                field(
                  t('aiCorrectModel'),
                  modelSelect({
                    t,
                    value: settings.aiCorrectModel || 'auto',
                    settingKey: 'aiCorrectModel',
                    routes: state.llmRoutes,
                    onPatch,
                  }),
                ),
                effortRow({
                  t,
                  label: t('aiCorrectEffort'),
                  hint: t('aiCorrectEffortHint'),
                  settingKey: 'aiCorrectEffort',
                  value: settings.aiCorrectEffort || 'off',
                  onPatch,
                }),
              )
            : null,
          h(
            'div',
            { style: { marginTop: 10 } },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
              h('span', { style: { fontSize: 12, color: '#9aa4b2' } }, t('aiCorrectPromptLabel')),
              h('span', { style: { fontSize: 11, color: '#7f8896' } }, t('aiCorrectPromptHint')),
            ),
            h('textarea', {
              defaultValue: settings.aiCorrectPrompt ?? '',
              placeholder: t('aiCorrectPromptPlaceholder'),
              rows: 8,
              onBlur: event => void onPatch({ aiCorrectPrompt: event.target.value }),
              style: {
                width: '100%',
                boxSizing: 'border-box',
                resize: 'vertical',
                minHeight: 120,
                borderRadius: 7,
                fontSize: 12,
                padding: '6px 8px',
                lineHeight: 1.5,
                background: 'rgba(255,255,255,.06)',
                color: '#f2f3f5',
                border: '1px solid rgba(255,255,255,.22)',
              },
            }),
          ),
        )
      }
      function SettingsTranslate({ t, settings, state, targets, onToggleTarget, onPatch }) {
        return h(
          React.Fragment,
          null,
          section(t('translateTargets')),
          h(
            'div',
            { style: { display: 'flex', gap: 6 } },
            ...LANGS.map(lang =>
              h(
                'button',
                {
                  key: lang.code,
                  type: 'button',
                  onClick: () => onToggleTarget(lang.code),
                  style: {
                    ...buttonStyle,
                    minWidth: 40,
                    border: `1px solid ${targets.includes(lang.code) ? ACCENT : 'rgba(127,127,127,.3)'}`,
                    background: targets.includes(lang.code) ? 'rgba(76,111,255,.18)' : 'transparent',
                  },
                },
                lang.short,
              ),
            ),
          ),
          state.llmRoutes && state.llmRoutes.length > 0
            ? h(
                React.Fragment,
                null,
                section(t('tabTranslate')),
                field(
                  t('translateModel'),
                  modelSelect({
                    t,
                    value: settings.translateModel || 'auto',
                    settingKey: 'translateModel',
                    routes: state.llmRoutes,
                    onPatch,
                  }),
                ),
                effortRow({
                  t,
                  label: t('translateEffort'),
                  hint: t('translateEffortHint'),
                  settingKey: 'translateEffort',
                  value: settings.translateEffort || 'off',
                  onPatch,
                }),
                contextRow({
                  t,
                  label: t('translateContext'),
                  hint: t('translateContextHint'),
                  settingKey: 'translateContext',
                  value: settings.translateContext ?? 2,
                  onPatch,
                }),
                // A language added here is not backfilled: the lines spoken
                // before it existed are left to the retranslation button.
                section(t('retranslate')),
                h('div', { style: { fontSize: 11, color: '#7f8896', marginBottom: 8 } }, t('retranslateHint')),
                field(
                  t('retranslateModel'),
                  modelSelect({
                    t,
                    value: settings.retranslateModel || 'auto',
                    settingKey: 'retranslateModel',
                    routes: state.llmRoutes,
                    onPatch,
                  }),
                ),
                effortRow({
                  t,
                  label: t('retranslateEffort'),
                  hint: t('retranslateEffortHint'),
                  settingKey: 'retranslateEffort',
                  value: settings.retranslateEffort || 'auto',
                  onPatch,
                }),
                field(
                  t('retranslateBudget'),
                  numberInput(
                    settings.retranslateBudget ?? 8e3,
                    500,
                    500,
                    32e3,
                    value => void onPatch({ retranslateBudget: value }),
                    true,
                  ),
                ),
                h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 158 } }, t('retranslateBudgetHint')),
              )
            : null,
        )
      }
      function SettingsOverlay({ t, settings, onPatch }) {
        return h(
          React.Fragment,
          null,
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 4 } },
            h('input', {
              type: 'checkbox',
              checked: settings.streamingPreview === true,
              onChange: event => void onPatch({ streamingPreview: event.target.checked }),
            }),
            t('streamingPreviewLabel'),
          ),
          h(
            'div',
            { style: { fontSize: 11, color: '#7f8896', marginLeft: 22, marginBottom: 14 } },
            t('streamingPreviewHint'),
          ),
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 4 } },
            h('input', {
              type: 'checkbox',
              checked: settings.overlayEnabled !== false,
              onChange: event => void onPatch({ overlayEnabled: event.target.checked }),
            }),
            t('overlayEnabledLabel'),
          ),
          h(
            'div',
            { style: { fontSize: 11, color: '#7f8896', marginLeft: 22, marginBottom: 12 } },
            t('overlayEnabledHint'),
          ),
          field(
            t('overlayScaleLabel'),
            numberInput(settings.overlayScale ?? 1, 0.1, 0.6, 1.5, value => void onPatch({ overlayScale: value })),
          ),
          field(
            t('overlayLinesLabel'),
            numberInput(settings.overlayLines ?? 3, 1, 2, 5, value => void onPatch({ overlayLines: value })),
          ),
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 8 } },
            h('input', {
              type: 'checkbox',
              checked: settings.overlayDrag === true,
              onChange: event => void onPatch({ overlayDrag: event.target.checked }),
            }),
            t('overlayDragLabel'),
          ),
          h('div', { style: { fontSize: 11, color: '#7f8896' } }, t('overlayHint')),
        )
      }
      function SettingsAudio({ t, settings, state, onPatch }) {
        const [devices, setDevices] = React.useState([])
        React.useEffect(() => {
          const media = navigator.mediaDevices
          if (!media || !media.enumerateDevices) return void 0
          let live = true
          const refresh = () => {
            media
              .enumerateDevices()
              .then(list => {
                if (live) {
                  setDevices(list.filter(item => item.kind === 'audioinput' && isPhysicalMicDeviceId(item.deviceId)))
                }
              })
              .catch(() => {})
          }
          refresh()
          if (media.addEventListener) media.addEventListener('devicechange', refresh)
          return () => {
            live = false
            if (media.removeEventListener) media.removeEventListener('devicechange', refresh)
          }
        }, [])
        const deviceName = (item, index) => item.label || t('micDeviceFallback', { n: index + 1 })
        const note = text =>
          h(
            'div',
            { style: { fontSize: 11, color: '#7f8896', marginLeft: 158, marginTop: -4, marginBottom: 12 } },
            text,
          )
        const systemAudioSupported = !state.support || state.support.systemAudio !== false
        const remoteAudio = state.remoteAudio || null
        const remoteStatus = remoteAudio && remoteAudio.status
        let remoteStatusLine = null
        if (
          remoteStatus &&
          remoteStatus !== 'off' &&
          (settings.remoteMeeting === true || remoteStatus === 'unavailable')
        ) {
          let text
          if (remoteStatus === 'ready') text = t('remoteAudioReady')
          else if (remoteStatus === 'starting') text = t('remoteAudioStarting')
          else if (
            remoteStatus === 'unavailable' &&
            state.support &&
            state.support.platform === 'darwin' &&
            state.support.systemAudio === false
          ) {
            text = t('remoteAudioUnavailable')
          } else if (remoteStatus === 'unavailable') {
            text = t('remoteAudioMissing')
          } else {
            text = t('remoteAudioFailed', { reason: remoteAudio.reason || 'unknown' })
          }
          const color = remoteStatus === 'ready' ? '#4ade80' : remoteStatus === 'starting' ? '#facc15' : '#f87171'
          remoteStatusLine = h('div', { style: { fontSize: 11, color, marginLeft: 22, marginTop: 4 } }, text)
        }
        const retryRemoteAudio = () => {
          void engineRequest('/system-audio/retry', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          }).catch(() => {})
        }
        return h(
          React.Fragment,
          null,
          section(t('audioMic')),
          field(
            t('micDeviceLabel'),
            h(
              'select',
              {
                value: isPhysicalMicDeviceId(settings.micDeviceId) ? settings.micDeviceId : '',
                onChange: event => void onPatch({ micDeviceId: event.target.value }),
                style: { ...selectStyle, maxWidth: 240 },
              },
              h('option', { value: '', style: optionStyle }, t('micDeviceDefault')),
              devices.map((item, index) =>
                h(
                  'option',
                  { key: item.deviceId || String(index), value: item.deviceId, style: optionStyle },
                  deviceName(item, index),
                ),
              ),
            ),
          ),
          note(t('micDeviceHint')),
          field(
            t('micProcessingLabel'),
            h(
              'select',
              {
                value: settings.micProcessing || 'clean',
                onChange: event => void onPatch({ micProcessing: event.target.value }),
                style: { ...selectStyle, maxWidth: 240 },
              },
              h('option', { value: 'clean', style: optionStyle }, t('micProcessingClean')),
              h('option', { value: 'raw', style: optionStyle }, t('micProcessingRaw')),
              h('option', { value: 'call', style: optionStyle }, t('micProcessingCall')),
            ),
          ),
          note(t('micProcessingHint')),
          section(t('audioSystem')),
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 4 } },
            h('input', {
              type: 'checkbox',
              checked: settings.remoteMeeting === true,
              onChange: event => void onPatch({ remoteMeeting: event.target.checked }),
            }),
            t('remoteMeetingLabel'),
          ),
          h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 22 } }, t('remoteMeetingHint')),
          remoteStatusLine,
          remoteStatus &&
            (remoteStatus === 'failed' || remoteStatus === 'unavailable') &&
            systemAudioSupported &&
            settings.remoteMeeting === true
            ? h(
                'button',
                {
                  type: 'button',
                  onClick: retryRemoteAudio,
                  style: { ...buttonStyle, marginLeft: 22, marginTop: 6 },
                },
                t('remoteAudioRetry'),
              )
            : null,
        )
      }
      const voiceprintBoxStyle = {
        border: '1px solid rgba(127,127,127,.3)',
        borderRadius: 8,
        padding: 10,
        marginBottom: 10,
        fontSize: 12,
      }
      const formatVoiceprintDate = value => {
        const time = Number(value)
        if (!Number.isFinite(time) || time <= 0) return ''
        try {
          return new Date(time).toLocaleDateString()
        } catch {
          return ''
        }
      }
      const voiceprintSourceLabel = (t, source) =>
        source === 'remote' ? t('sourceRemote') : source === 'mic' ? t('sourceMic') : t('voiceprintSourceLegacy')
      const voiceprintTemplateMetaText = (t, template) =>
        t('voiceprintTemplateMeta', {
          source: voiceprintSourceLabel(t, template.source),
          seconds: Number(template.seconds ?? 0).toFixed(1),
          at: formatVoiceprintDate(template.updatedAt ?? template.createdAt),
        })
      const voiceprintOriginsText = (t, template) => {
        const ids = [...new Set((template.origins ?? []).map(origin => origin.meetingId).filter(Boolean))]
        return ids.length ? t('voiceprintTemplateOrigins', { ids: ids.join(', ') }) : ''
      }
      const sameVoiceprintName = (left, right) =>
        String(left ?? '')
          .trim()
          .toLocaleLowerCase() ===
        String(right ?? '')
          .trim()
          .toLocaleLowerCase()
      function useTemplatePlayer() {
        const [playingTemplateId, setPlayingTemplateId] = React.useState(null)
        const audioRef = React.useRef(null)
        const stopTemplate = React.useCallback(() => {
          const audio = audioRef.current
          audioRef.current = null
          setPlayingTemplateId(null)
          if (!audio) return
          try {
            audio.pause?.()
          } catch {}
          try {
            audio.removeAttribute?.('src')
            audio.load?.()
          } catch {}
        }, [])
        React.useEffect(
          () => () => {
            const audio = audioRef.current
            audioRef.current = null
            if (!audio) return
            try {
              audio.pause?.()
            } catch {}
          },
          [],
        )
        const playTemplate = React.useCallback(
          async templateId => {
            if (playingTemplateId === templateId) {
              stopTemplate()
              return
            }
            stopTemplate()
            if (typeof Audio === 'undefined') return
            try {
              const token = await getEngineToken()
              const url = `${HTTP_ORIGIN}/voiceprints/sample?id=${encodeURIComponent(templateId)}&token=${encodeURIComponent(token)}`
              const audio = new Audio(url)
              audioRef.current = audio
              audio.onended = () => {
                if (audioRef.current === audio) {
                  audioRef.current = null
                  setPlayingTemplateId(null)
                }
              }
              audio.onerror = () => {
                if (audioRef.current === audio) {
                  audioRef.current = null
                  setPlayingTemplateId(null)
                }
              }
              setPlayingTemplateId(templateId)
              const started = audio.play()
              if (started && typeof started.catch === 'function') {
                started.catch(() => {
                  if (audioRef.current === audio) {
                    audioRef.current = null
                    setPlayingTemplateId(null)
                  }
                })
              }
            } catch {}
          },
          [playingTemplateId, stopTemplate],
        )
        const playPreviewClip = async (previewToken, index) => {
          const key = `preview:${previewToken}:${index}`
          if (playingTemplateId === key) {
            stopTemplate()
            return
          }
          stopTemplate()
          if (typeof Audio === 'undefined') return
          try {
            const token = await getEngineToken()
            const url = `${HTTP_ORIGIN}/voiceprints/preview/clip?preview=${encodeURIComponent(previewToken)}&index=${encodeURIComponent(index)}&token=${encodeURIComponent(token)}`
            const audio = new Audio(url)
            audioRef.current = audio
            audio.onended = () => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingTemplateId(null)
              }
            }
            audio.onerror = () => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingTemplateId(null)
              }
            }
            setPlayingTemplateId(key)
            const started = audio.play()
            if (started && typeof started.catch === 'function') {
              started.catch(() => {
                if (audioRef.current === audio) {
                  audioRef.current = null
                  setPlayingTemplateId(null)
                }
              })
            }
          } catch {}
        }
        return { playingTemplateId, playTemplate, playPreviewClip, stopTemplate }
      }
      function SettingsSpeakers({
        t,
        settings,
        onPatch,
        nameBook,
        onRemoveName,
        speakerIds,
        lookupSpeakerName,
        speakerCountText,
        onMergeSpeaker,
        onVoiceprintRequest,
        voiceprintProfiles,
      }) {
        const [voiceprintNotice, setVoiceprintNotice] = React.useState(null)
        const voiceprintTimer = React.useRef(null)
        const [preview, setPreview] = React.useState(null)
        const [chosenProfileId, setChosenProfileId] = React.useState('')
        const [replaceChoice, setReplaceChoice] = React.useState(null)
        const player = useTemplatePlayer()
        React.useEffect(
          () => () => {
            if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
          },
          [],
        )
        const flashVoiceprint = (text, tone = '#86efac', ttl = 4e3) => {
          if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
          setVoiceprintNotice({ text, tone })
          voiceprintTimer.current = setTimeout(() => setVoiceprintNotice(null), ttl)
        }
        const cancelPreview = () => {
          player.stopTemplate()
          if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
          setVoiceprintNotice(null)
          setPreview(null)
          setReplaceChoice(null)
          setChosenProfileId('')
        }
        const runPlan = async (draft, target = {}) => {
          if (!draft?.token || !onVoiceprintRequest) return
          if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
          setVoiceprintNotice(null)
          setReplaceChoice(null)
          const targetMode = target.newProfile === true ? 'new' : 'profile'
          const targetProfileId =
            target.newProfile === true
              ? null
              : target.profileId
                ? String(target.profileId)
                : (draft.targetProfileId ?? null)
          setPreview(previous =>
            previous && previous.token === draft.token
              ? {
                  ...previous,
                  status: 'planning',
                  plan: null,
                  error: null,
                  excluded: draft.excluded,
                  targetMode,
                  targetProfileId,
                  newTemplate: target.newTemplate === true,
                  replaceTemplateId: target.replaceTemplateId ? String(target.replaceTemplateId) : null,
                }
              : previous,
          )
          const result = await onVoiceprintRequest(draft.speaker, 'plan', {
            token: draft.token,
            exclude: draft.excluded,
            name: draft.name,
            ...(target.profileId ? { profileId: String(target.profileId) } : {}),
            ...(target.newProfile === true ? { newProfile: true } : {}),
            ...(target.replaceTemplateId ? { replaceTemplateId: String(target.replaceTemplateId) } : {}),
            ...(target.newTemplate === true ? { newTemplate: true } : {}),
          })
          const data = result?.data ?? {}
          if (result?.ok) {
            setPreview(previous =>
              previous && previous.token === draft.token
                ? { ...previous, status: 'ready', plan: data, error: null }
                : previous,
            )
            return
          }
          if (data.error === 'template-limit') {
            const profiles = Array.isArray(data.profiles) ? data.profiles : voiceprintProfiles
            const profile = (profiles ?? []).find(item => item.id === data.profileId)
            const candidates = profile
              ? (profile.templates ?? []).filter(template => template.source === (data.source || 'legacy'))
              : []
            if (data.profileId) setChosenProfileId(String(data.profileId))
            setPreview(previous =>
              previous && previous.token === draft.token
                ? {
                    ...previous,
                    status: 'ready',
                    plan: null,
                    error: null,
                    targetMode: 'profile',
                    targetProfileId: data.profileId ?? targetProfileId,
                    newTemplate: target.newTemplate === true,
                  }
                : previous,
            )
            setReplaceChoice({
              speaker: draft.speaker,
              name: draft.name,
              token: draft.token,
              profileId: data.profileId,
              source: data.source,
              templates: candidates,
              newTemplate: target.newTemplate === true,
            })
            return
          }
          if (data.error === 'ambiguous-profile') {
            setPreview(previous =>
              previous && previous.token === draft.token
                ? { ...previous, status: 'ready', plan: null, error: null, targetMode: null, targetProfileId: null }
                : previous,
            )
            return
          }
          if (data.error === 'not-enough-speech') {
            setPreview(previous =>
              previous && previous.token === draft.token
                ? { ...previous, status: 'ready', plan: null, error: 'not-enough-speech' }
                : previous,
            )
            return
          }
          if (data.error === 'preview-expired' || data.error === 'preview-missing') {
            cancelPreview()
            flashVoiceprint(t('voiceprintPreviewExpired'), '#fbbf24')
            return
          }
          setPreview(previous =>
            previous && previous.token === draft.token
              ? { ...previous, status: 'ready', plan: null, error: 'plan-failed' }
              : previous,
          )
          flashVoiceprint(t('voiceprintRememberFailed', { name: draft.name }), '#fbbf24')
        }
        const startPreview = async speaker => {
          const name = lookupSpeakerName(speaker)
          if (!name || !onVoiceprintRequest) return
          if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
          player.stopTemplate()
          setVoiceprintNotice(null)
          setReplaceChoice(null)
          setChosenProfileId('')
          setPreview({
            speaker,
            name,
            status: 'loading',
            clips: [],
            excluded: [],
            plan: null,
            targetMode: null,
            targetProfileId: null,
            newTemplate: false,
          })
          const result = await onVoiceprintRequest(speaker, 'start', {})
          const data = result?.data ?? {}
          if (!result?.ok || !data.token || !Array.isArray(data.clips)) {
            setPreview(null)
            flashVoiceprint(t('voiceprintRememberFailed', { name }), '#fbbf24')
            return
          }
          const matches = (voiceprintProfiles ?? []).filter(item => sameVoiceprintName(item.name, name))
          const targetProfileId = matches.length === 1 ? matches[0].id : null
          setChosenProfileId(targetProfileId ?? matches[0]?.id ?? '')
          const draft = {
            speaker,
            name,
            status: 'ready',
            token: data.token,
            expiresAt: data.expiresAt,
            clips: data.clips,
            totalSeconds: Number(data.totalSeconds ?? 0),
            minEnrollSeconds: Number(data.minEnrollSeconds ?? 3),
            excluded: [],
            plan: null,
            targetMode: targetProfileId ? 'profile' : null,
            targetProfileId,
            newTemplate: false,
            error: null,
          }
          setPreview(draft)
          if (targetProfileId) await runPlan(draft, { profileId: targetProfileId })
        }
        const toggleClip = async index => {
          if (!preview || preview.status !== 'ready') return
          const excluded = preview.excluded.includes(index)
            ? preview.excluded.filter(item => item !== index)
            : [...preview.excluded, index].sort((left, right) => left - right)
          const next = { ...preview, excluded, plan: null, error: null }
          if (next.targetMode !== 'new' && !next.targetProfileId) {
            setPreview(next)
            return
          }
          const target = next.targetMode === 'new' ? { newProfile: true } : { profileId: next.targetProfileId }
          if (next.newTemplate) target.newTemplate = true
          if (next.replaceTemplateId) target.replaceTemplateId = next.replaceTemplateId
          await runPlan(next, target)
        }
        const chooseAddInstead = () => {
          if (!preview) return
          const target = preview.targetMode === 'new' ? { newProfile: true } : { profileId: preview.targetProfileId }
          if (target.newProfile !== true && !target.profileId) target.profileId = chosenProfileId
          if (target.newProfile !== true && !target.profileId) return
          target.newTemplate = true
          void runPlan(preview, target)
        }
        const chooseReplacement = template => {
          if (!preview || !replaceChoice) return
          player.stopTemplate()
          if (replaceChoice.profileId) setChosenProfileId(replaceChoice.profileId)
          void runPlan(preview, {
            profileId: replaceChoice.profileId,
            replaceTemplateId: template.id,
            ...(replaceChoice.newTemplate === true ? { newTemplate: true } : {}),
          })
        }
        const confirmPreview = async () => {
          if (!preview || !preview.plan || preview.status !== 'ready' || !onVoiceprintRequest) return
          const draft = preview
          const target =
            draft.targetMode === 'new'
              ? { newProfile: true }
              : draft.targetProfileId
                ? { profileId: draft.targetProfileId }
                : null
          if (!target) return
          if (draft.newTemplate) target.newTemplate = true
          if (draft.replaceTemplateId) target.replaceTemplateId = draft.replaceTemplateId
          if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
          setVoiceprintNotice(null)
          setPreview(previous =>
            previous && previous.token === draft.token ? { ...previous, status: 'committing' } : previous,
          )
          const result = await onVoiceprintRequest(draft.speaker, 'commit', {
            token: draft.token,
            exclude: draft.excluded,
            name: draft.name,
            ...target,
          })
          const data = result?.data ?? {}
          if (result?.ok) {
            player.stopTemplate()
            setPreview(null)
            setReplaceChoice(null)
            setChosenProfileId('')
            const change = data.change
            const key =
              change === 'updated'
                ? 'voiceprintRememberUpdated'
                : change === 'replaced'
                  ? 'voiceprintRememberReplaced'
                  : 'voiceprintRememberAdded'
            flashVoiceprint(t(key, { name: draft.name }))
            return
          }
          if (data.error === 'preview-stale') {
            setPreview(previous =>
              previous && previous.token === draft.token ? { ...previous, status: 'ready' } : previous,
            )
            flashVoiceprint(t('voiceprintPreviewStale'), '#fbbf24')
            await runPlan(draft, target)
            return
          }
          if (data.error === 'preview-expired' || data.error === 'preview-missing') {
            cancelPreview()
            flashVoiceprint(t('voiceprintPreviewExpired'), '#fbbf24')
            return
          }
          setPreview(previous =>
            previous && previous.token === draft.token ? { ...previous, status: 'ready' } : previous,
          )
          if (data.error === 'template-limit' || data.error === 'ambiguous-profile') {
            await runPlan(draft, target)
            return
          }
          flashVoiceprint(t('voiceprintRememberFailed', { name: draft.name }), '#fbbf24')
        }
        const includedClips = preview
          ? (preview.clips ?? []).filter(clip => !preview.excluded.includes(clip.index))
          : []
        const includedSeconds = includedClips.reduce((sum, clip) => sum + Number(clip.seconds || 0), 0)
        const previewBusy = preview ? preview.status === 'planning' || preview.status === 'committing' : false
        const showTargetChooser = Boolean(
          preview && preview.status === 'ready' && !preview.plan && !replaceChoice && preview.targetMode === null,
        )
        const plan = preview?.plan ?? null
        let planImpact = null
        let planExtra = null
        let planConfirmLabel = null
        if (plan) {
          const targetName = plan.profile?.name ?? preview.name
          const newSeconds = Number(plan.newSeconds ?? includedSeconds).toFixed(1)
          if (plan.merge) {
            planImpact = t('voiceprintPreviewMergeImpact', {
              name: targetName,
              old: Number(plan.merge.oldSeconds).toFixed(1),
              add: Number(plan.merge.newSeconds).toFixed(1),
              total: Number(plan.merge.resultSeconds).toFixed(1),
              share: Math.round(Number(plan.merge.newShare) * 100),
            })
          } else if (plan.action === 'replaced') {
            planImpact = t('voiceprintPreviewReplaceImpact', {
              name: targetName,
              seconds: newSeconds,
              old: Number(plan.replacedTemplate?.seconds ?? 0).toFixed(1),
            })
          } else {
            planImpact = t('voiceprintPreviewAddedImpact', { name: targetName, seconds: newSeconds })
          }
          if (plan.action === 'replaced' && plan.replacedTemplate) {
            planExtra = t('voiceprintPreviewAlsoReplaces', {
              old: Number(plan.replacedTemplate.seconds ?? 0).toFixed(1),
            })
          } else if (plan.action === 'merged' && plan.canAddNew === false) {
            planExtra = t('voiceprintPreviewNoNewSlot')
          }
          planConfirmLabel =
            plan.action === 'merged'
              ? t('voiceprintPreviewConfirmMerge')
              : plan.action === 'replaced'
                ? t('voiceprintPreviewConfirmReplace')
                : t('voiceprintPreviewConfirmAdd')
        }
        const previewBox = preview
          ? h('div', { key: 'voiceprintPreview', style: voiceprintBoxStyle }, [
              h(
                'div',
                { key: 'title', style: { fontSize: 12.5, fontWeight: 600, marginBottom: 4 } },
                t('voiceprintPreviewTitle', { name: preview.name }),
              ),
              h(
                'div',
                { key: 'hint', style: { fontSize: 11, color: '#9aa4b2', lineHeight: 1.5, marginBottom: 8 } },
                t('voiceprintPreviewHint', {
                  count: preview.clips?.length ?? 0,
                  seconds: Number(preview.totalSeconds ?? 0).toFixed(1),
                }),
              ),
              preview.status === 'loading'
                ? h('div', { key: 'loading', style: { fontSize: 12, color: '#9aa4b2' } }, t('voiceprintPreviewLoading'))
                : [
                    h(
                      'div',
                      {
                        key: 'clips',
                        style: {
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          maxHeight: 260,
                          overflowY: 'auto',
                          marginBottom: 8,
                        },
                      },
                      (preview.clips ?? []).map(clip => {
                        const clipKey = `preview:${preview.token}:${clip.index}`
                        const checked = !preview.excluded.includes(clip.index)
                        return h(
                          'div',
                          {
                            key: clip.index,
                            style: {
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 6,
                              fontSize: 11.5,
                              lineHeight: 1.45,
                            },
                          },
                          [
                            h('input', {
                              key: 'include',
                              type: 'checkbox',
                              checked,
                              disabled: previewBusy || preview.status !== 'ready',
                              'aria-label': t('voiceprintPreviewInclude', { index: clip.index + 1 }),
                              onChange: () => void toggleClip(clip.index),
                            }),
                            h(
                              'span',
                              {
                                key: 'meta',
                                style: { flex: '0 0 auto', color: '#9aa4b2', fontVariantNumeric: 'tabular-nums' },
                              },
                              `${fmtTime(clip.t0)}–${fmtTime(clip.t1)} · ${Number(clip.seconds).toFixed(1)}s`,
                            ),
                            h(
                              'span',
                              { key: 'text', style: { flex: 1, minWidth: 120, overflowWrap: 'anywhere' } },
                              clip.text || '…',
                            ),
                            actionButton(
                              player.playingTemplateId === clipKey
                                ? t('voiceprintStopSample')
                                : t('voiceprintPlaySample'),
                              () => void player.playPreviewClip(preview.token, clip.index),
                              { key: 'playPreviewClip', size: 'small' },
                            ),
                          ],
                        )
                      }),
                    ),
                    h(
                      'div',
                      { key: 'selected', style: { fontSize: 11.5, color: '#9aa4b2', marginBottom: 8 } },
                      t('voiceprintPreviewSelected', {
                        count: includedClips.length,
                        seconds: includedSeconds.toFixed(1),
                      }),
                    ),
                    preview.error === 'not-enough-speech'
                      ? h(
                          'div',
                          {
                            key: 'tooShort',
                            role: 'status',
                            style: { fontSize: 11.5, color: '#fbbf24', marginBottom: 8 },
                          },
                          t('voiceprintPreviewTooShort', {
                            seconds: Number(preview.minEnrollSeconds ?? 3).toFixed(0),
                          }),
                        )
                      : null,
                    showTargetChooser
                      ? h(
                          'div',
                          {
                            key: 'choose',
                            style: {
                              borderTop: '1px solid rgba(255,255,255,.1)',
                              paddingTop: 8,
                              marginBottom: 6,
                            },
                          },
                          [
                            h(
                              'div',
                              { key: 'chooseTitle', style: { fontSize: 12, marginBottom: 6 } },
                              t('voiceprintChooseTitle', { name: preview.name }),
                            ),
                            voiceprintProfiles.length > 0
                              ? h(
                                  'div',
                                  {
                                    key: 'existing',
                                    style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 },
                                  },
                                  [
                                    h(
                                      'select',
                                      {
                                        key: 'profileSelect',
                                        value: chosenProfileId,
                                        onChange: event => setChosenProfileId(event.target.value),
                                        style: { ...selectStyle, flex: 1 },
                                      },
                                      [
                                        h('option', { key: 'none', value: '', style: optionStyle }, '—'),
                                        ...voiceprintProfiles.map(profile =>
                                          h(
                                            'option',
                                            { key: profile.id, value: profile.id, style: optionStyle },
                                            t('voiceprintProfileOption', {
                                              name: profile.name,
                                              n: (profile.templates ?? []).length,
                                            }),
                                          ),
                                        ),
                                      ],
                                    ),
                                    actionButton(
                                      t('voiceprintChooseExisting'),
                                      () => void runPlan(preview, { profileId: chosenProfileId }),
                                      {
                                        key: 'chooseExisting',
                                        size: 'small',
                                        disabled: !chosenProfileId || previewBusy,
                                      },
                                    ),
                                  ],
                                )
                              : null,
                            h('div', { key: 'actions', style: { display: 'flex', gap: 6 } }, [
                              actionButton(
                                t('voiceprintChooseNew', { name: preview.name }),
                                () => void runPlan(preview, { newProfile: true }),
                                { key: 'chooseNew', size: 'small', disabled: previewBusy },
                              ),
                              actionButton(t('cancel'), cancelPreview, {
                                key: 'cancelVoiceprintPreview',
                                size: 'small',
                              }),
                            ]),
                          ],
                        )
                      : null,
                    preview.status === 'planning'
                      ? h(
                          'div',
                          {
                            key: 'planning',
                            role: 'status',
                            style: { fontSize: 11.5, color: '#9aa4b2', marginBottom: 6 },
                          },
                          t('voiceprintPreviewPlanning'),
                        )
                      : null,
                    preview.plan
                      ? h(
                          'div',
                          {
                            key: 'plan',
                            style: {
                              borderTop: '1px solid rgba(255,255,255,.1)',
                              paddingTop: 8,
                              marginBottom: 2,
                            },
                          },
                          [
                            h(
                              'div',
                              {
                                key: 'impact',
                                style: {
                                  fontSize: 12,
                                  lineHeight: 1.55,
                                  marginBottom: 6,
                                  color: plan?.merge ? '#fbbf24' : void 0,
                                },
                              },
                              planImpact,
                            ),
                            planExtra
                              ? h(
                                  'div',
                                  {
                                    key: 'extra',
                                    style: { fontSize: 11.5, lineHeight: 1.5, color: '#9aa4b2', marginBottom: 6 },
                                  },
                                  planExtra,
                                )
                              : null,
                            h('div', { key: 'actions', style: { display: 'flex', flexWrap: 'wrap', gap: 6 } }, [
                              actionButton(planConfirmLabel, () => void confirmPreview(), {
                                key: 'confirmVoiceprintPreview',
                                size: 'small',
                                disabled: preview.status !== 'ready',
                              }),
                              plan.action === 'merged' && plan.canAddNew
                                ? actionButton(t('voiceprintPreviewAddInstead'), chooseAddInstead, {
                                    key: 'addVoiceprintInstead',
                                    size: 'small',
                                    disabled: preview.status !== 'ready',
                                  })
                                : null,
                              actionButton(t('cancel'), cancelPreview, {
                                key: 'cancelPreviewPlan',
                                size: 'small',
                                disabled: preview.status === 'committing',
                              }),
                            ]),
                          ],
                        )
                      : null,
                    !preview.plan && preview.status === 'planning'
                      ? h('div', { key: 'cancelPlanning', style: { display: 'flex', gap: 6 } }, [
                          actionButton(t('cancel'), cancelPreview, {
                            key: 'cancelVoiceprintPlanning',
                            size: 'small',
                          }),
                        ])
                      : null,
                    !preview.plan && !showTargetChooser && !replaceChoice && preview.status === 'ready'
                      ? h('div', { key: 'cancelReady', style: { display: 'flex', gap: 6 } }, [
                          actionButton(t('cancel'), cancelPreview, { key: 'cancelVoiceprintReady', size: 'small' }),
                        ])
                      : null,
                  ],
            ])
          : null
        const replaceBox =
          replaceChoice && preview
            ? h('div', { key: 'voiceprintReplaceChoice', style: voiceprintBoxStyle }, [
                h(
                  'div',
                  { key: 'title', style: { fontSize: 12, marginBottom: 6 } },
                  t('voiceprintTemplateLimit', { name: replaceChoice.name, n: replaceChoice.templates.length }),
                ),
                ...replaceChoice.templates.map(template =>
                  h(
                    'div',
                    {
                      key: template.id,
                      style: { display: 'flex', alignItems: 'center', gap: 6, padding: '3px 0', fontSize: 11.5 },
                    },
                    [
                      h('span', { key: 'meta', style: { flex: 1 } }, voiceprintTemplateMetaText(t, template)),
                      template.hasSample
                        ? actionButton(
                            player.playingTemplateId === template.id
                              ? t('voiceprintStopSample')
                              : t('voiceprintPlaySample'),
                            () => void player.playTemplate(template.id),
                            { key: 'playTemplate', size: 'small' },
                          )
                        : h(
                            'span',
                            { key: 'noSample', title: t('voiceprintNoSampleHint'), style: { color: '#9aa4b2' } },
                            t('voiceprintNoSample'),
                          ),
                      actionButton(t('voiceprintReplace'), () => chooseReplacement(template), {
                        key: 'replaceTemplate',
                        size: 'small',
                        disabled: previewBusy,
                      }),
                    ],
                  ),
                ),
                actionButton(t('cancel'), cancelPreview, { key: 'cancelReplace', size: 'small' }),
              ])
            : null
        return h(
          React.Fragment,
          null,
          voiceprintNotice
            ? h(
                'div',
                {
                  role: 'status',
                  'aria-live': 'polite',
                  style: { fontSize: 12, color: voiceprintNotice.tone, marginBottom: 10 },
                },
                voiceprintNotice.text,
              )
            : null,
          previewBox,
          replaceBox,
          h('div', { style: { fontSize: 12, color: '#9aa4b2', margin: '14px 0 8px' } }, t('speakerHint')),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
            h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, t('micExpectedSpeakers')),
            numberInput(
              settings.micExpectedSpeakers ?? 0,
              1,
              0,
              20,
              value => void onPatch({ micExpectedSpeakers: value }),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
            h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, t('remoteExpectedSpeakers')),
            numberInput(
              settings.remoteExpectedSpeakers ?? 0,
              1,
              0,
              20,
              value => void onPatch({ remoteExpectedSpeakers: value }),
            ),
          ),
          h('div', { style: { fontSize: 11, color: '#7f8896', lineHeight: 1.5 } }, t('speakerTrackHint')),
          section(t('tabSpeakers')),
          speakerIds.length === 0
            ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, t('speakerEmpty'))
            : speakerIds.map(speaker =>
                h(
                  'div',
                  {
                    key: domKey('sp', speaker),
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '4px 0',
                      fontSize: 12.5,
                    },
                  },
                  h('span', { style: { minWidth: 120 } }, speakerRefLabel(t, speaker, lookupSpeakerName(speaker))),
                  h('span', { style: { fontSize: 11, opacity: 0.6 } }, speakerCountText(speaker)),
                  h('span', { style: { flex: 1 } }),
                  lookupSpeakerName(speaker) &&
                    hasVoiceprintFor(voiceprintProfiles, lookupSpeakerName(speaker), parseSpeakerRef(speaker).source)
                    ? h(
                        'span',
                        { title: t('voiceprintSavedHint'), style: { fontSize: 11, color: '#86efac' } },
                        t('voiceprintSaved'),
                      )
                    : null,
                  lookupSpeakerName(speaker)
                    ? actionButton(t('previewVoiceprint'), () => void startPreview(speaker), {
                        key: domKey('previewVoice', speaker),
                        size: 'small',
                        title: t('previewVoiceprintHint'),
                      })
                    : null,
                  speakerIds.filter(other => parseSpeakerRef(other).source === parseSpeakerRef(speaker).source).length >
                    1
                    ? h(
                        'select',
                        {
                          value: '',
                          onChange: event => {
                            if (event.target.value) void onMergeSpeaker(speaker, event.target.value)
                          },
                          style: { ...selectStyle, height: 24, fontSize: 11 },
                        },
                        h(
                          'option',
                          { value: '', style: { background: '#1e222c' } },
                          t('speakerMerge', { name: speakerRefLabel(t, speaker, lookupSpeakerName(speaker)) }),
                        ),
                        speakerIds
                          .filter(
                            other =>
                              other !== speaker && parseSpeakerRef(other).source === parseSpeakerRef(speaker).source,
                          )
                          .map(other =>
                            h(
                              'option',
                              {
                                key: other,
                                value: other,
                                style: { background: '#1e222c' },
                              },
                              speakerRefLabel(t, other, lookupSpeakerName(other)),
                            ),
                          ),
                      )
                    : null,
                ),
              ),
          section(t('nameBook')),
          h(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
            nameBook.length === 0
              ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, t('nameBookEmpty'))
              : nameBook.map(name =>
                  h(
                    'span',
                    {
                      key: name,
                      style: {
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        fontSize: 12,
                        padding: '2px 8px',
                        borderRadius: 9,
                        background: 'rgba(255,255,255,.08)',
                      },
                    },
                    name,
                    h(
                      'button',
                      {
                        type: 'button',
                        title: t('removeName'),
                        'aria-label': t('removeName'),
                        onClick: () => void onRemoveName(name),
                        style: {
                          border: 'none',
                          background: 'transparent',
                          color: '#9aa4b2',
                          cursor: 'pointer',
                          fontSize: 13,
                          lineHeight: 1,
                          padding: 0,
                        },
                      },
                      '×',
                    ),
                  ),
                ),
          ),
        )
      }
      function SettingsVoiceprints({ t, settings, onPatch, voiceprintLibrary }) {
        const profiles = voiceprintLibrary.voiceprintProfiles ?? []
        const setProfiles = voiceprintLibrary.setVoiceprintProfiles
        const [notice, setNotice] = React.useState(null)
        const [editingId, setEditingId] = React.useState(null)
        const [editName, setEditName] = React.useState('')
        const [confirming, setConfirming] = React.useState(null)
        const [mergeFromId, setMergeFromId] = React.useState(null)
        const [mergeIntoId, setMergeIntoId] = React.useState('')
        const [mergeName, setMergeName] = React.useState('')
        const player = useTemplatePlayer()
        const applyResult = result => {
          if (result?.data && Array.isArray(result.data.profiles)) setProfiles(result.data.profiles)
          if (result?.ok) {
            setNotice(null)
            return true
          }
          setNotice(t('voiceprintManageFailed'))
          return false
        }
        const post = async (path, body) => applyResult(await postJson(path, body))
        const startRename = profile => {
          setNotice(null)
          setConfirming(null)
          setEditingId(profile.id)
          setEditName(profile.name)
        }
        const commitRename = async () => {
          const name = editName.trim()
          if (!editingId || !name) return
          if (await post('/voiceprints/rename', { id: editingId, name })) setEditingId(null)
        }
        const removeProfile = async id => {
          player.stopTemplate()
          if (await post('/voiceprints/remove', { id })) {
            setConfirming(null)
            if (editingId === id) setEditingId(null)
            if (mergeFromId === id) setMergeFromId(null)
          }
        }
        const removeTemplate = async (profileId, templateId) => {
          player.stopTemplate()
          if (await post('/voiceprints/remove-template', { profileId, templateId })) setConfirming(null)
        }
        const clearAll = async () => {
          if (await post('/voiceprints/clear', {})) {
            setConfirming(null)
            setEditingId(null)
            setMergeFromId(null)
            player.stopTemplate()
          }
        }
        const beginMerge = profile => {
          const target = profiles.find(item => item.id !== profile.id)
          setNotice(null)
          setEditingId(null)
          setConfirming(null)
          setMergeFromId(profile.id)
          setMergeIntoId(target?.id ?? '')
          setMergeName(target?.name ?? '')
        }
        const confirmMerge = async () => {
          if (!mergeFromId || !mergeIntoId) return
          const name = mergeName.trim()
          if (!name) return
          player.stopTemplate()
          if (await post('/voiceprints/merge', { fromId: mergeFromId, intoId: mergeIntoId, name })) {
            setMergeFromId(null)
            setMergeIntoId('')
            setMergeName('')
          }
        }
        const templateRow = (profile, template) =>
          h(
            React.Fragment,
            { key: template.id },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 6,
                  padding: '3px 0 3px 12px',
                  fontSize: 11.5,
                },
              },
              h('span', { style: { flex: '1 1 200px' } }, voiceprintTemplateMetaText(t, template)),
              voiceprintOriginsText(t, template)
                ? h('span', { style: { color: '#9aa4b2' } }, voiceprintOriginsText(t, template))
                : null,
              template.hasSample
                ? actionButton(
                    player.playingTemplateId === template.id ? t('voiceprintStopSample') : t('voiceprintPlaySample'),
                    () => void player.playTemplate(template.id),
                    { key: `play-${template.id}`, size: 'small' },
                  )
                : h(
                    'span',
                    { title: t('voiceprintNoSampleHint'), style: { color: '#9aa4b2', fontSize: 11 } },
                    t('voiceprintNoSample'),
                  ),
              actionButton(
                t('voiceprintDeleteTemplate'),
                () => setConfirming({ kind: 'template', profileId: profile.id, templateId: template.id }),
                { key: `delete-template-${template.id}`, size: 'small' },
              ),
            ),
            confirming?.kind === 'template' && confirming.templateId === template.id
              ? h(
                  'div',
                  { style: { ...voiceprintBoxStyle, marginLeft: 12 } },
                  h('div', { style: { marginBottom: 6 } }, t('voiceprintConfirmDeleteTemplate')),
                  actionButton(t('confirm'), () => void removeTemplate(profile.id, template.id), {
                    key: `confirm-delete-template-${template.id}`,
                    size: 'small',
                  }),
                  ' ',
                  actionButton(t('cancel'), () => setConfirming(null), {
                    key: `cancel-delete-template-${template.id}`,
                    size: 'small',
                  }),
                )
              : null,
          )
        const mergePanel = profile =>
          mergeFromId === profile.id
            ? h('div', { style: voiceprintBoxStyle }, [
                h(
                  'div',
                  { key: 'title', style: { fontSize: 12, marginBottom: 6 } },
                  t('voiceprintMergeFrom', { name: profile.name }),
                ),
                h('div', { key: 'target', style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 } }, [
                  h('span', { key: 'label', style: { fontSize: 11, color: '#9aa4b2' } }, t('voiceprintMergeTarget')),
                  h(
                    'select',
                    {
                      key: 'select',
                      value: mergeIntoId,
                      onChange: event => {
                        const id = event.target.value
                        setMergeIntoId(id)
                        const target = profiles.find(item => item.id === id)
                        if (target) setMergeName(target.name)
                      },
                      style: { ...selectStyle, flex: 1 },
                    },
                    profiles
                      .filter(item => item.id !== profile.id)
                      .map(item => h('option', { key: item.id, value: item.id, style: optionStyle }, item.name)),
                  ),
                ]),
                h('div', { key: 'name', style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 } }, [
                  h('span', { key: 'label', style: { fontSize: 11, color: '#9aa4b2' } }, t('voiceprintMergeNameLabel')),
                  h('input', {
                    key: 'input',
                    value: mergeName,
                    onChange: event => setMergeName(event.target.value),
                    style: { ...selectStyle, flex: 1, padding: '0 6px' },
                  }),
                ]),
                h(
                  'div',
                  { key: 'hint', style: { fontSize: 11, color: '#9aa4b2', marginBottom: 6 } },
                  t('voiceprintMergeHint'),
                ),
                h('div', { key: 'actions', style: { display: 'flex', gap: 6 } }, [
                  actionButton(t('voiceprintMergeConfirm'), () => void confirmMerge(), {
                    key: 'confirmMerge',
                    size: 'small',
                    disabled: !mergeIntoId || !mergeName.trim(),
                  }),
                  actionButton(t('cancel'), () => setMergeFromId(null), { key: 'cancelMerge', size: 'small' }),
                ]),
              ])
            : null
        return h(
          React.Fragment,
          null,
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, margin: '14px 0 4px' } },
            h('input', {
              type: 'checkbox',
              checked: settings.voiceprintMatching === true,
              onChange: event => void onPatch({ voiceprintMatching: event.target.checked }),
            }),
            h('span', null, t('voiceprintMatchingLabel')),
          ),
          h(
            'div',
            { style: { fontSize: 11, color: '#7f8896', lineHeight: 1.5, marginBottom: 10 } },
            t('voiceprintMatchingHint'),
          ),
          h(
            'div',
            { style: { fontSize: 11, color: '#7f8896', lineHeight: 1.5, marginBottom: 10 } },
            t('voiceprintTabHint'),
          ),
          notice
            ? h(
                'div',
                { role: 'status', 'aria-live': 'polite', style: { fontSize: 12, color: '#fbbf24', marginBottom: 10 } },
                notice,
              )
            : null,
          profiles.length === 0
            ? h('div', { style: { fontSize: 12, color: '#9aa4b2', margin: '12px 0' } }, t('voiceprintEmpty'))
            : null,
          profiles.map(profile =>
            h(
              'div',
              {
                key: profile.id,
                style: { borderBottom: '1px solid rgba(127,127,127,.18)', padding: '8px 0' },
              },
              editingId === profile.id
                ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
                    h('input', {
                      key: 'name',
                      value: editName,
                      onChange: event => setEditName(event.target.value),
                      style: { ...selectStyle, flex: 1, padding: '0 6px' },
                      onKeyDown: event => {
                        if (event.key === 'Enter') void commitRename()
                        if (event.key === 'Escape') setEditingId(null)
                      },
                    }),
                    actionButton(t('voiceprintSave'), () => void commitRename(), { key: 'saveRename', size: 'small' }),
                    actionButton(t('cancel'), () => setEditingId(null), { key: 'cancelRename', size: 'small' }),
                  ])
                : h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
                    h('strong', { style: { fontSize: 13 } }, profile.name),
                    h(
                      'span',
                      { style: { fontSize: 11, color: '#9aa4b2' } },
                      t('voiceprintProfileMeta', {
                        n: (profile.templates ?? []).length,
                        at: formatVoiceprintDate(profile.updatedAt),
                      }),
                    ),
                    h('span', { style: { flex: 1 } }),
                    actionButton(t('voiceprintRename'), () => startRename(profile), {
                      key: `rename-${profile.id}`,
                      size: 'small',
                    }),
                    profiles.length > 1
                      ? actionButton(t('voiceprintMerge'), () => beginMerge(profile), {
                          key: `merge-${profile.id}`,
                          size: 'small',
                        })
                      : null,
                    actionButton(
                      t('voiceprintDeleteProfile'),
                      () =>
                        setConfirming({
                          kind: 'profile',
                          profileId: profile.id,
                          name: profile.name,
                          n: (profile.templates ?? []).length,
                        }),
                      { key: `delete-profile-${profile.id}`, size: 'small' },
                    ),
                  ),
              confirming?.kind === 'profile' && confirming.profileId === profile.id
                ? h(
                    'div',
                    { style: voiceprintBoxStyle },
                    h(
                      'div',
                      { style: { marginBottom: 6 } },
                      t('voiceprintConfirmDeleteProfile', { name: profile.name, n: (profile.templates ?? []).length }),
                    ),
                    actionButton(t('confirm'), () => void removeProfile(profile.id), {
                      key: `confirm-delete-profile-${profile.id}`,
                      size: 'small',
                    }),
                    ' ',
                    actionButton(t('cancel'), () => setConfirming(null), {
                      key: `cancel-delete-profile-${profile.id}`,
                      size: 'small',
                    }),
                  )
                : null,
              mergePanel(profile),
              ...(profile.templates ?? []).map(template => templateRow(profile, template)),
            ),
          ),
          profiles.length > 0
            ? h('div', { style: { marginTop: 12 } }, [
                actionButton(t('voiceprintClear'), () => setConfirming({ kind: 'clear' }), {
                  key: 'clearVoiceprints',
                  size: 'small',
                }),
                confirming?.kind === 'clear'
                  ? h(
                      'div',
                      { key: 'confirmClearBox', style: voiceprintBoxStyle },
                      h('div', { style: { marginBottom: 6 } }, t('voiceprintConfirmClear')),
                      actionButton(t('confirm'), () => void clearAll(), {
                        key: 'confirmClearVoiceprints',
                        size: 'small',
                      }),
                      ' ',
                      actionButton(t('cancel'), () => setConfirming(null), {
                        key: 'cancelClearVoiceprints',
                        size: 'small',
                      }),
                    )
                  : null,
              ])
            : null,
        )
      }
      const writeClipboard = async text => {
        if (!text || !navigator.clipboard) return false
        try {
          await navigator.clipboard.writeText(text)
          return true
        } catch {
          return false
        }
      }
      function useNoticeBoard() {
        const [events, setEvents] = React.useState([])
        const push = React.useCallback(notice => {
          setEvents(previous => {
            const next = previous.filter(item => item.key !== notice.key)
            next.push(notice)
            return next.slice(-20)
          })
        }, [])
        const clear = React.useCallback(key => setEvents(previous => previous.filter(item => item.key !== key)), [])
        return React.useMemo(() => ({ events, push, clear }), [events, push, clear])
      }
      function useSettings() {
        const [settings, setSettings] = React.useState(initialClientSettings)
        React.useEffect(() => {
          void getJson('/settings').then(value => {
            if (value) setSettings(value)
          })
        }, [])
        const targets = Array.isArray(settings.translateTo)
          ? settings.translateTo
          : settings.translateTo && settings.translateTo !== 'off'
            ? [settings.translateTo]
            : []
        const patchSettings = async patch => {
          setSettings(previous => ({ ...previous, ...patch }))
          try {
            const response = await engineRequest('/settings', {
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
        return { settings, targets, patchSettings, toggleTarget }
      }
      function useVoiceprintLibrary() {
        const [voiceprintProfiles, setVoiceprintProfiles] = React.useState([])
        const loadVoiceprints = React.useCallback(async () => {
          const value = await getJson('/voiceprints')
          if (value) setVoiceprintProfiles(Array.isArray(value.profiles) ? value.profiles : [])
        }, [])
        React.useEffect(() => {
          void loadVoiceprints()
        }, [loadVoiceprints])
        return { voiceprintProfiles, setVoiceprintProfiles, loadVoiceprints }
      }
      function relatedVoiceprintCount(profiles, selectedIds) {
        const ids = (selectedIds ?? []).filter(Boolean)
        if (ids.length === 0) return 0
        let count = 0
        for (const profile of profiles ?? []) {
          for (const template of profile.templates ?? []) {
            const hit = (template.origins ?? []).some(origin => {
              const meetingId = origin?.meetingId
              return typeof meetingId === 'string' && ids.some(id => meetingId === id || meetingId.startsWith(`${id}/`))
            })
            if (hit) count += 1
          }
        }
        return count
      }
      function useMeetingBook(t, tab, setTab, notices, voiceprints) {
        const [history, setHistory] = React.useState(null)
        const [viewing, setViewing] = React.useState(null)
        const [selected, setSelected] = React.useState({})
        const [confirming, setConfirming] = React.useState(false)
        const loadHistory = React.useCallback(async () => {
          const value = await getJson('/meetings')
          setHistory(value ? (value.meetings ?? []) : [])
        }, [])
        const loadMeeting = React.useCallback(
          async (id, options = {}) => {
            try {
              const response = await engineRequest(`/meetings/${encodeURIComponent(id)}`, {
                cache: 'no-store',
              })
              if (!response.ok) return null
              const value = await response.json()
              const next = {
                id,
                captions: value.captions ?? [],
                minutes: value.minutes ?? '',
                audit: value.audit ?? null,
                // The engine's transient first-pass preview for this meeting, if
                // its independent verification is still running.
                preview: value.preview ?? null,
                // A re-cut knows the original it came from; an original knows the
                // re-cut inside its directory, if one exists.
                recutOf: (value.meeting && value.meeting.recutOf) || null,
                recutId: (value.meeting && value.meeting.recutId) || null,
              }
              setViewing(next)
              if (options.open === true) setTab('transcript')
              return next.minutes
            } catch {
              return null
            }
          },
          [setTab],
        )
        const deleteSelected = async removeVoiceprints => {
          const ids = Object.keys(selected).filter(id => selected[id])
          if (ids.length === 0) return
          const result = await postJson(
            '/meetings/delete',
            removeVoiceprints ? { ids, deleteVoiceprints: true } : { ids },
          )
          if (!result.ok) {
            const code = String((result.data && result.data.error) || '')
            const reason = /^stop the /.test(code) ? t('reasonBusy') : code || t('reasonBusy')
            notices.push(eventNotice('deleteNotice', t('deleteFailed', { reason }), 'error'))
            setConfirming(false)
            return
          }
          setSelected({})
          setConfirming(false)
          const deleted = new Set(result.data.deleted || ids)
          if (viewing && (deleted.has(viewing.id) || (viewing.recutOf && deleted.has(viewing.recutOf))))
            setViewing(null)
          void loadHistory()
          void voiceprints?.loadVoiceprints()
        }
        const toggleAll = () => {
          const ids = (history || []).map(item => item.id)
          const picked = ids.filter(id => selected[id])
          if (picked.length === ids.length) {
            setSelected({})
            return
          }
          const next = {}
          for (const id of ids) next[id] = true
          setSelected(next)
        }
        const openMeeting = React.useCallback(id => void loadMeeting(id, { open: true }), [loadMeeting])
        React.useEffect(() => {
          void loadHistory()
        }, [loadHistory])
        React.useEffect(() => {
          if (tab === 'history') void loadHistory()
        }, [tab, loadHistory])
        return {
          history,
          viewing,
          setViewing,
          selected,
          setSelected,
          confirming,
          setConfirming,
          loadHistory,
          loadMeeting,
          openMeeting,
          toggleAll,
          deleteSelected,
        }
      }
      const MINUTES_TIMEOUT_MS = 20 * 60 * 1e3
      function useMinutes(t, tab, state, viewing, loadMeeting, notices) {
        const [minutes, setMinutes] = React.useState(null)
        const [audit, setAudit] = React.useState(null)
        const pushNotice = notices.push
        const clearNotice = notices.clear
        const [pending, setPending] = React.useState(null)
        const requestLock = React.useRef(false)
        const pendingAt = pending ? pending.at : null
        const loadMinutes = React.useCallback(async () => {
          const value = await getJson('/minutes')
          const text = (value && value.minutes) || ''
          setMinutes(text)
          setAudit((value && value.audit) || null)
          return text
        }, [])
        const refreshMinutes = React.useCallback(() => {
          if (viewing) void loadMeeting(viewing.id)
          else void loadMinutes()
        }, [viewing, loadMeeting, loadMinutes])
        const previewId = state.minutesPreview ? state.minutesPreview.id : null
        const seenPreview = React.useRef(null)
        React.useEffect(() => {
          const previous = seenPreview.current
          seenPreview.current = previewId
          if (previous !== null && previewId === null) refreshMinutes()
        }, [previewId, refreshMinutes])
        const requestMinutes = React.useCallback(async () => {
          if (requestLock.current) return
          const before = viewing ? viewing.minutes : minutes
          const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
          const at = Date.now()
          requestLock.current = true
          clearNotice('minutesHint')
          setPending({ at, before, seen: false })
          try {
            const response = await engineRequest('/minutes/generate', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(viewing ? { id: viewing.id } : {}),
            })
            if (response.status === 409) {
              setPending({ at, before, seen: true })
              return
            }
            if (!response.ok) {
              let detail = ''
              try {
                detail = (await response.json()).error || ''
              } catch {}
              setPending(null)
              pushNotice(eventNotice('minutesHint', detail || 'HTTP ' + response.status, 'error', { meetingId }))
              return
            }
          } catch (error) {
            setPending(null)
            pushNotice(eventNotice('minutesHint', String((error && error.message) || error), 'error', { meetingId }))
          } finally {
            requestLock.current = false
          }
        }, [viewing, minutes, state.dir, pushNotice, clearNotice])
        const copyMinutes = () => {
          const source = viewing ? viewing.minutes : minutes
          void writeClipboard(String(source || ''))
        }
        React.useEffect(() => {
          if (!pending) return
          const error = state.minutesError
          if (error && (error.at ?? 0) >= pending.at) {
            pushNotice(
              eventNotice('minutesHint', t('minutesFailed'), 'error', {
                meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
              }),
            )
            setPending(null)
            return
          }
          if (state.minutesGenerating) {
            if (!pending.seen) setPending({ ...pending, seen: true })
            return
          }
          const source = viewing ? viewing.minutes : minutes
          if (pending.seen || (source !== null && source !== pending.before)) {
            setPending(null)
            clearNotice('minutesHint')
            refreshMinutes()
          }
        }, [
          state.minutesGenerating,
          state.minutesError,
          pending,
          minutes,
          viewing,
          state.dir,
          refreshMinutes,
          pushNotice,
          clearNotice,
        ])
        React.useEffect(() => {
          if (pendingAt === null) return void 0
          const id = setTimeout(() => {
            pushNotice(
              eventNotice('minutesHint', t('minutesTimeout'), 'error', {
                meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
              }),
            )
            setPending(null)
          }, MINUTES_TIMEOUT_MS)
          return () => clearTimeout(id)
        }, [pendingAt, viewing, state.dir, t, pushNotice])
        React.useEffect(() => {
          if (tab !== 'minutes' || !viewing) return void 0
          void loadMeeting(viewing.id)
          if (!state.minutesGenerating) return void 0
          const id = setInterval(() => {
            void loadMeeting(viewing.id)
          }, 2e3)
          return () => clearInterval(id)
        }, [tab, viewing && viewing.id, state.minutesGenerating, previewId, loadMeeting])
        React.useEffect(() => {
          if (tab !== 'minutes' || viewing) return void 0
          void loadMinutes()
          const id = setInterval(() => {
            void loadMinutes()
          }, 3e3)
          return () => clearInterval(id)
        }, [tab, loadMinutes])
        return {
          minutes,
          audit,
          loadMinutes,
          requestMinutes,
          refreshMinutes,
          copyMinutes,
          busy: Boolean(pending) || state.minutesGenerating === true,
        }
      }
      function useSpeakers(t, viewing, loadMeeting, notices, state, voiceprints) {
        const [nameBook, setNameBook] = React.useState([])
        const [speakerMenu, setSpeakerMenu] = React.useState(null)
        const [renaming, setRenaming] = React.useState(null)
        const [confirmDiarizeDelete, setConfirmDiarizeDelete] = React.useState(false)
        const voiceprintProfiles = voiceprints.voiceprintProfiles
        const setVoiceprintProfiles = voiceprints.setVoiceprintProfiles
        const pushNotice = notices.push
        const clearNotice = notices.clear
        const loadRegistry = React.useCallback(async () => {
          const value = await getJson('/speakers/registry')
          if (value) setNameBook(value.names ?? [])
        }, [])
        React.useEffect(() => {
          void loadRegistry()
        }, [loadRegistry])
        const removeName = async name => {
          const value = await postAction('/speakers/registry/remove', { name })
          if (value) {
            setNameBook(value.names ?? [])
            pushNotice(eventNotice('voiceprintNotice', t('voiceprintRemoved', { name }), 'info'))
          }
        }
        const voiceprintRequest = async (speakerRef, phase, options = {}) => {
          const parsed = parseSpeakerRef(speakerRef)
          const path =
            phase === 'plan'
              ? '/voiceprints/preview/plan'
              : phase === 'commit'
                ? '/voiceprints/preview/commit'
                : '/voiceprints/preview'
          const result = await postJson(path, {
            ...(viewing ? { id: viewing.id } : {}),
            speaker: parsed.speaker,
            source: parsed.source,
            ...(options.token ? { token: options.token } : {}),
            ...(options.name != null ? { name: options.name } : {}),
            ...(options.exclude != null ? { exclude: options.exclude } : {}),
            ...(options.profileId ? { profileId: options.profileId } : {}),
            ...(options.newProfile ? { newProfile: true } : {}),
            ...(options.replaceTemplateId ? { replaceTemplateId: options.replaceTemplateId } : {}),
            ...(options.newTemplate ? { newTemplate: true } : {}),
          })
          if (result.data && Array.isArray(result.data.profiles)) setVoiceprintProfiles(result.data.profiles)
          return result
        }
        const renamingRef = React.useRef(null)
        React.useEffect(() => {
          renamingRef.current = renaming
        }, [renaming])
        const commitRename = React.useCallback(async () => {
          const target = renamingRef.current
          if (!target) return
          await postAction('/speakers/rename', {
            id: viewing ? viewing.id : void 0,
            speaker: target.speaker,
            source: target.source,
            name: target.value,
          })
          setRenaming(null)
          void loadRegistry()
          if (viewing) void loadMeeting(viewing.id, { open: true })
        }, [viewing, loadRegistry, loadMeeting])
        const renameInput = React.useCallback(value => setRenaming(previous => ({ ...previous, value })), [])
        const cancelRename = React.useCallback(() => setRenaming(null), [])
        const openSpeakerMenu = React.useCallback((caption, event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          const width = 250
          const height = 200
          setSpeakerMenu({
            id: caption.id,
            key: speakerKeyOf(caption),
            source: sourceOfCaption(caption),
            x: Math.max(8, Math.min(rect.left, (window.innerWidth || 1200) - width - 8)),
            y: Math.max(8, Math.min(rect.bottom + 4, (window.innerHeight || 800) - height - 8)),
          })
        }, [])
        const diarizeNow = async () => {
          setConfirmDiarizeDelete(false)
          setSpeakerMenu(null)
          clearNotice('speakerNotice')
          const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
          try {
            const response = await engineRequest('/diarize', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(viewing ? { id: viewing.id } : {}),
            })
            if (!response.ok) {
              let code = ''
              try {
                code = (await response.json()).error || ''
              } catch {}
              if (code === 'diarization-model-missing') {
                pushNotice(eventNotice('speakerNotice', t('diarizeNoModel'), 'warning', { meetingId }))
              } else if (code === 'meeting-recording' || code === 'stop the meeting first') {
                pushNotice(eventNotice('speakerNotice', t('reasonRecording'), 'warning', { meetingId }))
              } else {
                pushNotice(eventNotice('speakerNotice', t('diarizeFailed'), 'error', { meetingId }))
              }
            }
          } catch {
            pushNotice(eventNotice('speakerNotice', t('diarizeFailed'), 'error', { meetingId }))
          }
        }
        const matchVoiceprints = async () => {
          clearNotice('speakerNotice')
          const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
          const result = await postJson('/voiceprints/match', viewing ? { id: viewing.id } : {})
          if (!result.ok) {
            pushNotice(eventNotice('speakerNotice', t('voiceprintMatchFailed'), 'warning', { meetingId }))
            return
          }
          if ((result.data.profiles ?? 0) === 0) {
            pushNotice(eventNotice('speakerNotice', t('voiceprintNoProfiles'), 'info', { meetingId }))
            return
          }
          pushNotice(
            eventNotice(
              'speakerNotice',
              t('voiceprintMatchDone', { matched: result.data.matched ?? 0, total: result.data.total ?? 0 }),
              result.data.matched > 0 ? 'success' : 'info',
              { meetingId },
            ),
          )
          if (viewing) void loadMeeting(viewing.id, { open: true })
        }
        const deleteDiarization = async () => {
          setConfirmDiarizeDelete(false)
          setSpeakerMenu(null)
          await postAction('/diarize/delete', viewing ? { id: viewing.id } : {})
          if (viewing) void loadMeeting(viewing.id)
        }
        const assignSpeaker = async (captionId, speaker, source = null) => {
          setSpeakerMenu(null)
          await postAction('/speakers/assign', {
            ...(viewing ? { id: viewing.id } : {}),
            captionId,
            speaker,
            source,
          })
          if (viewing) void loadMeeting(viewing.id)
        }
        const mergeSpeaker = async (from, to, sourceHint = null) => {
          setSpeakerMenu(null)
          const left = typeof from === 'string' ? parseSpeakerRef(from) : { source: sourceHint, speaker: Number(from) }
          const right = typeof to === 'string' ? parseSpeakerRef(to) : { source: left.source, speaker: Number(to) }
          if (left.source !== right.source) return
          await postAction('/speakers/merge', {
            ...(viewing ? { id: viewing.id } : {}),
            from: left.speaker,
            to: right.speaker,
            source: left.source,
          })
          if (viewing) void loadMeeting(viewing.id)
        }
        const startRename = (captionId, key, value) => {
          setSpeakerMenu(null)
          const { source, speaker } = parseSpeakerRef(key)
          setRenaming({ id: captionId, speaker, source, value })
        }
        return {
          nameBook,
          speakerMenu,
          setSpeakerMenu,
          renaming,
          setRenaming,
          confirmDiarizeDelete,
          setConfirmDiarizeDelete,
          removeName,
          commitRename,
          renameInput,
          cancelRename,
          openSpeakerMenu,
          voiceprintRequest,
          voiceprintCount: voiceprintProfiles.length,
          voiceprintProfiles,
          matchVoiceprints,
          diarizeNow,
          deleteDiarization,
          assignSpeaker,
          mergeSpeaker,
          startRename,
        }
      }
      const REFINE_TIMEOUT_MS = 60 * 60 * 1e3
      function useJobs(t, viewing, loadMeeting, loadHistory, targets, state, notices) {
        const [refinePending, setRefinePending] = React.useState(null)
        const [recutPending, setRecutPending] = React.useState(false)
        const recutInFlight = React.useRef(false)
        const recutting = state.recutting === true || recutPending
        const refinePendingAt = refinePending ? refinePending.at : null
        const refinePendingId = refinePending ? refinePending.id : null
        const pushNotice = notices.push
        const clearNotice = notices.clear
        const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
        const refineErrorText = code =>
          ({
            'already-refining': t('refineAlready'),
            'already-diarizing': t('reasonDiarizing'),
            'already-recutting': t('reasonRecutting'),
            'meeting-recording': t('refineRecording'),
            'whisper-missing': t('refineNoModel'),
            'no-meeting': t('refineNoCaptions'),
            'no-audio': t('refineNoAudio'),
            'no-such-meeting': t('refineNoMeeting'),
          })[code] ?? String(code || 'engine error')
        const refineNow = async () => {
          clearNotice('refineNotice')
          const target = viewing ? viewing.id : null
          const result = await postJson('/refine', target ? { id: target } : {})
          if (!result.ok) {
            pushNotice(
              eventNotice('refineNotice', t('refineNote', { reason: refineErrorText(result.data.error) }), 'error', {
                meetingId: target,
              }),
            )
            return
          }
          setRefinePending({ id: target, revAt: state.refineRev ?? 0, at: Date.now() })
        }
        React.useEffect(() => {
          if (!refinePending) return
          if ((state.refineRev ?? 0) <= refinePending.revAt) return
          const target = refinePending.id
          const skipped = state.skipped
          const failed = skipped && skipped.code === 'failed' && (!target || meetingKeyOf(skipped.dir) === target)
          setRefinePending(null)
          if (failed) return
          pushNotice(
            eventNotice('refineNotice', target ? t('refineDone', { id: target }) : t('refineDoneCurrent'), 'success', {
              meetingId: target,
            }),
          )
          if (target) void loadMeeting(target)
          void loadHistory()
        }, [state.refineRev, state.refining, state.skipped, refinePending, loadMeeting, loadHistory, t, pushNotice])
        React.useEffect(() => {
          if (refinePendingAt === null) return void 0
          const id = setTimeout(() => {
            setRefinePending(null)
            pushNotice(eventNotice('refineNotice', t('refineFailed'), 'error', { meetingId: refinePendingId }))
          }, REFINE_TIMEOUT_MS)
          return () => clearTimeout(id)
        }, [refinePendingAt, refinePendingId, t, pushNotice])
        const retryTranslations = () => {
          void engineRequest('/translate/retry', { method: 'POST' })
            .then(() => engineRefreshSoon())
            .catch(() => {})
        }
        const retranslateErrorText = code =>
          ({
            'meeting-recording': t('retranslateRecording'),
            'nothing-to-translate': t('retranslateNothing'),
            'no-targets': t('retranslateNoTargets'),
            'already-running': t('retranslateAlready'),
          })[code] ?? String(code || 'engine error')
        const startRetranslate = async () => {
          clearNotice('retranslateNote')
          const body = viewing ? { id: viewing.id, langs: targets } : { langs: targets }
          const result = await postJson('/translate/retranslate/start', body)
          if (!result.ok) {
            pushNotice(
              eventNotice(
                'retranslateNote',
                t('retranslateNote', { reason: retranslateErrorText(result.data.error) }),
                'warning',
                { meetingId },
              ),
            )
            return
          }
          engineRefreshSoon()
        }
        const cancelRetranslate = () => {
          const jobId = state.retranslate?.jobId
          void engineRequest('/translate/retranslate/cancel', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(jobId ? { jobId } : {}),
          })
            .then(() => engineRefreshSoon())
            .catch(() => {})
        }
        const recutNow = async () => {
          if (recutInFlight.current) return
          recutInFlight.current = true
          setRecutPending(true)
          clearNotice('recutNote')
          try {
            const result = await postJson('/recut', viewing ? { id: viewing.id } : {})
            if (!result.ok) {
              if (result.data && result.data.error === 'already-recutting') {
                pushNotice(eventNotice('recutNote', t('reasonRecutting'), 'info', { meetingId }))
                engineRefreshSoon()
                return
              }
              pushNotice(eventNotice('recutNote', t('recutFailed'), 'error', { meetingId }))
              return
            }
            const payload = result.data
            if (payload.available === false) {
              const why = { restart: 'recutNeedsRestart', 'no-engine': 'recutNoEngine' }
              pushNotice(eventNotice('recutNote', t(why[payload.reason] ?? 'recutNoModel'), 'warning', { meetingId }))
              return
            }
            if (!payload.id) {
              pushNotice(eventNotice('recutNote', t('recutFailed'), 'error', { meetingId }))
              return
            }
            pushNotice(eventNotice('recutNote', t('recutDone', { id: payload.id }), 'success'))
            const ai = payload.aiCorrections
            if (ai && Number(ai.missed) > 0) {
              pushNotice(eventNotice('recutAiMissed', t('recutAiMissed', { n: ai.missed }), 'info', { ttl: 2e4 }))
            }
            void loadHistory()
            void loadMeeting(payload.id)
          } finally {
            setRecutPending(false)
            recutInFlight.current = false
          }
        }
        return { retryTranslations, refineNow, startRetranslate, cancelRetranslate, recutNow, recutting }
      }
      function useTranscriptView(t, tab, state, viewing, captions, setTab) {
        const [search, setSearch] = React.useState('')
        const [matchIndex, setMatchIndex] = React.useState(0)
        const [highlight, setHighlight] = React.useState(null)
        const [showRefined, setShowRefined] = React.useState(false)
        const [openRefined, setOpenRefined] = React.useState({})
        const [playingId, setPlayingId] = React.useState(null)
        const audioRef = React.useRef(null)
        const jumpTimers = React.useRef([])
        const query = search.trim().toLowerCase()
        const occurrences = []
        if (query) {
          for (const caption of captions) {
            const text = displayText(caption).toLowerCase()
            let at = text.indexOf(query)
            while (at >= 0) {
              occurrences.push({ id: caption.id, at })
              at = text.indexOf(query, at + query.length)
            }
          }
        }
        const safeMatchIndex = occurrences.length > 0 ? Math.min(matchIndex, occurrences.length - 1) : 0
        const currentMatchId = occurrences.length > 0 ? occurrences[safeMatchIndex].id : null
        const showSearch = tab === 'transcript' && captions.length > 0
        const clipMeetingId = () => {
          if (viewing) return viewing.id
          if (!state.dir) return null
          return String(state.dir).split(/[\\/]/).pop() || null
        }
        const stopPlayback = () => {
          const audio = audioRef.current
          if (audio) {
            audio.onended = null
            audio.onerror = null
            try {
              audio.pause()
            } catch {}
            audio.removeAttribute?.('src')
            try {
              audio.load()
            } catch {}
          }
          audioRef.current = null
          setPlayingId(null)
        }
        const playCaption = React.useCallback(
          async caption => {
            if (playingId === caption.id) {
              stopPlayback()
              return
            }
            const id = clipMeetingId()
            if (!id) return
            stopPlayback()
            const token = await getEngineToken()
            const url =
              `${HTTP_ORIGIN}/meetings/${encodeURIComponent(id)}/clip?t0=${encodeURIComponent(caption.t0)}&t1=${encodeURIComponent(caption.t1)}` +
              (sourceOfCaption(caption) ? `&source=${encodeURIComponent(sourceOfCaption(caption))}` : '') +
              `&token=${encodeURIComponent(token)}`
            const audio = new Audio(url)
            audioRef.current = audio
            audio.onended = () => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingId(null)
              }
            }
            audio.onerror = () => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingId(null)
              }
            }
            setPlayingId(caption.id)
            const started = audio.play()
            if (started && typeof started.catch === 'function') {
              started.catch(() => {
                if (audioRef.current === audio) {
                  audioRef.current = null
                  setPlayingId(null)
                }
              })
            }
          },
          [playingId, viewing, state.dir],
        )
        const jump = segmentId => {
          setTab('transcript')
          setHighlight(segmentId)
          jumpTimers.current.push(
            setTimeout(() => {
              const node = document.getElementById(domKey('mtg', segmentId))
              if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center', behavior: 'smooth' })
            }, 60),
            setTimeout(() => setHighlight(null), 2200),
          )
        }
        const stepMatch = delta => {
          if (occurrences.length === 0) return
          setMatchIndex((safeMatchIndex + delta + occurrences.length) % occurrences.length)
        }
        const updateSearch = value => {
          setSearch(value)
          setMatchIndex(0)
        }
        const toggleRefined = React.useCallback(
          id => setOpenRefined(previous => ({ ...previous, [id]: !previous[id] })),
          [],
        )
        const copyTranscript = () =>
          void writeClipboard(captions.map(c => `[${fmtTime(c.t0)}] ${displayText(c)}`).join('\n'))
        React.useEffect(() => {
          setOpenRefined({})
          stopPlayback()
          return () => {
            const audio = audioRef.current
            if (audio) {
              try {
                audio.pause()
              } catch {}
            }
            audioRef.current = null
          }
        }, [viewing && viewing.id, state.dir])
        React.useEffect(() => {
          const timers = jumpTimers.current
          return () => {
            for (const timer of timers) clearTimeout(timer)
          }
        }, [])
        React.useEffect(() => {
          if (!query || occurrences.length === 0) return
          const node = document.getElementById(domKey('mtg', occurrences[safeMatchIndex].id))
          if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }, [matchIndex, query])
        return {
          query,
          occurrences,
          safeMatchIndex,
          currentMatchId,
          showSearch,
          search,
          updateSearch,
          stepMatch,
          highlight,
          jump,
          playingId,
          playCaption,
          showRefined,
          setShowRefined,
          openRefined,
          toggleRefined,
          copyTranscript,
        }
      }
      function usePanel(t, state) {
        const [showSettings, setShowSettings] = React.useState(false)
        const [settingsTab, setSettingsTab] = React.useState('models')
        const [downloadNote, setDownloadNote] = React.useState(null)
        const downloadPart = async part => {
          if (state.status === 'offline') {
            setDownloadNote(t('engineOfflineHint'))
            return
          }
          try {
            const response = await engineRequest('/models/download', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ [part]: true }),
            })
            if (!response.ok) setDownloadNote(`HTTP ${response.status}`)
          } catch (error) {
            setDownloadNote(String(error))
          }
        }
        return { showSettings, setShowSettings, settingsTab, setSettingsTab, downloadNote, downloadPart }
      }
      function useMeetingSession(t, state) {
        const [tab, setTab] = React.useState('transcript')
        const microphones = useMicRecoveryUi()
        const noticeBoard = useNoticeBoard()
        const voiceprints = useVoiceprintLibrary()
        const book = useMeetingBook(t, tab, setTab, noticeBoard, voiceprints)
        const config = useSettings()
        const captions = book.viewing ? book.viewing.captions : state.captions || []
        const partials =
          !book.viewing && state.status === 'recording' && Array.isArray(state.partials) ? state.partials : []
        const speakers = useSpeakers(t, book.viewing, book.loadMeeting, noticeBoard, state, voiceprints)
        const minutes = useMinutes(t, tab, state, book.viewing, book.loadMeeting, noticeBoard)
        const jobs = useJobs(t, book.viewing, book.loadMeeting, book.loadHistory, config.targets, state, noticeBoard)
        const view = useTranscriptView(t, tab, state, book.viewing, captions, setTab)
        const panel = usePanel(t, state)
        const recording = state.status === 'recording'
        const currentMeetingId = book.viewing ? book.viewing.id : meetingKeyOf(state.dir)
        const onScreenId = currentMeetingId
        const liveId = meetingKeyOf(state.dir)
        const onLiveMeeting = !book.viewing || book.viewing.id === liveId
        const currentSummary = book.viewing || (book.history || []).find(meeting => meeting.id === currentMeetingId)
        const recutPair =
          book.viewing && book.viewing.recutOf
            ? { id: book.viewing.recutOf, label: t('openOriginal') }
            : currentSummary && currentSummary.recutId
              ? { id: currentSummary.recutId, label: t('openRecut') }
              : null
        const hasRecut = Boolean(
          book.viewing ? book.viewing.recutOf || book.viewing.recutId : currentSummary && currentSummary.recutId,
        )
        const speakerIds = React.useMemo(() => {
          const ids = /* @__PURE__ */ new Set()
          for (const caption of captions) {
            const key = speakerKeyOf(caption)
            if (key) ids.add(key)
          }
          const rank = source => (source === 'mic' ? 0 : source === 'remote' ? 1 : 0)
          return [...ids].sort((a, b) => {
            const left = parseSpeakerRef(a)
            const right = parseSpeakerRef(b)
            return rank(left.source) - rank(right.source) || left.speaker - right.speaker
          })
        }, [captions])
        const speakerIndex = /* @__PURE__ */ new Map()
        for (const caption of captions) {
          if (caption.speaker == null) continue
          const key = speakerKeyOf(caption)
          const entry = speakerIndex.get(key) ?? { name: '', count: 0 }
          entry.count += 1
          if (!entry.name && caption.speakerName) entry.name = caption.speakerName
          speakerIndex.set(key, entry)
        }
        const lookupSpeakerName = speaker => speakerIndex.get(speaker)?.name ?? ''
        const speakerCountText = speaker => t('segments', { n: speakerIndex.get(speaker)?.count ?? 0 })
        const supportsDiarize = state.diarizationRev !== void 0 && state.diarization !== false
        const modelInstalled = name => state.models?.[name] === true
        const translation = state.translation && typeof state.translation === 'object' ? state.translation : null
        const failedTranslations = translation && typeof translation.failed === 'number' ? translation.failed : 0
        const failedDetail = translation && Array.isArray(translation.failedItems) ? translation.failedItems : []
        const statusTargets = Array.isArray(state.translateTo) ? state.translateTo : config.targets
        const pendingTranslations =
          !recording && !book.viewing && statusTargets.length > 0
            ? translation && typeof translation.waiting === 'number'
              ? translation.waiting
              : (state.captions || []).reduce((count, caption) => {
                  const map = caption.translations || {}
                  const missing = statusTargets.some(lang => lang !== caption.lang && !map[lang])
                  return count + (missing ? 1 : 0)
                }, 0)
            : 0
        const retranslate = state.retranslate && typeof state.retranslate === 'object' ? state.retranslate : null
        const retranslateActive = Boolean(retranslate && retranslate.active)
        const countMissing = list =>
          (Array.isArray(list) ? list : []).reduce((count, caption) => {
            const map = caption.translations || {}
            const missing = statusTargets.some(lang => lang !== caption.lang && !map[lang])
            return count + (missing ? 1 : 0)
          }, 0)
        const missingTranslations =
          book.viewing || !translation
            ? countMissing(captions)
            : typeof translation.missing === 'number'
              ? translation.missing
              : countMissing(captions)
        const startMeeting = async () => {
          noticeBoard.clear('startNotice')
          const result = await postControl('/start')
          if (!result.ok) {
            const code = String((result.data && result.data.error) || '')
            const reason =
              code === 'models-missing'
                ? t('reasonNoCoreModel')
                : code === 'refining'
                  ? t('reasonRefining')
                  : code === 'diarizing'
                    ? t('reasonDiarizing')
                    : code || t('reasonOffline')
            noticeBoard.push(eventNotice('startNotice', t('startFailed', { reason }), 'error'))
            return
          }
          book.setViewing(null)
          setTab('transcript')
        }
        const stopMeeting = () => {
          noticeBoard.clear('startNotice')
          void control('stop')
        }
        const startReason =
          state.status === 'offline'
            ? t('reasonOffline')
            : state.models && state.models.core === false
              ? t('reasonNoCoreModel')
              : state.refining
                ? t('reasonRefining')
                : state.diarizing
                  ? t('reasonDiarizing')
                  : null
        const stopReason = state.status === 'offline' ? t('reasonOffline') : null
        React.useEffect(() => {
          if (!book.viewing || !retranslate) return
          if (retranslate.meetingId !== book.viewing.id) return
          void book.loadMeeting(book.viewing.id)
        }, [
          retranslate && retranslate.rev,
          retranslate && retranslate.active,
          book.viewing && book.viewing.id,
          book.loadMeeting,
        ])
        const lastDiarizationRev = React.useRef(state.diarizationRev ?? 0)
        React.useEffect(() => {
          const rev = state.diarizationRev ?? 0
          if (rev === lastDiarizationRev.current) return
          lastDiarizationRev.current = rev
          if (book.viewing) void book.loadMeeting(book.viewing.id)
          void book.loadHistory()
        }, [state.diarizationRev, book.viewing, book.loadMeeting, book.loadHistory])
        React.useEffect(() => {
          book.setConfirming(false)
          speakers.setConfirmDiarizeDelete(false)
        }, [tab, onScreenId])
        const wasGeneratingMinutes = React.useRef(state.minutesGenerating === true)
        React.useEffect(() => {
          const generating = state.minutesGenerating === true
          if (wasGeneratingMinutes.current && !generating) void book.loadHistory()
          wasGeneratingMinutes.current = generating
        }, [state.minutesGenerating, book.loadHistory])
        const entries = []
        if (microphones.active && !microphones.state.promptOpen) {
          const recovery = microphones.state
          const target = recovery.pending || recovery.choice || recovery.device
          const device = target && target.label ? target.label : t('micRecoveryUnnamed')
          let text
          if (recovery.phase === 'connecting') {
            text = t('micRecoveryCompactConnecting', { device })
          } else if (recovery.error) {
            text = t(
              recovery.choice || recovery.mode === 'manual' ? 'micRecoveryFailedManual' : 'micRecoveryFailedAuto',
              {
                device,
                reason: recovery.error,
              },
            )
          } else {
            text =
              recovery.device && recovery.device.deviceId
                ? t('micRecoveryCompactWaiting', { device })
                : t('micRecoveryBodyUnknown')
          }
          entries.push({
            key: 'micRecoveryCollapsed',
            tone: 'warning',
            dismissible: false,
            text,
            actions: [{ key: 'openMicRecovery', label: t('micRecoveryShow'), onClick: microphones.openPrompt }],
            signature: `mic-recovery:${recovery.phase}:${recovery.attempt}:${recovery.error || ''}:${device}`,
          })
        }
        const diarizeId = meetingKeyOf(state.diarizeDir)
        const refineId = meetingKeyOf(state.refineDir)
        const retranslateId = retranslate ? retranslate.meetingId || meetingKeyOf(retranslate.dir) : null
        if (state.diarizing) {
          const progress = state.diarizeProgress
          const percent =
            progress && progress.total > 0 ? Math.min(99, Math.round((progress.done / progress.total) * 100)) : null
          const stageKeys = {
            segmentation: 'diarizeStageSegmentation',
            features: 'diarizeStageFeatures',
            embedding: 'diarizeStageEmbedding',
            clustering: 'diarizeStageClustering',
            reconstruction: 'diarizeStageReconstruction',
            done: 'diarizeStageDone',
          }
          const stageKey = stageKeys[progress?.stage]
          const progressText =
            percent === null
              ? t('diarizing')
              : stageKey
                ? t('diarizingStage', { n: percent, stage: t(stageKey) })
                : t('diarizingProgress', { n: percent })
          entries.push({
            key: 'diarizing',
            tone: 'progress',
            text: progressText + (diarizeId && diarizeId !== onScreenId ? ` · ${diarizeId}` : ''),
            actions: [
              {
                key: 'cancelDiarize',
                label: t('cancel'),
                onClick: async () => {
                  const result = await postJson('/diarize/cancel', {})
                  if (result.ok && result.data.stopped) {
                    noticeBoard.push(eventNotice('speakerNotice', t('diarizeCancelled'), 'info'))
                  }
                },
              },
            ],
          })
        }
        if (
          !state.diarizing &&
          state.speakerQuality &&
          state.speakerQuality.rejected &&
          (!diarizeId || diarizeId === onScreenId)
        ) {
          entries.push({
            key: 'rejected',
            tone: 'warning',
            text: t('diarizeRejected'),
            signature: `rejected:${state.diarizeRev ?? 0}:${diarizeId || ''}:${JSON.stringify(state.speakerQuality)}`,
          })
        }
        if (
          !state.diarizing &&
          state.speakerQuality &&
          state.speakerQuality.timedOut &&
          (!diarizeId || diarizeId === onScreenId)
        ) {
          entries.push({
            key: 'diarizeTimeout',
            tone: 'warning',
            text: t('diarizeTimedOut'),
            signature: `timeout:${state.diarizeRev ?? 0}:${diarizeId || ''}`,
          })
        }
        if (!state.diarizing && state.speakerTracks && (!diarizeId || diarizeId === onScreenId)) {
          for (const source of ['mic', 'remote']) {
            const quality = state.speakerTracks[source]?.quality
            if (!quality || !quality.rejected) continue
            entries.push({
              key: `rejected-${source}`,
              tone: 'warning',
              text: t('diarizeRejectedTrack', { track: t(source === 'mic' ? 'sourceMic' : 'sourceRemote') }),
              signature: `rejected:${source}:${state.diarizeRev ?? 0}:${diarizeId || ''}:${JSON.stringify(quality)}`,
            })
          }
        }
        if (!state.diarizing && (!diarizeId || diarizeId === onScreenId)) {
          const addDiarizeDetail = (key, quality, source) => {
            if (!quality || quality.rejected) return
            const units = Math.max(0, Number(quality.units) || 0)
            const hasAssigned = typeof quality.assigned === 'number' && Number.isFinite(quality.assigned)
            const assigned = hasAssigned ? Math.max(0, Math.min(units, quality.assigned)) : units
            const unknown = hasAssigned ? Math.max(0, units - assigned) : 0
            const mixed = Math.max(0, Number(quality.mixed) || 0)
            const track = source ? `${t(source === 'mic' ? 'sourceMic' : 'sourceRemote')} · ` : ''
            if (unknown > 0 || mixed > 0) {
              entries.push({
                key: `diarizeDetail-${key}`,
                tone: 'info',
                text: t('diarizeDetailHint', { track, assigned, units, unknown, mixed }),
                title: t('diarizeDetailTitle'),
                ttl: 2e4,
                signature: `diarize-detail:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${assigned}:${units}:${unknown}:${mixed}`,
              })
            }
            if (quality.speakerCountMatches === false && Number(quality.requestedSpeakers) > 1) {
              entries.push({
                key: `diarizeCount-${key}`,
                tone: 'info',
                text: t('diarizeCountMismatch', {
                  track,
                  actual: quality.speakers,
                  requested: quality.requestedSpeakers,
                }),
                ttl: 2e4,
                signature: `diarize-count:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${quality.speakers}:${quality.requestedSpeakers}`,
              })
            }
          }
          if (state.speakerQuality) addDiarizeDetail('legacy', state.speakerQuality, null)
          if (state.speakerTracks) {
            for (const source of ['mic', 'remote'])
              addDiarizeDetail(source, state.speakerTracks[source]?.quality, source)
          }
        }
        if (jobs.recutting) {
          const percent = (state.recutProgress && state.recutProgress.percent) || 0
          entries.push({ key: 'recutting', tone: 'progress', text: `${t('recutting')} ${percent}%` })
        }
        if (state.refining) {
          const percent = (state.progress && state.progress.percent) || 0
          entries.push({
            key: 'refining',
            tone: 'progress',
            text:
              refineId && refineId !== onScreenId
                ? t('refiningOn', { id: refineId, n: percent })
                : t('refiningProgress', { n: percent }),
          })
        }
        const skipped = state.skipped && state.skipped.code !== 'off' ? state.skipped : null
        if (skipped && (!skipped.dir || meetingKeyOf(skipped.dir) === onScreenId)) {
          entries.push({
            key: 'skipped',
            tone: skipped.code === 'failed' ? 'error' : 'info',
            text: t('skipped', { reason: skippedReason(t, skipped) }),
            signature: `skipped:${skipped.code}:${skipped.minutes ?? ''}:${skipped.max ?? ''}:${skipped.dir ?? ''}:${state.refineRev ?? 0}`,
          })
        }
        if (!recording && onLiveMeeting && failedTranslations > 0) {
          entries.push({
            key: 'failedTranslations',
            tone: 'error',
            text: t('translatingFailed', { n: failedTranslations }),
            title: failedDetail
              .map(
                item =>
                  `${item.id}${item.langs && item.langs.length ? ` (${item.langs.join('/')})` : ''}: ${item.reason || ''}`,
              )
              .join('\n'),
            actions: [{ label: t('retryTranslate'), onClick: jobs.retryTranslations }],
            signature: `failed-translations:${failedTranslations}:${translation.retry ?? 0}:${onScreenId || ''}`,
          })
        }
        if (!recording && onLiveMeeting && pendingTranslations > 0) {
          entries.push({
            key: 'pendingTranslations',
            tone: 'progress',
            text: t('translatingPending', { n: pendingTranslations }),
          })
        }
        if (retranslateActive) {
          entries.push({
            key: 'retranslateRunning',
            tone: 'progress',
            text:
              t('retranslateRunning', { done: retranslate.done || 0, total: retranslate.total || 0 }) +
              (retranslateId && retranslateId !== onScreenId ? ` · ${retranslateId}` : ''),
            actions: [{ label: t('retranslateCancel'), onClick: jobs.cancelRetranslate }],
          })
        }
        if (!retranslateActive && missingTranslations > 0) {
          entries.push({
            key: 'missingTranslations',
            tone: 'info',
            text: t('retranslateMissing', { n: missingTranslations }),
            signature: `missing-translations:${missingTranslations}:${onScreenId || ''}`,
          })
        }
        if (
          !retranslateActive &&
          retranslate &&
          (retranslate.failed || 0) > 0 &&
          (!retranslateId || retranslateId === onScreenId)
        ) {
          entries.push({
            key: 'retranslateFailed',
            tone: 'error',
            text: t('retranslateFailed', { n: retranslate.failed }),
            title: (retranslate.failedItems || []).map(item => `${item.id}: ${item.reason || ''}`).join('\n'),
            signature: `retranslate-failed:${retranslate.failed}:${retranslate.rev}`,
          })
        }
        for (const event of noticeBoard.events) {
          if (event.key === 'minutesHint' && tab !== 'minutes') continue
          if (event.meetingId && event.meetingId !== onScreenId) continue
          entries.push(event)
        }
        const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
        if (book.confirming && pickedCount > 0) {
          const pickedIds = Object.keys(book.selected).filter(id => book.selected[id])
          const linked = relatedVoiceprintCount(voiceprints.voiceprintProfiles, pickedIds)
          entries.push(
            linked > 0
              ? {
                  key: 'confirmDeleteMeetings',
                  tone: 'confirm',
                  text: t('deleteConfirmVoiceprints', { n: pickedCount, v: linked }),
                  actions: [
                    { label: t('deleteMeetingsKeepVoiceprints'), onClick: () => void book.deleteSelected(false) },
                    {
                      label: t('deleteMeetingsAndVoiceprints', { v: linked }),
                      onClick: () => void book.deleteSelected(true),
                    },
                    { label: t('cancel'), onClick: () => book.setConfirming(false) },
                  ],
                  signature: `confirm-delete:${pickedCount}:${linked}`,
                }
              : {
                  key: 'confirmDeleteMeetings',
                  tone: 'confirm',
                  text: t('deleteConfirm', { n: pickedCount }),
                  actions: [
                    { label: t('confirm'), onClick: () => void book.deleteSelected(false) },
                    { label: t('cancel'), onClick: () => book.setConfirming(false) },
                  ],
                  signature: `confirm-delete:${pickedCount}`,
                },
          )
        }
        if (speakers.confirmDiarizeDelete) {
          entries.push({
            key: 'confirmDiarizeDelete',
            tone: 'confirm',
            text: t('diarizeDeleteConfirm'),
            actions: [
              { label: t('confirm'), onClick: () => void speakers.deleteDiarization() },
              { label: t('cancel'), onClick: () => speakers.setConfirmDiarizeDelete(false) },
            ],
            signature: 'confirm-diarize-delete',
          })
        }
        const noticeView = useNoticeLifecycle(entries, onScreenId)
        const minutesText = book.viewing ? book.viewing.minutes : minutes.minutes
        const hasMinutes = Boolean(minutesText && String(minutesText).trim())
        return {
          tab,
          setTab,
          captions,
          partials,
          recording,
          microphones,
          recutPair,
          hasRecut,
          speakerIds,
          lookupSpeakerName,
          speakerCountText,
          supportsDiarize,
          modelInstalled,
          failedTranslations,
          failedDetail,
          pendingTranslations,
          retranslate,
          retranslateActive,
          missingTranslations,
          startMeeting,
          stopMeeting,
          startReason,
          stopReason,
          notices: noticeView.notices,
          dismissNotice: noticeView.dismiss,
          hasMinutes,
          book,
          config,
          minutes,
          speakers,
          jobs,
          view,
          panel,
          voiceprints,
        }
      }
      function MeetingPage(props) {
        const t = tr(props)
        const state = useEngineState()
        const session = useMeetingSession(t, state)
        const {
          tab,
          setTab,
          captions,
          partials,
          recording,
          recutPair,
          hasRecut,
          speakerIds,
          lookupSpeakerName,
          speakerCountText,
          supportsDiarize,
          modelInstalled,
          retranslate,
          retranslateActive,
          startMeeting,
          stopMeeting,
          startReason,
          stopReason,
          notices,
          dismissNotice,
          microphones,
          hasMinutes,
          book,
          config,
          minutes,
          speakers,
          jobs,
          view,
          panel,
          voiceprints,
        } = session
        const listRef = React.useRef(null)
        const partialTail = partials.map(partial => partial.text).join('\n')
        React.useEffect(() => {
          const node = listRef.current
          if (node && tab === 'transcript' && !view.query) node.scrollTop = node.scrollHeight
        }, [captions.length, partialTail, tab, view.query])
        const rowVisible =
          tab === 'history'
            ? (book.history?.length ?? 0) > 0
            : Boolean(book.viewing) || captions.length > 0 || partials.length > 0
        const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
        const historyCount = (book.history || []).length
        const context = []
        if (book.viewing) {
          context.push(
            h(
              'span',
              { key: 'viewing', style: { fontSize: 12, opacity: 0.75 } },
              `${t('viewingHistory')} ${book.viewing.id}`,
            ),
          )
          context.push(actionButton(t('backToCurrent'), () => book.setViewing(null), { key: 'backToCurrent' }))
        }
        if (recutPair) {
          context.push(
            actionButton(recutPair.label, () => void book.loadMeeting(recutPair.id), {
              key: 'recutPair',
              title: t('recutHint'),
            }),
          )
        }
        if (recording && state.remoteMeeting === true) {
          const remote = state.remoteAudio
          const remoteReady = remote ? remote.status === 'ready' : Boolean(state.remoteAudioPort)
          const remoteInUse = Array.isArray(state.tracks) && state.tracks.includes('remote')
          if (remoteReady && remoteInUse) {
            context.push(h('span', { key: 'remote', style: { fontSize: 12, color: '#38bdf8' } }, t('remoteMeetingOn')))
          } else if (remote && remote.status !== 'off') {
            context.push(
              h('span', { key: 'remote', style: { fontSize: 12, color: '#fbbf24' } }, t('remoteAudioFallback')),
            )
          }
        }
        const minutesPreview = book.viewing
          ? book.viewing.preview
          : state.minutesPreview && state.minutesPreview.dir === state.dir
            ? state.minutesPreview
            : null
        const minutesVerifying = Boolean(
          minutesPreview && typeof minutesPreview.text === 'string' && minutesPreview.text.trim(),
        )
        const actions =
          tab === 'transcript' || tab === 'minutes'
            ? h(MeetingActions, {
                t,
                tab,
                state,
                captions,
                recording,
                hasRecut,
                supportsDiarize,
                speakerIds,
                voiceprintCount: speakers.voiceprintCount,
                retranslate,
                retranslateActive,
                targets: config.targets,
                hasMinutes,
                minutesBusy: minutes.busy,
                minutesVerifying,
                onDiarize: speakers.diarizeNow,
                onMatchVoiceprints: speakers.matchVoiceprints,
                onAskDeleteDiarization: () => speakers.setConfirmDiarizeDelete(true),
                onRefine: jobs.refineNow,
                onRecut: jobs.recutNow,
                recutting: jobs.recutting,
                onStartRetranslate: jobs.startRetranslate,
                onCopyTranscript: view.copyTranscript,
                onRequestMinutes: minutes.requestMinutes,
                onRefreshMinutes: minutes.refreshMinutes,
                onCopyMinutes: minutes.copyMinutes,
              })
            : [
                actionButton(
                  historyCount > 0 && pickedCount === historyCount ? t('selectNone') : t('selectAll'),
                  book.toggleAll,
                  { key: 'selectAll' },
                ),
                actionButton(t('refreshHistory'), () => void book.loadHistory(), { key: 'refreshHistory' }),
                actionButton(
                  `${t('deleteSelected')}${pickedCount > 0 ? ` (${pickedCount})` : ''}`,
                  () => book.setConfirming(true),
                  {
                    key: 'deleteSelected',
                    disabled: pickedCount === 0,
                    reason: pickedCount === 0 ? t('reasonSelectMeetings') : void 0,
                  },
                ),
              ]
        const search = view.showSearch
          ? h(MeetingSearchBox, {
              t,
              search: view.search,
              query: view.query,
              occurrences: view.occurrences,
              safeMatchIndex: view.safeMatchIndex,
              onSearch: view.updateSearch,
              onStep: view.stepMatch,
            })
          : null
        return h(
          'div',
          { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, position: 'relative' } },
          h(MeetingToolbar, {
            t,
            tab,
            onSelectTab: setTab,
            recording,
            captions,
            showRefined: view.showRefined,
            onSetShowRefined: view.setShowRefined,
            onStart: startMeeting,
            onStop: stopMeeting,
            startReason,
            stopReason,
            onOpenSettings: () => panel.setShowSettings(true),
          }),
          // Second row: the object this tab works on, its actions, and the search.
          rowVisible ? h(MeetingActionBar, { context, actions, search }) : null,
          h(StatusStrip, { t, notices, onDismiss: dismissNotice }),
          microphones.active && microphones.state.promptOpen
            ? h(MicrophoneRecoveryPanel, {
                t,
                ui: microphones,
                onChoose: microphones.chooseDevice,
                onDismiss: microphones.dismissPrompt,
              })
            : null,
          state.models && !modelInstalled('core')
            ? h(
                'div',
                {
                  style: {
                    margin: '12px 20px 0',
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: '1px solid rgba(245,158,11,.45)',
                    background: 'rgba(245,158,11,.1)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    fontSize: 13,
                  },
                },
                h('span', { style: { fontWeight: 600 } }, t('missingCore')),
                h('span', { style: { opacity: 0.75 } }, t('missingCoreHint')),
              )
            : null,
          h(
            'datalist',
            { id: NAME_LIST_ID },
            speakers.nameBook.map(name => h('option', { key: name, value: name })),
          ),
          h(
            'div',
            {
              style: {
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                padding: '10px 20px 24px',
                fontSize: 14,
                lineHeight: 1.75,
              },
              ref: listRef,
            },
            tab === 'transcript'
              ? h(TranscriptView, {
                  t,
                  captions,
                  partials,
                  status: state.status,
                  query: view.query,
                  highlight: view.highlight,
                  currentMatchId: view.currentMatchId,
                  playingId: view.playingId,
                  speakerIds,
                  renaming: speakers.renaming,
                  showRefined: view.showRefined,
                  openRefined: view.openRefined,
                  onPlay: view.playCaption,
                  onRenameInput: speakers.renameInput,
                  onRenameCommit: speakers.commitRename,
                  onRenameCancel: speakers.cancelRename,
                  onOpenSpeakerMenu: speakers.openSpeakerMenu,
                  onToggleRefined: view.toggleRefined,
                })
              : tab === 'minutes'
                ? h(MinutesPane, {
                    t,
                    minutes: minutes.minutes,
                    audit: book.viewing ? book.viewing.audit : minutes.audit,
                    viewing: book.viewing,
                    onJump: view.jump,
                    preview: minutesPreview,
                  })
                : h(HistoryPane, {
                    t,
                    history: book.history,
                    viewing: book.viewing,
                    selected: book.selected,
                    setSelected: book.setSelected,
                    onOpen: book.openMeeting,
                  }),
          ),
          panel.showSettings
            ? h(SettingsDialog, {
                t,
                settings: config.settings,
                settingsTab: panel.settingsTab,
                onSelectTab: panel.setSettingsTab,
                onClose: () => panel.setShowSettings(false),
                state,
                targets: config.targets,
                onToggleTarget: config.toggleTarget,
                onPatch: config.patchSettings,
                downloadNote: panel.downloadNote,
                onDownload: panel.downloadPart,
                nameBook: speakers.nameBook,
                onRemoveName: speakers.removeName,
                speakerIds,
                lookupSpeakerName,
                speakerCountText,
                onMergeSpeaker: speakers.mergeSpeaker,
                onVoiceprintRequest: speakers.voiceprintRequest,
                voiceprintProfiles: speakers.voiceprintProfiles,
                voiceprintLibrary: voiceprints,
                modelInstalled,
              })
            : null,
          h(SpeakerMenu, {
            t,
            menu: speakers.speakerMenu,
            speakerIds,
            lookupSpeakerName,
            onClose: () => speakers.setSpeakerMenu(null),
            onAssign: speakers.assignSpeaker,
            onMerge: speakers.mergeSpeaker,
            onRename: speakers.startRename,
          }),
          h(PageFooter, { t, state, settings: config.settings }),
        )
      }
      return {
        inject: ['slots', 'locale'],
        apply(ctx) {
          ctx.effect(() => ctx.locale.register(NS, DICT), 'meeting: dictionaries')
          const t = ctx.locale.bind(NS)
          ctx.effect(
            () =>
              ctx.slots.register(
                {
                  name: 'shell.overlay',
                  id: 'dsh-meeting-mic',
                  order: 60,
                },
                MicrophoneKeeper,
              ),
            'meeting: microphone keeper',
          )
          ctx.effect(
            () =>
              ctx.slots.register(
                {
                  name: 'sidebar.panellist',
                  id: 'meeting',
                  order: 20,
                  locale: NS,
                  label: () => t('title'),
                },
                MeetingIcon,
              ),
            'meeting: sidebar entry',
          )
          ctx.effect(
            () =>
              ctx.slots.register(
                {
                  name: 'main',
                  key: 'meeting',
                  locale: NS,
                },
                MeetingPage,
              ),
            'meeting: page',
          )
        },
      }
    },
  })
})()
