// The loader identifies this browser module by its package name, so the id must
// equal package.json's name; a mismatch leaves the sidebar entry unloadable.
// HMR invalidates the old factory before it re-evaluates this bundle, so the
// registration below must run again on every evaluation and must not be guarded.
//
// The file is layered, top to bottom:
//   i18n      — the zh/en/ja dictionary, its style constants and small helpers
//   transport — the shared /state store, its poller, its socket, the microphone
//   page      — MeetingPage: state, derived data, effects, actions, view
//   wiring    — the slot and locale registrations at the very bottom
//
// Contract with the engine, which listens on 127.0.0.1:41871 (PORT): a JSON
// /state snapshot every 5 s plus a WebSocket push on /ingest that only triggers
// an early refresh, so the page never depends on the socket being up. Every
// other call goes out over fetch; the engine owns all meeting files on disk.
window.__ModuleLoader__.load({
  id: 'dsh-meeting-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PORT = 41871
    const NS = 'meeting'

    // ── i18n ──
    /** UI copy; the active DSH locale selects the dictionary at render time. */
    const DICT = {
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
        translateContext: '翻译参考上文',
        translateContextHint: '附带前面几句原文作为参考，略增延迟；推荐 2 句。',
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
        minutesPartial: '部分待确认：{n} 条已核实，{pending} 条未纳入纪要',
        minutesReview: '未通过核实：{n} 条待人工确认，详见下方',
        minutesUnverified: '未校验：没有可用的校验记录',
        minutesStale: '校验已过期：转写或说话人在这份纪要生成后发生了变更',
        minutesRepaired: '自动修复引用 {n} 处',
        minutesPendingList: '查看 {n} 条待核实内容',
        minutesReviewDetail: '证据不足，需要人工确认',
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
        diarizeRejected: '区分可信度低，已忽略结果。可调整「预计人数」后重试。',
        diarizeRejectedTrack: '{track}轨的区分可信度低，已忽略该轨结果。可调整预计人数后重试。',
        diarizeFailed: '区分失败，请重试',
        diarizeNoModel: '未安装说话人模型',
        speakerUnknown: '未确定',
        speakerEmpty: '还没有区分结果。停止会议后点标题栏的「区分说话人」。',
        speakerAssign: '这句改为',
        speakerMerge: '把「{name}」合并到',
        speakerNew: '新建',
        speakerClear: '未确定',
        speakerHint: '点句子里的发言人标签，可改名、改归属或合并',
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
        tabSpeakers: '说话人',
        tabOverlay: '浮窗',
        tabAudio: '音频',
        meetingLanguage: '会议语言',
        meetingLanguageAuto: '自动（多语会议）',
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
        remoteMeetingHint:
          '开启后电脑输出单独记为远程轨，与麦克风分别识别、分别区分说话人；建议戴耳机。下一场会议生效。',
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
        reasonNoDiarization: '未安装说话人模型（设置中下载）',
        reasonNoSegmentation: '未安装分段模型（设置中下载）',
        reasonNoCaptions: '还没有字幕',
        reasonGenerating: '纪要生成中',
        reasonNoMinutes: '还没有纪要',
        reasonBusy: '有任务进行中',
        reasonOffline: '引擎未启动',
        reasonNoCoreModel: '尚未安装语音识别模型',
        reasonSelectMeetings: '先选择会议',
        startBlocked: '后台任务进行中，完成后再开始',
        startFailed: '无法开始会议：{reason}',
        deleteFailed: '删除失败：{reason}',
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
        translateContext: 'Translation context',
        translateContextHint: 'Send the preceding subtitles as reference; slightly slower. 2 lines works well.',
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
        minutesPartial: 'Some need review: {n} verified, {pending} excluded from the minutes',
        minutesReview: 'Not verified: {n} items need manual review; see below',
        minutesUnverified: 'Not verified: this minutes file has no usable verification record',
        minutesStale: 'Verification is stale: the transcript or a speaker changed after these minutes were generated',
        minutesRepaired: 'Citations repaired automatically: {n}',
        minutesPendingList: 'Show {n} items needing review',
        minutesReviewDetail: 'Insufficient evidence; needs manual review',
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
        diarizeRejected:
          'The split was not trustworthy, so nothing was stored. Adjust "Expected speakers" and try again.',
        diarizeRejectedTrack:
          'The {track} split was not trustworthy, so that track’s labels were not stored. Adjust its expected count and try again.',
        diarizeFailed: 'Speaker separation failed; try again',
        diarizeNoModel: 'Speaker model is not installed',
        speakerUnknown: 'Unknown',
        speakerEmpty: 'No speaker labels yet. Stop the meeting, then press “Separate speakers” in the header.',
        speakerAssign: 'This caption',
        speakerMerge: 'Merge “{name}” into',
        speakerNew: 'New',
        speakerClear: 'Unknown',
        speakerHint: 'Click a speaker chip to rename it, reassign this caption, or merge speakers',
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
        tabSpeakers: 'Speakers',
        tabOverlay: 'Overlay',
        tabAudio: 'Audio',
        meetingLanguage: 'Meeting language',
        meetingLanguageAuto: 'Auto (multilingual meeting)',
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
        reasonNoDiarization: 'speaker model is missing (download it in Settings)',
        reasonNoSegmentation: 'segmentation model is missing (download it in Settings)',
        reasonNoCaptions: 'no captions yet',
        reasonGenerating: 'minutes are being generated',
        reasonNoMinutes: 'no minutes yet',
        reasonBusy: 'a job is running',
        reasonOffline: 'engine is not running',
        reasonNoCoreModel: 'speech recognition model is missing',
        reasonSelectMeetings: 'select meetings first',
        startBlocked: 'a background job is running; wait for it to finish',
        startFailed: 'could not start the meeting: {reason}',
        deleteFailed: 'could not delete: {reason}',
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
        translateContext: '翻訳の参照文脈',
        translateContextHint: '直前の字幕を参考として送ります。少し遅くなります。2 件がおすすめです。',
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
        minutesPartial: '一部確認待ち：{n} 件を検証済み、{pending} 件は議事録から除外',
        minutesReview: '検証未完了：{n} 件の手動確認が必要です（下を参照）',
        minutesUnverified: '未検証：利用できる検証記録がありません',
        minutesStale: '検証が古くなっています：議事録の生成後に文字起こしまたは話者が変更されました',
        minutesRepaired: '引用を自動修正：{n} 件',
        minutesPendingList: '確認待ちの {n} 件を表示',
        minutesReviewDetail: '根拠が不足しているため手動確認が必要です',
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
        diarizeRejected: '分離の信頼度が低いため保存しませんでした。「想定人数」を調整して再試行してください。',
        diarizeRejectedTrack:
          '{track}トラックの分離の信頼度が低いため、その結果を保存しませんでした。想定人数を調整して再試行してください。',
        diarizeFailed: '話者分離に失敗しました。再試行してください',
        diarizeNoModel: '話者モデルが未導入です',
        speakerUnknown: '未定',
        speakerEmpty: 'まだ話者の区別がありません。会議を停止し、ヘッダーの「話者を分ける」を押してください。',
        speakerAssign: 'この行を',
        speakerMerge: '「{name}」を統合',
        speakerNew: '新規',
        speakerClear: '未定',
        speakerHint: '話者タグをクリックすると、改名・この行の変更・統合ができます',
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
        tabSpeakers: '話者',
        tabOverlay: 'オーバーレイ',
        tabAudio: '音声',
        meetingLanguage: '会議の言語',
        meetingLanguageAuto: '自動（多言語会議）',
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
        reasonNoDiarization: '話者モデルがありません（設定からダウンロード）',
        reasonNoSegmentation: 'セグメンテーションモデルがありません（設定からダウンロード）',
        reasonNoCaptions: '字幕はまだありません',
        reasonGenerating: '議事録を生成中です',
        reasonNoMinutes: '議事録はまだありません',
        reasonBusy: 'タスクが実行中です',
        reasonOffline: 'エンジンが起動していません',
        reasonNoCoreModel: '音声認識モデルがありません',
        reasonSelectMeetings: '先に会議を選択してください',
        startBlocked: 'バックグラウンドタスクの完了後に開始できます',
        startFailed: '会議を開始できません：{reason}',
        deleteFailed: '削除できません：{reason}',
        dismissNotice: '通知を閉じる',
      },
    }

    // ── styles and shared helpers ──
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
    /** The one 26 px control style used by every select and number field. */
    const selectStyle = {
      height: 26,
      borderRadius: 7,
      fontSize: 12,
      colorScheme: 'dark',
      background: 'rgba(255,255,255,.06)',
      color: '#f2f3f5',
      border: '1px solid rgba(255,255,255,.22)',
    }
    /** `<option>`s are painted by the OS, so they need the panel colours inline. */
    const optionStyle = { background: '#1e222c', color: '#f2f3f5' }
    /** Compact variant for the speaker menu. */
    const smallButtonStyle = { height: 22, padding: '0 8px', borderRadius: 7, fontSize: 11 }
    const ACCENT = 'var(--dsw-alias-accent, #4c6fff)'
    /**
     * Translation text uses the theme's link blue, pulled toward the primary label
     * colour so the same value stays readable on a white page and on the dark
     * palette. Without `color-mix` the semantic link colour is the fallback.
     */
    const SUPPORTS_COLOR_MIX =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('color', 'color-mix(in srgb, red 50%, blue)')
    const TRANSLATION_COLOR = SUPPORTS_COLOR_MIX
      ? 'color-mix(in srgb, var(--dsw-alias-link, #4176e6) 80%, var(--dsw-alias-label-primary, #0f1115))'
      : 'var(--dsw-alias-link, #4176e6)'
    /** `React.memo` when the host has it; the test stubs do not. */
    const memo = component => (React.memo ? React.memo(component) : component)

    /** The three languages the engine speaks; `short` labels the chips and tags. */
    const LANGS = [
      { code: 'zh', short: '中', name: '中文' },
      { code: 'ja', short: '日', name: '日本語' },
      { code: 'en', short: 'EN', name: 'English' },
    ]
    const LANG_TAGS = Object.fromEntries(LANGS.map(lang => [lang.code, lang.short]))
    /** The shared `<datalist>` id behind the speaker rename field. */
    const NAME_LIST_ID = 'speaker-names'

    const fallback = key => key
    const tr = props => (props && typeof props.t === 'function' ? props.t : fallback)

    /** React key or DOM id in one `prefix-id` shape. */
    const domKey = (prefix, value) => `${prefix}-${value}`

    /** Minutes files carry `<a id="…"></a>` anchors next to their headings. */
    const stripAnchors = text => String(text).replace(/<a\s+id="[^"]*"><\/a>/gi, '')

    /** A caption's capture source: `mic` / `remote`, or null on legacy meetings. */
    const sourceOfCaption = caption =>
      caption && (caption.source === 'mic' || caption.source === 'remote') ? caption.source : null
    /** Speaker numbers are local to a source, so UI keys always carry the source. */
    const speakerKeyOf = caption => {
      if (!caption || caption.speaker == null) return null
      const source = sourceOfCaption(caption)
      return `${source ? `${source}:` : ''}${caption.speaker}`
    }
    const parseSpeakerRef = key => {
      const text = String(key)
      const at = text.indexOf(':')
      if (at < 0) return { source: null, speaker: Number(text) }
      const source = text.slice(0, at)
      return {
        source: source === 'mic' || source === 'remote' ? source : null,
        speaker: Number(text.slice(at + 1)),
      }
    }
    const autoSpeakerLabel = (t, source, n) =>
      source === 'mic' ? t('micSpeaker', { n }) : source === 'remote' ? t('remoteSpeaker', { n }) : t('speaker', { n })
    const captionSpeakerLabel = (t, caption) =>
      caption.speakerName || autoSpeakerLabel(t, sourceOfCaption(caption), caption.speaker)
    const speakerRefLabel = (t, key, name) => {
      if (name) return name
      const parsed = parseSpeakerRef(key)
      return autoSpeakerLabel(t, parsed.source, parsed.speaker)
    }

    /** GET a JSON resource; null when the engine refuses or does not answer. */
    const getJson = async path => {
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}${path}`, { cache: 'no-store' })
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      }
    }

    /** POST a JSON body; the parsed answer, or null on a transport/non-2xx failure. */
    const postAction = async (path, body) => {
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body === undefined ? {} : body),
        })
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      }
    }

    /** POST that also reports the refusal, so a notice can say why it failed. */
    const postJson = async (path, body) => {
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body === undefined ? {} : body),
        })
        const payload = await response.json().catch(() => ({}))
        return { ok: response.ok, status: response.status, data: payload }
      } catch (error) {
        return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
      }
    }

    /** POST with no body: the recording control routes read the query only. */
    const postControl = async path => {
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}${path}`, { method: 'POST' })
        const payload = await response.json().catch(() => ({}))
        return { ok: response.ok, status: response.status, data: payload }
      } catch (error) {
        return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
      }
    }

    function fmtTime(seconds) {
      const m = Math.floor((seconds || 0) / 60)
      const s = Math.floor((seconds || 0) % 60)
      return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    }

    // ── notices ──
    /**
     * Notice policy. A progress notice lives until its job ends; an error stays
     * until it is dismissed or its condition changes; everything else fades after
     * its window. `confirm` never fades: it waits for an answer.
     */
    const NOTICE_TTL = {
      progress: 0,
      success: 5000,
      info: 8000,
      warning: 12000,
      error: 0,
      confirm: 0,
    }
    /** Event notices carry a serial; condition notices are told apart by what they say. */
    const noticeSignature = notice => String(notice.signature ?? `${notice.tone}:${notice.text}`)
    /** The lifetime of one notice in milliseconds; 0 means "until dismissed". */
    const noticeTtl = notice => {
      if (typeof notice.ttl === 'number') return notice.ttl
      return NOTICE_TTL[notice.tone] ?? 0
    }
    /** Whether a notice that first appeared at `at` has expired by `now`. */
    const noticeExpired = (notice, at, now) => {
      const ttl = noticeTtl(notice)
      return ttl > 0 && now - at >= ttl
    }

    /**
     * Track when each notice first appeared, and which ones the user dismissed.
     *
     * The page builds the notices; this hook only decides what is visible, so the
     * strip itself stays a pure view (the offline render test relies on that).
     * A condition notice that disappears and comes back starts its timer again,
     * while a dismissed notice stays hidden until its signature changes.
     */
    function useNoticeLifecycle(entries, onScreenId) {
      const [hidden, setHidden] = React.useState({})
      const [, tick] = React.useState(0)
      const seen = React.useRef(null)
      const present = React.useRef(null)
      // A host React initialises these; the offline render stub does not.
      if (!seen.current) seen.current = new Map()
      if (!present.current) present.current = new Set()
      const now = Date.now()
      const visible = []
      const current = new Set()
      let expiring = false
      for (const entry of entries) {
        // Scoped notices only belong to the meeting on screen; job progress is
        // built without a meeting id so it stays reachable from any tab.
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
        if (!expiring) return undefined
        const id = setInterval(() => tick(value => value + 1), 500)
        return () => clearInterval(id)
      }, [expiring])
      const dismiss = React.useCallback(entry => {
        const signature = noticeSignature(entry)
        setHidden(previous => ({ ...previous, [entry.key]: signature }))
      }, [])
      return { notices: visible, dismiss }
    }
    // ── /notices ──

    /** The meeting id a directory names: `<id>` or `<id>/recut`. */
    const meetingKeyOf = dir => {
      if (!dir) return null
      const parts = String(dir).split(/[\\/]/).filter(Boolean)
      const last = parts[parts.length - 1]
      return last === 'recut' && parts.length > 1 ? `${parts[parts.length - 2]}/recut` : last
    }

    /** Event notices get a serial, so setting the same text again shows it again. */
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

    // ── transport ──
    // One shared /state store for the whole page: the microphone keeper and the
    // meeting page subscribe to the same poller, requests never overlap, engine
    // broadcasts trigger an early refresh, and long meetings read their full
    // transcript from /meetings/:id instead of the 300-caption /state window.
    const engineStore = {
      state: { status: 'offline', captions: [], count: 0 },
      listeners: new Set(),
      started: false,
      closed: false,
      inFlight: false,
      timer: null,
      refreshTimer: null,
      reconnectTimer: null,
      socket: null,
      snapshot: '',
      fullDir: null,
      fullCaptions: [],
    }

    /** Hand the current snapshot to every subscriber; one bad listener is isolated. */
    const engineNotify = () => {
      for (const listener of engineStore.listeners) {
        try {
          listener(engineStore.state)
        } catch {}
      }
    }

    /** The full meeting from disk, overlaid with the live `/state` entries. */
    const mergeCaptions = (fresh, full) => {
      if (!Array.isArray(full) || full.length === 0) return fresh
      if (!Array.isArray(fresh) || fresh.length === 0) return full
      const merged = new Map(full.map(caption => [caption.id, caption]))
      for (const caption of fresh) merged.set(caption.id, caption)
      return [...merged.values()]
    }

    /** Poll `/state` once, merge the full transcript in, and notify subscribers. */
    const engineFetch = async () => {
      if (engineStore.inFlight) return
      engineStore.inFlight = true
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}/state`, {
          cache: 'no-store',
          // A hung request must not latch `inFlight` forever and stop the poll.
          signal: AbortSignal.timeout(4000),
        })
        // A live engine answering 4xx/5xx is not an unreachable engine, so keep
        // the last good snapshot instead of blanking the page.
        if (!response.ok) return
        const value = await response.json()
        // Speaker labels live in the saved transcript, so a new revision invalidates the cache.
        if ((engineStore.state.diarizationRev ?? 0) !== (value.diarizationRev ?? 0)) {
          engineStore.fullDir = null
          engineStore.fullCaptions = []
        }
        // Refinement rewrites the saved transcript's refined text; the cached full
        // copy would otherwise keep serving the pre-refine lines on a long meeting.
        if ((engineStore.state.refineRev ?? 0) !== (value.refineRev ?? 0)) {
          engineStore.fullDir = null
          engineStore.fullCaptions = []
        }
        if (engineStore.fullDir && value.dir !== engineStore.fullDir) {
          engineStore.fullDir = null
          engineStore.fullCaptions = []
        }
        // Re-read the full meeting once the recording stops.
        if (engineStore.state.status === 'recording' && value.status !== 'recording') {
          engineStore.fullDir = null
          engineStore.fullCaptions = []
        }
        // `/state` carries a capped window, so compare the recorded total: only then
        // does "fewer captions than the meeting has" mean the full transcript is needed.
        const recorded = value.countTotal ?? value.count ?? 0
        const missing = value.dir && recorded > (value.captions || []).length
        if (missing && value.dir !== engineStore.fullDir) {
          const id = String(value.dir).split(/[\\/]/).pop()
          try {
            const detail = await (
              await fetch(`http://127.0.0.1:${PORT}/meetings/${encodeURIComponent(id)}`, { cache: 'no-store' })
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
        // An idle 5 s poll must not re-render the page: compare the snapshot first.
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

    /** Coalesce the socket bursts into one refresh at most every 250 ms. */
    const engineRefreshSoon = () => {
      if (engineStore.refreshTimer) return
      engineStore.refreshTimer = setTimeout(() => {
        engineStore.refreshTimer = null
        void engineFetch()
      }, 250)
    }

    /** Open the push socket; a close schedules exactly one stored reconnect. */
    const engineConnect = () => {
      if (engineStore.closed) return
      const SocketImpl = globalThis.WebSocket
      if (!SocketImpl) return
      let socket
      try {
        socket = new SocketImpl(`ws://127.0.0.1:${PORT}/ingest`)
      } catch {
        engineStore.reconnectTimer = setTimeout(engineConnect, 2000)
        return
      }
      engineStore.socket = socket
      socket.addEventListener('message', event => {
        try {
          const message = JSON.parse(String(event.data))
          if (
            message &&
            (message.type === 'caption' ||
              message.type === 'status' ||
              message.type === 'translations' ||
              message.type === 'speakers' ||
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
        if (!engineStore.closed) engineStore.reconnectTimer = setTimeout(engineConnect, 2000)
      })
    }

    /** First subscriber starts the 5 s poll and the socket. */
    const engineStart = () => {
      if (engineStore.started) return
      engineStore.started = true
      engineStore.closed = false
      void engineFetch()
      engineStore.timer = setInterval(() => void engineFetch(), 5000)
      engineConnect()
    }

    /** Last unsubscribe stops every timer, including a pending reconnect. */
    const engineStop = () => {
      engineStore.started = false
      engineStore.closed = true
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

    /** Subscribe to the store; the returned function also stops the poller. */
    const engineSubscribe = listener => {
      engineStore.listeners.add(listener)
      engineStart()
      listener(engineStore.state)
      return () => {
        engineStore.listeners.delete(listener)
        if (engineStore.listeners.size === 0) engineStop()
      }
    }

    /** The engine snapshot, re-rendering the caller whenever a poll changes it. */
    function useEngineState() {
      const [state, setState] = React.useState(engineStore.state)
      React.useEffect(() => engineSubscribe(setState), [])
      return state
    }

    /** Start or stop the recording; the only fire-and-forget POST left. */
    function control(action) {
      return fetch(`http://127.0.0.1:${PORT}/${action}`, { method: 'POST' }).catch(() => {})
    }

    // ── resampler ── (tools/test-resampler.cjs evaluates this block on its own)
    // The audio graph is normally built at 16 kHz, so there is nothing to convert and
    // none of this runs. When a browser ignores that request the graph runs at the
    // device rate, and taking every n-th sample folds everything above 8 kHz back
    // into the speech band — which is the band recognition reads. This filters first.
    const RESAMPLE_TAPS = 96
    const RESAMPLE_PHASES = 256
    /** Fraction of the output Nyquist the filter passes; the rest is transition band. */
    const RESAMPLE_PASS = 0.92

    /** Blackman-windowed sinc, one DC-normalised row per fractional phase. */
    function resampleTable(ratio) {
      const cutoff = ratio > 1 ? (0.5 * RESAMPLE_PASS) / ratio : 0.5 * RESAMPLE_PASS
      const table = new Float32Array(RESAMPLE_PHASES * RESAMPLE_TAPS)
      const half = RESAMPLE_TAPS / 2
      for (let phase = 0; phase < RESAMPLE_PHASES; phase++) {
        const row = phase * RESAMPLE_TAPS
        let sum = 0
        for (let tap = 0; tap < RESAMPLE_TAPS; tap++) {
          // Distance from this tap to the fractional position being interpolated.
          const u = tap - half + 1 - phase / RESAMPLE_PHASES
          const x = 2 * cutoff * u
          const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
          const n = (tap + 0.5) / RESAMPLE_TAPS
          const window = 0.42 - 0.5 * Math.cos(2 * Math.PI * n) + 0.08 * Math.cos(4 * Math.PI * n)
          const value = sinc * window
          table[row + tap] = value
          sum += value
        }
        // Unity gain at DC, so the level cannot depend on the fractional phase.
        for (let tap = 0; tap < RESAMPLE_TAPS; tap++) table[row + tap] /= sum
      }
      return table
    }

    /**
     * Stream `rateIn` samples in, get 16 kHz samples out, block size irrelevant.
     *
     * `read` is the fractional input position of the next output; history before the
     * start of the stream reads as silence, so the first output sits at input time 0
     * instead of half a filter later.
     *
     * @param {number} rateIn
     * @param {number} [rateOut]
     */
    function createResampler(rateIn, rateOut = 16000) {
      const ratio = rateIn / rateOut
      const table = resampleTable(ratio)
      const half = RESAMPLE_TAPS / 2
      /** Samples kept as `start` (absolute index of data[0]) plus data. */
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
            // The kernel reads [base - half + 1, base + half]; wait until it exists.
            if (base + half - history.start >= history.data.length) break
            const phase = Math.min(RESAMPLE_PHASES - 1, Math.round((read - base) * RESAMPLE_PHASES))
            const row = phase * RESAMPLE_TAPS
            const from = base - half + 1 - history.start
            let sum = 0
            for (let tap = 0; tap < RESAMPLE_TAPS; tap++) sum += history.data[from + tap] * table[row + tap]
            out[count++] = sum
            read += ratio
          }
          // Drop history no future output can reach, in one move rather than per block.
          const keep = Math.floor(read) - half + 1
          if (keep - history.start > 4096) {
            history.data = history.data.slice(keep - history.start)
            history.start = keep
          }
          return out.subarray(0, count)
        },
      }
    }
    // ── /resampler ──

    /**
     * What the browser may do to the microphone before we see it.
     *
     * `clean` keeps the echo canceller — it subtracts the system audio when speakers
     * are in use — and turns the noise suppressor off: that suppressor is built for
     * calls and gates quiet speech to digital silence. Automatic gain stays on so a
     * quiet room still reaches the engine's level gate; `raw` is for a microphone
     * whose gain is set by hand.
     */
    const MIC_MODES = {
      clean: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
      raw: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      call: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }

    /** The constraints for one capture mode and one chosen device. */
    const micConstraints = (mode, deviceId) => ({
      audio: {
        channelCount: 1,
        sampleRate: { ideal: 48000 },
        ...(MIC_MODES[mode] ?? MIC_MODES.clean),
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    })

    /**
     * Open the chosen microphone, falling back to the system default when the saved
     * device is gone: unplugging a headset must not leave the next meeting silent.
     *
     * @param {string} mode
     * @param {string} deviceId
     * @returns {Promise<MediaStream>}
     */
    const openMicrophone = async (mode, deviceId) => {
      try {
        return await navigator.mediaDevices.getUserMedia(micConstraints(mode, deviceId))
      } catch (error) {
        const gone = error && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')
        if (!deviceId || !gone) throw error
        console.warn('[dsh-meeting] the saved microphone is unavailable, using the system default')
        return navigator.mediaDevices.getUserMedia(micConstraints(mode, ''))
      }
    }

    /** Stream the microphone into the engine as PCM16 @16 kHz while recording. */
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
        let statsTimer = null
        const queue = []
        let queued = 0
        let carry = new Int16Array(0)
        // The AudioWorklet path always sends named source tracks. The old
        // ScriptProcessor fallback keeps the legacy single-stream contract.
        let tracked = false
        let channels = 1
        let sentSamples = 0
        let droppedSamples = 0
        let reconnects = 0
        let keepAlive = null
        let keepAliveGain = null
        /** The capture device's own label, for the stats line in the engine log. */
        let micLabel = ''
        /** The loudest sample since the last stats frame: proves the level is healthy. */
        let peak = 0
        let remotePeak = 0
        /** Remote chunks the worklet discarded because its bounded queue was full. */
        let remoteDropped = 0
        let lastDropStatsAt = 0
        // Set by startFallback: the audio element and the document own listeners
        // that the disposer below has to remove again.
        let detachAudio = null
        // Optional second socket: the system audio of a remote meeting. Only
        // connect once the engine reports the helper is actually capturing; a
        // failed or still-starting helper must fall back to microphone only.
        const remoteAudioState = engineStore.state.remoteAudio
        const remoteReady =
          remoteAudioState == null ? Boolean(engineStore.state.remoteAudioPort) : remoteAudioState.status === 'ready'
        const remotePort =
          engineStore.state.remoteMeeting === true && remoteReady ? engineStore.state.remoteAudioPort : null
        let remoteSocket = null
        let remoteTimer = null

        const MAX_QUEUED = 16000 * 20
        const FLUSH_SAMPLES = 640
        /** Queues hold interleaved Int16 values, so the frame budget scales with channel count. */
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

        /** Send the same counters the five-second timer reports, sooner after a loss. */
        const sendStats = () => {
          if (!socket || socket.readyState !== 1 || !audio) return
          const payload = {
            type: 'stats',
            sent: sentSamples / 16000,
            dropped: droppedSamples / 16000,
            reconnects,
            queued: queued / channels / 16000,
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

        /** Remote loss is rare; tell the engine promptly without flooding on one stall. */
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

        const connect = () => {
          if (disposed) return
          const trackQuery = tracked ? `?tracks=${channels === 2 ? 'mic,remote' : 'mic'}` : ''
          const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ingest${trackQuery}`)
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
            reconnectTimer = setTimeout(connect, 1500)
          }
        }

        const startFallback = async () => {
          audio = new AudioContext({ sampleRate: 16000 })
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
          const source = audio.createMediaStreamSource(stream)
          // A source-aware capture always runs through AudioWorklet: it owns the
          // shared timeline for the microphone and the computer output. The old
          // ScriptProcessor path stays as a microphone-only compatibility fallback.
          tracked = Boolean(audio.audioWorklet)
          channels = tracked && remotePort ? 2 : 1
          connect()
          // At 16 kHz the graph already gives us the rate the engine wants; any other
          // rate is filtered down on each channel with its own filter history.
          const micResampler = audio.sampleRate === 16000 ? null : createResampler(audio.sampleRate)
          const remoteResampler = audio.sampleRate === 16000 ? null : createResampler(audio.sampleRate)
          // The sidecar always emits 16 kHz. When the graph runs at another rate,
          // expand the remote stream before the worklet so one queued sample still
          // lasts 1/16000 s; the output is resampled back down with the mic below.
          const remoteUpsampler = audio.sampleRate === 16000 ? null : createResampler(16000, audio.sampleRate)

          /** Convert one channel to PCM16 and update its visible capture stats. */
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

          /** Queue interleaved PCM so each flush is a whole number of frames. */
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
            const code = `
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
                  // Frames here are at the AudioContext rate, not always 16 kHz.
                  // Keep the documented one-second cap and ~50 ms prebuffer at
                  // whatever rate the graph actually runs at.
                  const rate = Number(options && options.processorOptions && options.processorOptions.sampleRate) || 16000
                  this.maxRemote = Math.max(1, Math.round(rate))
                  this.prebuffer = Math.max(1, Math.round(rate * 0.05))
                  this.port.onmessage = event => {
                    const incoming = event.data
                    if (!incoming) return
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
                  if (!channel || channel.length === 0) return true
                  const mic = new Float32Array(channel.length)
                  mic.set(channel)
                  const remote = new Float32Array(channel.length)
                  if (!this.mixing && this.remoteCount - this.remoteOffset >= this.prebuffer) this.mixing = true
                  if (this.mixing) {
                    for (let i = 0; i < remote.length; i++) remote[i] = this.takeRemote()
                  }
                  this.port.postMessage({ mic, remote }, [mic.buffer, remote.buffer])
                  return true
                }
              }
              registerProcessor('dsh-meeting-capture', CaptureProcessor)
            `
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
                remoteDropped += Math.round(((Number(message.samples) || 0) * 16000) / audio.sampleRate)
                reportDrop()
                return
              }
              if (!message.mic) return
              pushFrame(
                toPcm(message.mic, micResampler, 'mic'),
                channels === 2 && message.remote ? toPcm(message.remote, remoteResampler, 'remote') : null,
              )
            }
          } else {
            node = audio.createScriptProcessor(4096, 1, 1)
            node.onaudioprocess = event =>
              pushFrame(toPcm(event.inputBuffer.getChannelData(0), micResampler, 'mic'), null)
          }

          // Feed the worklet the raw computer-output samples. It places them on
          // the microphone's timeline; the engine stores both independently.
          if (remotePort) {
            const remoteStillReady = () => {
              const current = engineStore.state
              if (current.remoteAudioPort !== remotePort) return false
              return !current.remoteAudio || current.remoteAudio.status === 'ready'
            }
            const connectRemote = () => {
              if (disposed) return
              // Keep checking state, but never open a socket to a dead helper.
              // A successful retry rotates the token and makes it ready again.
              if (!remoteStillReady()) {
                remoteTimer = setTimeout(connectRemote, 1500)
                return
              }
              let ws
              try {
                const token = engineStore.state.remoteAudioToken || ''
                ws = new WebSocket(
                  `ws://127.0.0.1:${remotePort}/audio${token ? `?token=${encodeURIComponent(token)}` : ''}`,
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

          statsTimer = setInterval(sendStats, 5000)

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
          // Read at capture start, not at render: a changed device or mode reaches the
          // microphone with the next meeting rather than restarting this one.
          const { micProcessing, micDeviceId } = engineStore.state
          stream = await openMicrophone(micProcessing, micDeviceId)
          if (disposed) return
          const track = stream.getAudioTracks()[0]
          micLabel = track ? track.label : ''
          await startFallback()
        }

        start().catch(error => console.error('[dsh-meeting] microphone unavailable:', error))
        return () => {
          disposed = true
          if (detachAudio) detachAudio()
          if (reconnectTimer) clearTimeout(reconnectTimer)
          if (statsTimer) clearInterval(statsTimer)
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

    /** Invisible keeper: keeps the microphone streaming even when the page is closed. */
    function MicrophoneKeeper() {
      const state = useEngineState()
      useMicrophone(state.status === 'recording')
      return null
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

    // ── ui helpers ──
    // Props in, elements out, at module scope: these were rebuilt as closures on
    // every render of the page, and they never needed anything but their props.
    const section = label => h('div', { style: { fontSize: 12, color: '#9aa4b2', margin: '14px 0 6px' } }, label)
    const field = (label, control) =>
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
        h('span', { style: { fontSize: 12, color: '#9aa4b2', width: 150 } }, label),
        control,
      )
    const divider = () =>
      h('span', {
        style: { width: 1, height: 18, background: 'rgba(127,127,127,.28)', flex: '0 0 auto' },
      })

    /**
     * One toolbar/menu button. `size: 'small'` is the speaker-menu variant;
     * `ariaLabel` is for glyph-only labels, where `title` is not announced.
     */
    const actionButton = (label, onClick, options = {}) => {
      // A blocked action keeps its hover title: native `disabled` suppresses the
      // pointer events some engines need for a tooltip, so the reason is carried
      // by `aria-disabled` and the button simply does nothing when activated.
      const blocked = options.disabled === true
      return h(
        'button',
        {
          key: options.key,
          type: 'button',
          onClick: blocked ? undefined : onClick,
          'aria-disabled': blocked ? 'true' : undefined,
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

    /** One tab of the page toolbar (transcript / minutes / history). */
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

    /** One tab of the settings dialog. */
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

    /** The auto option plus one entry per supported language. */
    const languageOptions = autoLabel => [
      h('option', { key: 'auto', value: 'auto', style: optionStyle }, autoLabel),
      ...LANGS.map(lang => h('option', { key: lang.code, value: lang.code, style: optionStyle }, lang.name)),
    ]

    /**
     * A number field. `commitOnBlur` is for values that are typed digit by
     * digit: saving on every keystroke would send "1" and clamp it back,
     * fighting the user.
     */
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

    /** One row of the model list: name, installed state, download button. */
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
                title: offline ? t('engineOfflineHint') : undefined,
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

    /** Model picker over the routes the host advertises. */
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

    /** Reasoning-level picker; the same five levels for every model. */
    const effortSelect = ({ t, value, settingKey, onPatch }) =>
      h(
        'select',
        {
          value,
          onChange: event => void onPatch({ [settingKey]: event.target.value }),
          title: t(settingKey),
          style: { ...selectStyle, maxWidth: 160 },
        },
        EFFORT_LEVELS.map(([level, label]) => h('option', { key: level, value: level, style: optionStyle }, t(label))),
      )

    /** How many preceding captions go along as translation context. */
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

    /** Label, level and a one-line note on the latency/quality tradeoff. */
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

    /** Same layout as the effort rows: label, control, one-line note. */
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

    /** Engine skip codes, said in the page's language. */
    const skippedReason = (t, skipped) => {
      if (!skipped) return ''
      if (skipped.code === 'off') return t('reasonOff')
      if (skipped.code === 'no-model') return t('reasonNoModel')
      if (skipped.code === 'too-long') return t('reasonTooLong', { minutes: skipped.minutes, max: skipped.max })
      return t('reasonFailed')
    }

    /** The translations of one caption, tagged and in a stable language order. */
    const translationLines = caption => {
      const map = caption.translations || {}
      const order = LANGS.map(lang => lang.code)
      return Object.keys(map)
        .sort((a, b) => order.indexOf(a) - order.indexOf(b))
        .map(lang =>
          h(
            'div',
            {
              key: domKey('t', lang),
              style: { fontSize: 12.5, color: TRANSLATION_COLOR, marginTop: 1 },
            },
            h('span', { style: { fontWeight: 600, marginRight: 4 } }, LANG_TAGS[lang] || lang),
            map[lang],
          ),
        )
    }

    /** Wrap every occurrence of `query` in a highlight, keeping the text intact. */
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
              key: domKey('m', key++),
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

    /** Inline markdown: only minutes anchors, turned into jump buttons. */
    const inline = (text, onJump) => {
      text = stripAnchors(text)
      const parts = []
      const pattern = /\[([^\]]+)\]\(#([^)]+)\)/g
      let last = 0
      let match
      let index = 0
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) parts.push(text.slice(last, match.index))
        const label = match[1]
        const target = match[2]
        parts.push(
          h(
            'button',
            {
              key: domKey('a', index++),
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
        last = pattern.lastIndex
      }
      if (last < text.length) parts.push(text.slice(last))
      return parts.length ? parts : text
    }

    /** Render the markdown subset the engine writes: headings, tables, bullets. */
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
        const line = stripAnchors(raw).replace(/^\s+/, '').trimEnd()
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

    // ── views ──
    // A view is a hook-free function component: it takes props and returns
    // elements, so it owns no state and reacts only to what it is handed.
    /** One caption row: play button, id, speaker chip, text, translations, refined. */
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
        caption.speaker != null || caption.speakerConfidence === 0 || speakerIds.length > 0
          ? isRenaming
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
          h('div', null, highlightMatches(caption.text, query)),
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

    /** Rows are props-only, so a tick that changes nothing re-renders nothing. */
    const MemoCaptionRow = memo(CaptionRow)

    /** The caption list, or the reason there is none. */
    function TranscriptView({ t, captions, status, renaming, showRefined, openRefined, ...row }) {
      if (captions.length === 0) {
        return h(
          'div',
          { style: { opacity: 0.55, padding: 40, textAlign: 'center', fontSize: 13 } },
          status === 'offline' ? t('engineDown') : t('emptyTranscript'),
        )
      }
      return captions.map(caption => {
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
      })
    }

    /** Verification state and the claims excluded from the main minutes. */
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
      const pending =
        audit && !stale && Array.isArray(audit.claims)
          ? audit.claims.filter(claim => claim && claim.status !== 'verified')
          : []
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
        pending.length > 0
          ? h(
              'details',
              { style: { marginTop: 4 } },
              h(
                'summary',
                { style: { cursor: 'pointer', color: '#b45309' } },
                t('minutesPendingList', { n: pending.length }),
              ),
              h(
                'ul',
                { style: { margin: '6px 0 0', paddingLeft: 18 } },
                pending.map((claim, index) =>
                  h(
                    'li',
                    { key: claim.id || index, style: { marginBottom: 4 } },
                    `${claim.text || ''} — ${(claim.verdict && claim.verdict.reason) || t('minutesReviewDetail')}`,
                  ),
                ),
              ),
            )
          : null,
      )
    }

    /** The minutes of the meeting on screen, rendered from markdown. */
    function MinutesPane({ t, minutes, audit, viewing, onJump }) {
      const source = viewing ? viewing.minutes : minutes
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
      return h('div', null, h(MinutesAuditNotice, { t, audit }), renderMarkdown(source, onJump))
    }

    /** Saved meetings: the list only; batch actions live in the meeting row. */
    function HistoryPane({ t, history, viewing, selected, setSelected, onOpen }) {
      if (history === null) return h('div', { style: { opacity: 0.5, padding: 24, fontSize: 13 } }, t('loading'))
      // A re-cut lives inside its original's directory and is reached through the
      // action bar's pair buttons, so the history needs no filter or extra entry.
      if (history.length === 0)
        return h('div', { style: { opacity: 0.55, padding: 40, textAlign: 'center', fontSize: 13 } }, t('historyEmpty'))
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
                      title: !item.minutes && item.recutMinutes ? t('badgeMinutesRecut') : undefined,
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

    /** The speaker popover: rename, reassign this caption, or merge speakers. */
    function SpeakerMenu({ t, menu, speakerIds, lookupSpeakerName, onClose, onAssign, onMerge, onRename }) {
      if (!menu) return null
      const current = menu.key
      // A person may not be merged across capture sources: those are separate
      // speaker namespaces, even when their local numbers happen to match.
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
                smallButton(t('renameSpeaker'), () => onRename(menu.id, current, lookupSpeakerName(current)), 'rename'),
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

    /**
     * The per-meeting actions for the tab on screen: fixed slots, fixed order, so
     * the bar does not reflow between the live meeting and a saved one. An action
     * that cannot run keeps its slot, disabled, with the reason in its tooltip.
     */
    function MeetingActions({
      t,
      tab,
      state,
      captions,
      recording,
      hasRecut,
      supportsDiarize,
      speakerIds,
      retranslate,
      retranslateActive,
      targets,
      hasMinutes,
      onDiarize,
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
        // Deleting labels cleans up an existing result; it appears once there is
        // one, and is not one of the fixed slots.
        if (!recording && supportsDiarize && speakerIds.length > 0) {
          buttons.push(
            actionButton(t('diarizeDelete'), onAskDeleteDiarization, {
              key: 'diarizeDelete',
              disabled: state.diarizing,
              reason: state.diarizing ? t('reasonDiarizing') : undefined,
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
        // A re-cut reads the saved recording and writes the meeting's recut/
        // child, so it only makes sense once the recording has stopped.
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
        // Retranslation is manual by design: it is the only way a finished
        // meeting gains a language added later, or gets a better pass.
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
            reason: captions.length === 0 ? t('reasonNoCaptions') : undefined,
          }),
        )
      } else if (tab === 'minutes') {
        buttons.push(
          actionButton(state.minutesGenerating ? t('minutesGenerating') : t('generateMinutes'), onRequestMinutes, {
            key: 'generate',
            disabled: !!state.minutesGenerating,
            reason: state.minutesGenerating ? t('reasonGenerating') : undefined,
          }),
        )
        buttons.push(actionButton(t('refresh'), onRefreshMinutes, { key: 'refresh' }))
        buttons.push(
          actionButton(t('copyMinutes'), onCopyMinutes, {
            key: 'copyMinutes',
            disabled: !hasMinutes,
            reason: !hasMinutes ? t('reasonNoMinutes') : undefined,
          }),
        )
      }
      return buttons
    }

    /** One tone's colour and emphasis, shared by every notice. */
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

    /** One notice: text, its notice-scoped actions, and a dismiss control. */
    function NoticeItem({ t, notice, onDismiss }) {
      // A progress notice has no ×: it would hide the only cancel. A confirmation
      // has its own cancel action, so it needs none either.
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

    /** The one temporary row: progress, results, warnings, errors, confirmations. */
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

    /** Second row: the meeting on screen, its actions, and the transcript search. */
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

    /** The transcript search, right-aligned in the meeting row. */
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

    /** Plugin-level row: identity, page tabs, display preference, recorder, settings. */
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

    /** Footer: the engine address, the open folder and the overlay state. */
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

    /** Settings dialog shell: backdrop, panel, header, tab bar and the active tab. */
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
            { style: { display: 'flex', gap: 2, padding: '0 16px', borderBottom: '1px solid rgba(255,255,255,.1)' } },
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
              id: 'speakers',
              label: t('tabSpeakers'),
              active: settingsTab === 'speakers',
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
            settingsTab === 'overlay' ? h(SettingsOverlay, { t, settings, onPatch }) : null,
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
                })
              : null,
          ),
        ),
      )
    }

    /** The models tab: download state and the four local models. */
    function SettingsModels({ t, settings, state, onPatch, downloadNote, onDownload, modelInstalled }) {
      const progress =
        state.download && state.download.active
          ? state.download.total > 0
            ? Math.round((state.download.received / state.download.total) * 100) + '%'
            : Math.max(0, Math.round(state.download.received / 1024 / 1024)) + ' MB'
          : null
      const offline = state.status === 'offline'
      // Optional pieces that this host cannot run are left out instead of offering
      // a download that would fail (for example Whisper on macOS, or the re-cut on
      // Intel Macs where onnxruntime-node has no darwin/x64 binary).
      const canRecut = !state.support || state.support.recut !== false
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
        modelRow({
          t,
          modelKey: 'diarization',
          label: t('modelDiarization'),
          size: '34 MB',
          installed: modelInstalled('diarization'),
          offline,
          onDownload,
        }),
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

    /** The minutes tab: auto-generation, language, model and the extra prompt. */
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

    /** The translation tab: targets, the live model, and the retranslation job. */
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
                  settings.retranslateBudget ?? 8000,
                  500,
                  500,
                  32000,
                  value => void onPatch({ retranslateBudget: value }),
                  true,
                ),
              ),
              h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 158 } }, t('retranslateBudgetHint')),
            )
          : null,
      )
    }

    /** The overlay tab: visibility, size, line count and whether it can be dragged. */
    function SettingsOverlay({ t, settings, onPatch }) {
      return h(
        React.Fragment,
        null,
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

    /** The audio tab: input device, what the browser may process, system audio. */
    function SettingsAudio({ t, settings, state, onPatch }) {
      const [devices, setDevices] = React.useState([])
      React.useEffect(() => {
        const media = navigator.mediaDevices
        if (!media || !media.enumerateDevices) return undefined
        let live = true
        const refresh = () => {
          media
            .enumerateDevices()
            .then(list => {
              if (live) setDevices(list.filter(item => item.kind === 'audioinput'))
            })
            .catch(() => {})
        }
        refresh()
        // A microphone plugged in while the dialog is open should appear here too.
        if (media.addEventListener) media.addEventListener('devicechange', refresh)
        return () => {
          live = false
          if (media.removeEventListener) media.removeEventListener('devicechange', refresh)
        }
      }, [])
      // Labels stay blank until the page has held the microphone once; number a blank
      // entry instead of showing an empty option.
      const deviceName = (item, index) => item.label || t('micDeviceFallback', { n: index + 1 })
      const note = text =>
        h('div', { style: { fontSize: 11, color: '#7f8896', marginLeft: 158, marginTop: -4, marginBottom: 12 } }, text)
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
        void fetch(`http://127.0.0.1:${PORT}/system-audio/retry`, {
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
              value: settings.micDeviceId || '',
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

    /** The speakers tab: expected count, per-speaker merge, and the name book. */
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
    }) {
      return h(
        React.Fragment,
        null,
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
                speakerIds.filter(other => parseSpeakerRef(other).source === parseSpeakerRef(speaker).source).length > 1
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

    // ── hooks ──
    // Every hook below is called unconditionally, in a fixed order: the offline
    // render test drives one render pass with a React stub that indexes hooks by
    // call order, so a conditional or reordered hook breaks it.

    /** Copy text; resolves false when the clipboard refuses (no permission, no API). */
    const writeClipboard = async text => {
      if (!text || !navigator.clipboard) return false
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        return false
      }
    }

    /**
     * Event notices raised by an action. Condition notices are rebuilt on every
     * render from `/state`; both streams meet in `useNoticeLifecycle`, which owns
     * the timers and the dismissals. Keyed, so a repeat replaces its predecessor.
     */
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
      // Stable while no event changes: the effects that push notices depend on
      // `push`/`clear`, not on this wrapper.
      return React.useMemo(() => ({ events, push, clear }), [events, push, clear])
    }

    /** Engine settings, the derived translation targets, and the one writer. */
    function useSettings() {
      const [settings, setSettings] = React.useState({
        autoMinutes: true,
        refineMaxMinutes: 30,
        translateTo: [],
        overlayEnabled: true,
      })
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
      return { settings, targets, patchSettings, toggleTarget }
    }

    /** The saved-meeting book: the list, the one on screen, its selection, loaders. */
    function useMeetingBook(t, tab, setTab, notices) {
      const [history, setHistory] = React.useState(null)
      const [viewing, setViewing] = React.useState(null)
      const [selected, setSelected] = React.useState({})
      const [confirming, setConfirming] = React.useState(false)

      const loadHistory = React.useCallback(async () => {
        const value = await getJson('/meetings')
        setHistory(value ? (value.meetings ?? []) : [])
      }, [])

      /**
       * Load one saved meeting into `viewing`. `open` also switches to the
       * transcript tab; the return value is its minutes, so a caller can wait
       * for the text to change.
       */
      const loadMeeting = React.useCallback(
        async (id, options = {}) => {
          try {
            const response = await fetch(`http://127.0.0.1:${PORT}/meetings/${encodeURIComponent(id)}`, {
              cache: 'no-store',
            })
            if (!response.ok) return null
            const value = await response.json()
            const next = {
              id,
              captions: value.captions ?? [],
              minutes: value.minutes ?? '',
              audit: value.audit ?? null,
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

      const deleteSelected = async () => {
        const ids = Object.keys(selected).filter(id => selected[id])
        if (ids.length === 0) return
        const result = await postJson('/meetings/delete', { ids })
        if (!result.ok) {
          const code = String((result.data && result.data.error) || '')
          const reason = /^stop the /.test(code) ? t('reasonBusy') : code || t('reasonBusy')
          notices.push(eventNotice('deleteNotice', t('deleteFailed', { reason }), 'error'))
          setConfirming(false)
          return
        }
        setSelected({})
        setConfirming(false)
        // Deleting an original removes its re-cut child too, so a page sitting on
        // that child must not keep showing it.
        const deleted = new Set(result.data.deleted || ids)
        if (viewing && (deleted.has(viewing.id) || (viewing.recutOf && deleted.has(viewing.recutOf)))) setViewing(null)
        void loadHistory()
      }

      /** Select every listed meeting, or clear the selection when all are picked. */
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

      /** Open a saved meeting from the history list. */
      const openMeeting = React.useCallback(id => void loadMeeting(id, { open: true }), [loadMeeting])

      // The list feeds two things: the history pane, and the re-cut pair the
      // toolbar offers for the meeting on screen. Load it at mount as well, so a
      // meeting that was never opened from the list still gets its
      // "open re-cut" / "open original" button, then refresh it whenever the
      // history tab opens.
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

    /** A manual minutes request may wait this long before the page gives up on it. */
    const MINUTES_TIMEOUT_MS = 20 * 60 * 1000

    /**
     * The minutes of the meeting on screen, and the one big generation call.
     *
     * A manual request is a three-state machine (idle → pending → idle) driven by
     * the shared `/state` poll, not by a loop of its own: the engine reports
     * `minutesGenerating`, `minutesError` and `minutesRequest`, so the page only
     * has to notice the transitions and pull the finished file.
     */
    function useMinutes(t, tab, state, viewing, loadMeeting, notices) {
      const [minutes, setMinutes] = React.useState(null)
      const [audit, setAudit] = React.useState(null)
      const pushNotice = notices.push
      const clearNotice = notices.clear
      /**
       * The manual request in flight: `at` is the click time, `before` the text
       * already on screen, `seen` whether the engine has reported generating.
       */
      const [pending, setPending] = React.useState(null)
      const pendingAt = pending ? pending.at : null

      const loadMinutes = React.useCallback(async () => {
        const value = await getJson('/minutes')
        const text = (value && value.minutes) || ''
        setMinutes(text)
        setAudit((value && value.audit) || null)
        return text
      }, [])

      /** Pull the finished file: the meeting on screen may be a saved one. */
      const refreshMinutes = React.useCallback(() => {
        if (viewing) void loadMeeting(viewing.id)
        else void loadMinutes()
      }, [viewing, loadMeeting, loadMinutes])

      const requestMinutes = React.useCallback(async () => {
        clearNotice('minutesHint')
        const before = viewing ? viewing.minutes : minutes
        const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
        try {
          const response = await fetch(`http://127.0.0.1:${PORT}/minutes/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(viewing ? { id: viewing.id } : {}),
          })
          // A job is already running for this meeting: follow it rather than fail.
          if (response.status === 409) {
            setPending({ at: Date.now(), before, seen: true })
            return
          }
          if (!response.ok) {
            let detail = ''
            try {
              detail = (await response.json()).error || ''
            } catch {}
            pushNotice(eventNotice('minutesHint', detail || 'HTTP ' + response.status, 'error', { meetingId }))
            return
          }
          setPending({ at: Date.now(), before, seen: false })
        } catch (error) {
          pushNotice(eventNotice('minutesHint', String((error && error.message) || error), 'error', { meetingId }))
        }
      }, [viewing, minutes, state.dir, pushNotice, clearNotice])

      const copyMinutes = () => {
        const source = viewing ? viewing.minutes : minutes
        void writeClipboard(String(source || ''))
      }

      // The shared poll ends the request: an error, a finished job, or a file
      // that has changed since the click. This hook never fetches /state itself.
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

      // A bounded wait from the click: the poll normally ends the request first.
      React.useEffect(() => {
        if (pendingAt === null) return undefined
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

      // A viewed meeting keeps refreshing while the engine generates its minutes.
      React.useEffect(() => {
        if (tab !== 'minutes' || !viewing) return undefined
        void loadMeeting(viewing.id)
        if (!state.minutesGenerating) return undefined
        const id = setInterval(() => {
          void loadMeeting(viewing.id)
        }, 2000)
        return () => clearInterval(id)
      }, [tab, viewing && viewing.id, state.minutesGenerating, loadMeeting])

      // Keep the minutes tab live while auto-generation runs.
      React.useEffect(() => {
        if (tab !== 'minutes' || viewing) return undefined
        void loadMinutes()
        const id = setInterval(() => {
          void loadMinutes()
        }, 3000)
        return () => clearInterval(id)
      }, [tab, loadMinutes])

      return { minutes, audit, loadMinutes, requestMinutes, refreshMinutes, copyMinutes }
    }

    /** Speaker names, the speaker menu, and every way of rewriting a speaker. */
    function useSpeakers(t, viewing, loadMeeting, notices, state) {
      const [nameBook, setNameBook] = React.useState([])
      const [speakerMenu, setSpeakerMenu] = React.useState(null)
      const [renaming, setRenaming] = React.useState(null)
      const [confirmDiarizeDelete, setConfirmDiarizeDelete] = React.useState(false)
      const pushNotice = notices.push
      const clearNotice = notices.clear

      const loadRegistry = React.useCallback(async () => {
        const value = await getJson('/speakers/registry')
        if (value) setNameBook(value.names ?? [])
      }, [])

      // The name book feeds the rename datalist; it is fetched once per page.
      React.useEffect(() => {
        void loadRegistry()
      }, [loadRegistry])

      const removeName = async name => {
        const value = await postAction('/speakers/registry/remove', { name })
        if (value) setNameBook(value.names ?? [])
      }

      /**
       * Latest rename target, kept out of `commitRename`'s dependencies: a
       * keystroke replaces `renaming` on every render, and a changing callback
       * would rebuild every caption row with it.
       */
      const renamingRef = React.useRef(null)
      React.useEffect(() => {
        renamingRef.current = renaming
      }, [renaming])

      const commitRename = React.useCallback(async () => {
        const target = renamingRef.current
        if (!target) return
        await postAction('/speakers/rename', {
          id: viewing ? viewing.id : undefined,
          speaker: target.speaker,
          source: target.source,
          name: target.value,
        })
        setRenaming(null)
        void loadRegistry()
        if (viewing) void loadMeeting(viewing.id, { open: true })
      }, [viewing, loadRegistry, loadMeeting])

      /** Typing in the rename field; stable so caption rows can skip a re-render. */
      const renameInput = React.useCallback(value => setRenaming(previous => ({ ...previous, value })), [])
      const cancelRename = React.useCallback(() => setRenaming(null), [])

      /** Open the popover under the chip that was pressed, inside the viewport. */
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

      /** Speaker separation is explicit: run it, re-run it, or delete the result. */
      const diarizeNow = async () => {
        setConfirmDiarizeDelete(false)
        setSpeakerMenu(null)
        clearNotice('speakerNotice')
        const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
        try {
          const response = await fetch(`http://127.0.0.1:${PORT}/diarize`, {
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
            }
            // The engine still answers with a sentence here; accept a code too.
            else if (code === 'meeting-recording' || code === 'stop the meeting first') {
              pushNotice(eventNotice('speakerNotice', t('reasonRecording'), 'warning', { meetingId }))
            } else {
              pushNotice(eventNotice('speakerNotice', t('diarizeFailed'), 'error', { meetingId }))
            }
          }
        } catch {
          pushNotice(eventNotice('speakerNotice', t('diarizeFailed'), 'error', { meetingId }))
        }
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
        // A manual merge must stay inside one source: the canonical IDs are
        // namespaced and crossing them would combine unrelated rows.
        if (left.source !== right.source) return
        await postAction('/speakers/merge', {
          ...(viewing ? { id: viewing.id } : {}),
          from: left.speaker,
          to: right.speaker,
          source: left.source,
        })
        if (viewing) void loadMeeting(viewing.id)
      }

      /** Start editing a speaker name from the menu. */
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
        diarizeNow,
        deleteDiarization,
        assignSpeaker,
        mergeSpeaker,
        startRename,
      }
    }

    /** A manual refine may run this long before the page stops waiting for it. */
    const REFINE_TIMEOUT_MS = 60 * 60 * 1000

    /** Engine jobs the page only starts, cancels or retries: refine, re-cut, retranslate. */
    function useJobs(t, viewing, loadMeeting, loadHistory, targets, state, notices) {
      const [refinePending, setRefinePending] = React.useState(null)
      // The `/recut` response arrives only after the whole job finishes. Keep a
      // local pending flag so the click immediately reads as busy and cannot
      // queue a second request while the engine has not reported back yet.
      const [recutPending, setRecutPending] = React.useState(false)
      const recutInFlight = React.useRef(false)
      const recutting = state.recutting === true || recutPending
      const refinePendingAt = refinePending ? refinePending.at : null
      const refinePendingId = refinePending ? refinePending.id : null
      const pushNotice = notices.push
      const clearNotice = notices.clear
      const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)

      /** Engine error codes, said in the page's language. */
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

      /** Refine the meeting on screen; a saved meeting is named by its id. */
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

      // The engine bumps refineRev when the pass ends, whether it wrote text or
      // failed, so the page follows the job instead of guessing from `refining`.
      React.useEffect(() => {
        if (!refinePending) return
        if ((state.refineRev ?? 0) <= refinePending.revAt) return
        const target = refinePending.id
        const skipped = state.skipped
        const failed = skipped && skipped.code === 'failed' && (!target || meetingKeyOf(skipped.dir) === target)
        setRefinePending(null)
        // A failed pass is already reported by the `skipped` condition notice;
        // pushing a second error here would say the same thing twice.
        if (failed) return
        pushNotice(
          eventNotice('refineNotice', target ? t('refineDone', { id: target }) : t('refineDoneCurrent'), 'success', {
            meetingId: target,
          }),
        )
        if (target) void loadMeeting(target)
        void loadHistory()
      }, [state.refineRev, state.refining, state.skipped, refinePending, loadMeeting, loadHistory, t, pushNotice])

      // A page that outlives a wedged job must not keep a pending refine forever.
      React.useEffect(() => {
        if (refinePendingAt === null) return undefined
        const id = setTimeout(() => {
          setRefinePending(null)
          pushNotice(eventNotice('refineNotice', t('refineFailed'), 'error', { meetingId: refinePendingId }))
        }, REFINE_TIMEOUT_MS)
        return () => clearTimeout(id)
      }, [refinePendingAt, refinePendingId, t, pushNotice])

      /** Clears the failure list and retries the captions it lists. */
      const retryTranslations = () => {
        void fetch(`http://127.0.0.1:${PORT}/translate/retry`, { method: 'POST' })
          .then(() => engineRefreshSoon())
          .catch(() => {})
      }

      /** Engine error codes for a retranslation, said in the page's language. */
      const retranslateErrorText = code =>
        ({
          'meeting-recording': t('retranslateRecording'),
          'nothing-to-translate': t('retranslateNothing'),
          'no-targets': t('retranslateNoTargets'),
          'already-running': t('retranslateAlready'),
        })[code] ?? String(code || 'engine error')

      /**
       * Retranslate the meeting on screen with the retranslation model. This is
       * the only path that fills a language added after the meeting, or redoes a
       * translation; nothing about it is automatic.
       */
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
        void fetch(`http://127.0.0.1:${PORT}/translate/retranslate/cancel`, { method: 'POST' })
          .then(() => engineRefreshSoon())
          .catch(() => {})
      }

      /**
       * Re-cut the whole recording in the engine and open the result.
       *
       * Nothing is decided here: the engine re-segments, re-transcribes and
       * writes a new meeting beside the original, and the page just waits for it
       * (progress arrives through /state) and then jumps to the new meeting.
       */
      const recutNow = async () => {
        if (recutInFlight.current) return
        recutInFlight.current = true
        setRecutPending(true)
        clearNotice('recutNote')
        try {
          const result = await postJson('/recut', viewing ? { id: viewing.id } : {})
          // A refused re-cut carries the reason in the body, so a non-2xx answer
          // is reported as a failure rather than parsed as a success.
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
          // The page jumps to the new meeting, so the success note is not scoped to
          // the original or it would be filtered out before it could be read.
          pushNotice(eventNotice('recutNote', t('recutDone', { id: payload.id }), 'success'))
          void loadHistory()
          // Show the result rather than leaving the user to find it in history.
          void loadMeeting(payload.id)
        } finally {
          setRecutPending(false)
          recutInFlight.current = false
        }
      }

      return { retryTranslations, refineNow, startRetranslate, cancelRetranslate, recutNow, recutting }
    }

    /** Transcript search, playback, refined rows, and the scroll that follows them. */
    function useTranscriptView(t, tab, state, viewing, captions, setTab) {
      const [search, setSearch] = React.useState('')
      const [matchIndex, setMatchIndex] = React.useState(0)
      const [highlight, setHighlight] = React.useState(null)
      const [showRefined, setShowRefined] = React.useState(false)
      const [openRefined, setOpenRefined] = React.useState({})
      const [playingId, setPlayingId] = React.useState(null)
      const audioRef = React.useRef(null)
      /** Pending `jump()` timers, cleared when the page goes away. */
      const jumpTimers = React.useRef([])

      /** Transcript search: one entry per occurrence, in reading order. */
      const query = search.trim().toLowerCase()
      const occurrences = []
      if (query) {
        for (const caption of captions) {
          const text = String(caption.text || '').toLowerCase()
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

      /** The meeting folder id: the one being viewed, or the current one. */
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

      /** Play one caption; the engine slices the recording so the line ends by itself. */
      const playCaption = React.useCallback(
        caption => {
          if (playingId === caption.id) {
            stopPlayback()
            return
          }
          const id = clipMeetingId()
          if (!id) return
          stopPlayback()
          const url =
            `http://127.0.0.1:${PORT}/meetings/${encodeURIComponent(id)}/clip` +
            `?t0=${encodeURIComponent(caption.t0)}&t1=${encodeURIComponent(caption.t1)}` +
            (sourceOfCaption(caption) ? `&source=${encodeURIComponent(sourceOfCaption(caption))}` : '')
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

      /** Scroll to a segment and flash it; the timers die with the page. */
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

      const copyTranscript = () => void writeClipboard(captions.map(c => `[${fmtTime(c.t0)}] ${c.text}`).join('\n'))

      // A different meeting starts from a clean slate: no clip, no open refined rows.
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

    /** The settings dialog: open state, active tab, and model downloads. */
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

      return { showSettings, setShowSettings, settingsTab, setSettingsTab, downloadNote, downloadPart }
    }

    /**
     * The whole page session: one hook per concern, plus the derived view data
     * they need. Views get values and callbacks from here, never raw setters.
     */
    function useMeetingSession(t, state) {
      const [tab, setTab] = React.useState('transcript')
      const noticeBoard = useNoticeBoard()
      const book = useMeetingBook(t, tab, setTab, noticeBoard)
      const config = useSettings()
      const captions = book.viewing ? book.viewing.captions : state.captions || []
      const speakers = useSpeakers(t, book.viewing, book.loadMeeting, noticeBoard, state)
      const minutes = useMinutes(t, tab, state, book.viewing, book.loadMeeting, noticeBoard)
      const jobs = useJobs(t, book.viewing, book.loadMeeting, book.loadHistory, config.targets, state, noticeBoard)
      const view = useTranscriptView(t, tab, state, book.viewing, captions, setTab)
      const panel = usePanel(t, state)

      // ── derived view data ──
      const recording = state.status === 'recording'
      // A re-cut is a subdirectory of its original and is addressed as
      // `<original>/recut`, so the pair is a switch between two meeting ids.
      const currentMeetingId = book.viewing ? book.viewing.id : meetingKeyOf(state.dir)
      const onScreenId = currentMeetingId
      const liveId = meetingKeyOf(state.dir)
      // Whether the panel is showing the live meeting (no saved meeting is open,
      // or the open one is the live one), which is what the live counters describe.
      const onLiveMeeting = !book.viewing || book.viewing.id === liveId
      // A viewed meeting carries its own pair ids; the live one is read from the
      // history summary (loaded when the page mounts and refreshed on that tab).
      const currentSummary = book.viewing || (book.history || []).find(meeting => meeting.id === currentMeetingId)
      const recutPair =
        book.viewing && book.viewing.recutOf
          ? { id: book.viewing.recutOf, label: t('openOriginal') }
          : currentSummary && currentSummary.recutId
            ? { id: currentSummary.recutId, label: t('openRecut') }
            : null
      // "Generate" when there is no re-cut yet, "re-cut" when there is one to
      // replace; a re-cut on screen is itself the version that would be replaced.
      const hasRecut = Boolean(
        book.viewing ? book.viewing.recutOf || book.viewing.recutId : currentSummary && currentSummary.recutId,
      )
      // Stable across an idle poll, so a memoised caption row can skip the render.
      const speakerIds = React.useMemo(() => {
        const ids = new Set()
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
      /**
       * One scan per render instead of one per caption row: the first name given
       * to a speaker, and how many captions that speaker owns.
       */
      const speakerIndex = new Map()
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
      // An engine from before the manual-separation change has no /diarize route,
      // and one built without the model reports diarization: false.
      const supportsDiarize = state.diarizationRev !== undefined && state.diarization !== false
      /** Whether the engine reports a downloaded model for `name`. */
      const modelInstalled = name => state.models?.[name] === true

      // Translation progress over the whole meeting, as reported by the engine.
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

      // Manual retranslation: its own job, model and progress. The engine owns the
      // state so a page reload does not lose the run.
      const retranslate = state.retranslate && typeof state.retranslate === 'object' ? state.retranslate : null
      const retranslateActive = Boolean(retranslate && retranslate.active)
      /**
       * What the retranslation button would cover: a line is missing when any
       * current target is absent, whichever language was added when. Counted on
       * the meeting on screen, which may be a saved one rather than the live one.
       */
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

      // ── recording control (plugin-level, works whatever is on screen) ──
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
        // A new recording is the live meeting now: leave the saved-meeting view and
        // show it, which is what "start" means from the history tab.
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

      // A retranslation of a viewed meeting writes that meeting's own file, so the
      // page follows the job instead of waiting for the next manual refresh.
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

      // A speaker pass on a viewed meeting writes that meeting's transcript; the
      // engine bumps diarizationRev, which is the page's cue to read it again.
      const lastDiarizationRev = React.useRef(state.diarizationRev ?? 0)
      React.useEffect(() => {
        const rev = state.diarizationRev ?? 0
        if (rev === lastDiarizationRev.current) return
        lastDiarizationRev.current = rev
        if (book.viewing) void book.loadMeeting(book.viewing.id)
        void book.loadHistory()
      }, [state.diarizationRev, book.viewing, book.loadMeeting, book.loadHistory])

      // A confirmation belongs to the screen that raised it; navigating away is
      // the same as cancelling, so it cannot delete something no longer shown.
      React.useEffect(() => {
        book.setConfirming(false)
        speakers.setConfirmDiarizeDelete(false)
      }, [tab, onScreenId])

      // A finished minutes pass gives the meeting its history title; refresh the
      // list on the falling edge so it appears without reopening the tab.
      const wasGeneratingMinutes = React.useRef(state.minutesGenerating === true)
      React.useEffect(() => {
        const generating = state.minutesGenerating === true
        if (wasGeneratingMinutes.current && !generating) void book.loadHistory()
        wasGeneratingMinutes.current = generating
      }, [state.minutesGenerating, book.loadHistory])

      // ── notices: jobs in progress, conditions, events, confirmations ──
      const entries = []
      const diarizeId = meetingKeyOf(state.diarizeDir)
      const refineId = meetingKeyOf(state.refineDir)
      const retranslateId = retranslate ? retranslate.meetingId || meetingKeyOf(retranslate.dir) : null
      if (state.diarizing) {
        const percent =
          state.diarizeProgress && state.diarizeProgress.total > 0
            ? Math.min(99, Math.round((state.diarizeProgress.done / state.diarizeProgress.total) * 100))
            : null
        entries.push({
          key: 'diarizing',
          tone: 'progress',
          text:
            (percent === null ? t('diarizing') : t('diarizingProgress', { n: percent })) +
            (diarizeId && diarizeId !== onScreenId ? ` · ${diarizeId}` : ''),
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
      // Event notices are scoped by their meeting; the minutes failure belongs to
      // the minutes tab, which is where it can be acted on.
      for (const event of noticeBoard.events) {
        if (event.key === 'minutesHint' && tab !== 'minutes') continue
        if (event.meetingId && event.meetingId !== onScreenId) continue
        entries.push(event)
      }
      const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
      if (book.confirming && pickedCount > 0) {
        entries.push({
          key: 'confirmDeleteMeetings',
          tone: 'confirm',
          text: t('deleteConfirm', { n: pickedCount }),
          actions: [
            { label: t('confirm'), onClick: () => void book.deleteSelected() },
            { label: t('cancel'), onClick: () => book.setConfirming(false) },
          ],
          signature: `confirm-delete:${pickedCount}`,
        })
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
        recording,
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
      }
    }

    // ── page ──
    /** The meeting panel: layout and wiring, everything else lives in a hook or a view. */
    function MeetingPage(props) {
      const t = tr(props)
      const state = useEngineState()
      const session = useMeetingSession(t, state)
      const {
        tab,
        setTab,
        captions,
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
        hasMinutes,
        book,
        config,
        minutes,
        speakers,
        jobs,
        view,
        panel,
      } = session
      const listRef = React.useRef(null)

      React.useEffect(() => {
        const node = listRef.current
        // While a search is active the view follows the matches, not the tail.
        if (node && tab === 'transcript' && !view.query) node.scrollTop = node.scrollHeight
      }, [captions.length, tab])

      // The meeting row exists only when it has an object: a meeting to act on, or
      // a history list to manage. The first row already carries the start button.
      const rowVisible =
        tab === 'history' ? (book.history?.length ?? 0) > 0 : Boolean(book.viewing) || captions.length > 0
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
        // `tracks` is what the engine actually received from this page: if the
        // helper became ready only after capture began, the meeting is still
        // microphone-only and must not claim two tracks.
        const remoteInUse = Array.isArray(state.tracks) && state.tracks.includes('remote')
        if (remoteReady && remoteInUse) {
          context.push(h('span', { key: 'remote', style: { fontSize: 12, color: '#38bdf8' } }, t('remoteMeetingOn')))
        } else if (remote && remote.status !== 'off') {
          context.push(
            h('span', { key: 'remote', style: { fontSize: 12, color: '#fbbf24' } }, t('remoteAudioFallback')),
          )
        }
      }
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
              retranslate,
              retranslateActive,
              targets: config.targets,
              hasMinutes,
              onDiarize: speakers.diarizeNow,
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
                  reason: pickedCount === 0 ? t('reasonSelectMeetings') : undefined,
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

    // ── wiring ──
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
