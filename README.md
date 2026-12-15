# dsh-meeting

会议插件：屏幕浮窗实时转写与多语字幕、声纹区分并标注说话人、生成带时间锚点可点回原文的会议纪要。

[English](README.en.md) | 中文 | [日本語](README.ja.md)

![浮窗字幕：日语原文 + 中文、英文译文](docs/overlay-multilang.png)

## 功能

| 能力 | 说明 |
|---|---|
| 录音 | 麦克风轨与可选的电脑音频轨分别存为 16 kHz 单声道 WAV，共用同一采集时间轴；另写一份兼容用的混音 |
| 远程会议 | Windows 默认开启（macOS 新装默认关闭，可在设置→音频手动开启）：把电脑输出单独记为远程轨，与麦克风轨分别识别、分别区分说话人；系统声音未就绪时本场仅录麦克风并提示 |
| 实时字幕 | Silero VAD 分段 + SenseVoice-Small，中文 / 日语 / 英语 / 粤语 / 韩语，CPU 上延迟约 0.8–1.5 秒 |
| 浮窗字幕 | 独立窗口，透明、置顶、点击穿透；滚动显示最近三句，可同时显示多条译文 |
| 多语翻译 | 每条字幕一次模型调用，中 / 日 / EN 可多选，译文按语言分行标注；自动补翻译只在会议刚结束的 30 分钟内进行，之后用转写页的 **重新翻译** 整场重做（可换成思考模型），失败条目可重试 |
| 说话人分离 | 会后点「区分说话人」：两条轨各自按句子声纹聚类，标上「麦克风发言人 1/2」或「远程端发言人 1/2」；两端可分别指定预计人数，一轨结果不可信不会清掉另一轨；可重跑、可删除结果 |
| 精切 | 没有精切版时点「生成精切」，已有则点「重新精切」覆盖同一个版本：按整场重新分段（该合的合、该拆的拆）并重新识别，写入原会议目录下的 `recut/`；录音共用，翻译 / 纪要 / 发言人 / 精修各自独立 |
| 逐句回放 | 点句首的 ▶ 播放这一句的录音，再点一次停止；只读取需要的音频片段 |
| 转写搜索 | 转写页顶部按关键词搜索，命中高亮并显示「3/17」，Enter / Shift+Enter 前后跳转，Esc 清除 |
| 终稿精修 | 可选的 Whisper 精修：按句子的语种分段处理，中日混说时各自用对应语言识别；分轨会议逐轨精修，精修结果只写回同一轨的句子 |
| 自动纪要 | 会后自动生成会议简述（长会议会按主题补几条要点）、摘要、决策、行动项、待确认问题；结构化的候选结论先核对片段是否存在、原文引用是否一致，再由独立调用核实语义支持；通过核实的结论才进入正文并带可点回原句的链接（全文仍在转写页） |
| 阅读页面 | 左侧栏「会议」入口，转写与纪要双页签；原文优先，精修版本按需展开 |
| 多语言界面 | 界面语言跟随 DSH（中文 / English / 日本語） |
| 历史与管理 | 按时间列出已保存会议（有纪要时在时间后显示其大标题，原版没有标题时用精切版的；精切版有纪要时也亮「纪要」徽标；精切版在 `recut/` 子目录里，不单列，从「打开精切版」进入），可回看转写与纪要，也可勾选后批量删除 |
| 发言人命名 | 点击句子里的发言人标签可改名、把这一句改到别的发言人、或把整个发言人合并到另一个；结果存进会议目录 |
| 名字簿 | 改名时自动记住姓名并给出候选，设置里可移除；不保存声纹 |

| 会议页面 | 会议纪要 |
|---|---|
| ![会议页面：转写、翻译与发言人](docs/main.png) | ![会议纪要：摘要、决策、待办与全文](docs/minutes.png) |

## 安装

### 1. 安装插件

插件已发布到 npm，一条命令装好（浮窗侧车、引擎与依赖一起装）：

```powershell
dsh plugin --profile web add dsh-meeting-plugin
```

也可以从源码目录安装：

1. 把本目录放到任意位置；
2. 在 DSH 中打开 **插件 → 添加插件**，选择本目录；
3. 刷新 DSH 窗口。

左侧栏出现「会议」入口，说明安装完成。引擎只监听 `127.0.0.1:41871`。

如果直接用源码目录安装（`dsh plugin add <目录>`，pnpm 会记成 `link:`），依赖不会被安装。DSH 自带 `ws`、`sherpa-onnx-node`，引擎会自动回退到宿主那份，因此附带这些包的宿主无需额外安装；不附带这些包的宿主才需要在目录里执行一次 `pnpm install --prod`。从 npm 或 Release 的 tarball 安装始终会装好依赖。

### 2. 在设置里下载模型

点击左侧栏 **会议**，在页面右上角打开 **⚙ 设置**，找到「本地模型」：

| 组成 | 体积 | 是否必需 |
|---|---|---|
| 语音识别（SenseVoice + Silero VAD） | 约 232 MB | 必需 |
| 说话人分离（3D-Speaker CAM++） | 约 27 MB | 可选 |
| 重新精切（pyannote segmentation-3.0 + ONNX Runtime） | 约 116 MB | 可选 |
| Whisper 精修（whisper.cpp + large-v3-turbo） | 约 570 MB | 可选 |

点每行的「下载」即可，进度以 MB 显示；下载在引擎进程里进行，关闭页面不会中断。缺少识别模型时，会议页面顶部会提示到设置里下载；缺少可选模型时，对应功能自动隐藏。

### 3. 也可以用脚本（可选）

```powershell
# 仅核心（约 232 MB，必需）
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1

# 追加说话人分离（约 27 MB）
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -WithDiarization

# 追加重新精切（约 116 MB，含 ONNX Runtime）
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -WithSegmentation

# 追加 Whisper 精修（约 570 MB）
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -WithWhisper

# 全部
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -All
```

脚本是幂等的：已存在的文件会跳过，适合离线部署或批量安装。

### macOS

- macOS 12 及以上可运行麦克风会议与浮窗；「远程会议」的系统声音采集需要 macOS 14.2 及以上（使用 Core Audio tap，系统要求授予「音频录制」权限）。macOS 新装默认关闭「远程会议」，需要在设置→音频手动开启；系统声音助手的端口只绑定 `127.0.0.1`，并校验本次启动的随机 token、Origin、Host 与路径（Windows 与 macOS 相同）。
- Windows 与 macOS 各用自己的原生侧车：Windows 沿用 WPF 的 `.exe`；macOS 使用 `sidecar/macos/` 下的 `MeetingOverlay.app`（AppKit 浮窗）与 `SystemAudio.app`（Core Audio 系统声音），协议与 Windows 版本相同。
- 第一次录制远程轨时，系统会询问是否允许 `DSH Meeting System Audio` 录制音频。拒绝、未授权或 tap 创建失败时，设置会显示失败原因和重试按钮，工具栏会提示本场仅使用麦克风（不会把全零的远程轨当作正常采集）；到 系统设置 → 隐私与安全性 → 音频录制 中重新打开后点重试。麦克风权限由 DSH 桌面端申请。
- macOS 上 Whisper 精修暂未提供，设置里不会显示它的下载项；「生成精切」只在 Apple Silicon 上可用（`onnxruntime-node` 没有 darwin/x64 构建）。其余实时字幕、翻译、说话人分离、纪要可用。
- 没有付费 Apple Developer 账号时，工作流产出的 macOS 侧车是 **ad-hoc 签名**（`codesign --sign -`）；`release.ps1` 默认允许发布这类包并打印提示；要强制要求正式签名与公证时加 `-RequireSignedMac`。已发布的 ad-hoc 包在 npm/pnpm 安装后通常没有 quarantine 属性，插件可能直接运行；若 macOS 仍提示无法验证开发者或阻止打开，到「系统设置 → 隐私与安全性」点「仍要打开」（macOS 15 起；更早版本可右键 `.app` → 打开），或对 `sidecar/macos/MeetingOverlay.app` 与 `sidecar/macos/SystemAudio.app` 执行 `xattr -dr com.apple.quarantine <路径>` 后重试。
- ad-hoc 签名随构建变化：升级插件后麦克风/系统音频权限可能需要重新授权；也无法公证，不会显示已验证开发者。

## 使用

1. 点击左侧栏 **会议** → **开始新会议**，首次会请求麦克风权限；
2. 说话时，屏幕底部浮窗滚动显示字幕，可同时给出多种语言的译文；
3. 在 **⚙ 设置 → 翻译目标** 里勾选需要的语言（可多选）；录制中新加的语言只对之后说的话生效，会后新加的语言不会自动补 —— 用转写页的 **重新翻译** 补全整场；
4. 点击 **停止**：如已开始自动纪要，会议随后生成纪要；若开启了自动精修且会议长度在上限内，会先运行可选的 Whisper 精修（默认关闭，也可随时点「精修」；说话人分离需手动触发）；
5. 需要区分说话人时，点转写页工具栏的 **区分说话人**：完成后麦克风轨显示「麦克风发言人 N」，远程会议轨显示「远程端发言人 N」；两条轨分组、编号、改名和合并互不相通。可信度不足时只忽略那一轨并提示，另一轨照常保存；结果不满意可点 **删除区分**，或调整设置里的「麦克风预计人数 / 远程预计人数」后 **重新区分**；
6. 打开 **纪要** 页签查看结果，点击时间戳可跳回转写中的对应句子；
7. 需要更高精度时，点 **精修**；打开历史会议后同样可以精修。精修结果在每行的「精」按钮后面，勾选「显示精修」可一次展开全文；
8. 觉得分段不理想（一句话被切成两行、或两人抢话挤在一行）时，点 **生成精切**（已有精切版时按钮变成 **重新精切**，会覆盖同一个版本）：整场重新分段并重新识别，写入原会议目录下的 `recut/`，原会议保留；工具栏可在原版与精切版之间切换，删原版时精切版一起删除。

### 页面说明

- **转写页**：每段显示时间（点 ▶ 可回放这句）、段号、发言人、原文与译文；有精修时，行首多一个「精」开关。顶部可搜索关键词，命中处高亮，Enter / Shift+Enter 在命中之间跳转。
- **纪要页**：会议简述（短会议一段话；长会议在段落后再按主题列几条）、摘要、决策、行动项、待确认问题；锚点链接可跳回转写页的对应句。页面标题下方显示核实状态：引用已核实、部分待确认、未通过核实、未校验或校验已过期；待核实条目会列出原因，但不会带可点击链接进入正文。右上角的「生成纪要」随时重新生成（关闭自动纪要时也可用）；生成期间按钮显示「生成中…」并禁用，同一场会议不会重复生成。
- **工具栏**：第一行是插件级：状态、段数、页签（转写 / 纪要 / 历史）、显示精修、开始 / 停止、设置。第二行是屏幕上的这场会议：查看历史时先是「返回当前」和原版 / 精切版切换，然后区分说话人 / 删除区分 / 精修 / 生成精切 / 重新翻译、复制转写与搜索；纪要页是生成 / 刷新 / 复制纪要；历史页是全选 / 刷新列表 / 删除选中。第三行是临时通知：进度、成功、信息、警告与错误；成功与信息数秒后自动消失，错误常驻并可点 × 关闭，删除确认也在这里。分离、精修、精切、翻译、重译的进度只在这一行，没有内容时整行不占位。
- **说话人标签**：点击后可以改名、把这一句改到同轨的别的发言人、新建一个同轨发言人（拆分）、标为未确定，或把整个发言人合并到同轨的另一个。麦克风轨与远程轨不会自动合并。

## 设置

保存在用户数据目录的 `settings.json`（默认 `$DSH_HOME/data/dsh-meeting-plugin/settings.json`），页面上的开关与下拉会直接改写它。文件带有内部格式版本 `settingsVersion`：升级时会按版本顺序迁移旧设置，改写前保留 `settings.json.bak`；无法解析的文件会备份为 `settings.json.corrupt`，再用默认值启动。

| 键 | 默认 | 作用 |
|---|---|---|
| `refine` | `false` | 开启停止后的自动精修；默认关闭。页面上的「精修」按钮可手动触发（当前会议或打开的历史会议） |
| `refineMaxMinutes` | `30` | 自动精修的长度上限 |
| `threads` | `14` | Whisper 使用的 CPU 线程数 |
| `translateTo` | `[]` | 翻译目标；默认为空，在设置里按需勾选 |
| `translateModel` | `auto` | 实时翻译使用的模型，可在设置里选择 |
| `translateEffort` | `off` | 翻译的思考档位：`auto` / `off` / `low` / `high` / `max`；字幕默认关闭思考，最快 |
| `translateContext` | `2` | 翻译时附带前几句原文作为参考（0–5 句，`0` 关闭） |
| `retranslateModel` | `auto` | 重新翻译使用的模型，可与实时翻译不同 |
| `retranslateEffort` | `auto` | 重新翻译的思考档位：`auto` / `off` / `low` / `high` / `max`；默认跟随模型 |
| `retranslateBudget` | `8000` | 单次重新翻译请求的预估输出 token 上限（500–32000）；越大一次翻的行越多，回复被截断时会自动拆小重试 |
| `remoteMeeting` | Windows `true`；macOS 新装 `false` | 远程会议：把电脑输出单独记为远程轨，与麦克风分别识别和分离；需要 sidecar，建议戴耳机，下一场会议生效；macOS 需在设置里手动开启 |
| `micProcessing` | `clean` | 麦克风处理：`clean` 只关闭降噪；`raw` 不做处理；`call` 全部开启 |
| `micDeviceId` | 空 | 输入设备 ID；空为系统默认。在「设置 → 音频」里选择 |
| `autoMinutes` | `true` | 会后自动生成纪要 |
| `minutesModel` | `auto` | 纪要使用的模型，可在设置里选择 |
| `minutesEffort` | `auto` | 纪要的思考档位：`auto` 跟随模型；关闭更快更省，但可能降低纪要质量 |
| `minutesLanguage` | `auto` | 纪要输出语言：`auto`（会议主导语言）、`zh`、`ja`、`en` |
| `minutesPrompt` | `空` | 纪要附加提示：原样追加到生成提示词，可写别名、术语与纠偏要求 |
| `minRms` | `0.002` | 低于该能量的语音段会被丢弃（默认约 -54 dBFS，调高更严格） |
| `micExpectedSpeakers` | `0` | 麦克风轨预计发言人数；`0` 为自动估计，`1` 直接归为一个发言组，`2–20` 按该人数分组 |
| `remoteExpectedSpeakers` | `0` | 远程轨预计发言人数；语义同上，只统计电脑输出中实际讲话的人 |
| `expectedSpeakers` | `0` | 旧版单轨会议的兼容回退：首次升级读取旧设置时会把旧值迁到「麦克风预计人数」，并在生效配置中清零此字段；改过麦克风预计人数后不再使用 |
| `meetingLanguage` | `auto` | 会议语言：`auto` 为多语会议（逐句判断），`zh` / `ja` / `en` 锁定单语 |
| `overlayEnabled` | `true` | 是否显示悬浮字幕窗；关闭只隐藏浮窗，录音、转写、翻译和纪要照常运行，切换立即生效 |
| `overlayScale` | `1` | 浮窗缩放（0.6–1.5），低分辨率下调小 |
| `overlayDrag` | `false` | 浮窗可拖动；开启后关闭点击穿透 |
| `overlayLines` | `3` | 浮窗显示行数（2-5），行数越多实时翻译覆盖越广 |

`auto` 表示取 DSH 模型目录中的第一个；也可以在选择框里指定具体模型。

## 数据

```
meetings/<时间戳>/
  audio.wav              16 kHz 单声道兼容混音（旧版会议的精修和旧工具读取它）
  mic.wav                麦克风轨：16 kHz 单声道独立采集
  remote.wav             远程轨：电脑输出的 16 kHz 单声道副本（仅远程会议开启时）
  tracks.json            分轨清单：轨名、文件、样本数、远端丢弃的样本数
  transcript.jsonl       实时字幕 {seq,id,t0,t1,text,lang}
  transcript.final.jsonl 终稿：原文 + source（mic/remote）+ 轨内 speaker + refined
  transcript.whisper.jsonl Whisper 精修结果（按同语种片段分别识别）
  speakers.json          分轨说话人结果：每轨人数、可信度（silhouette / 最大簇占比）、组内句数与时长
  speaker-names.json     你给发言人起的名字（改名或合并后由页面写入）
  translations.json      { "s0001": { "zh": "…", "ja": "…" } }
  meta.json              开始时间、时长、段数
  minutes.md             会议简述 + 摘要/决策/行动项/待确认，带 #sNNNN 锚点
  minutes.audit.json     结构化 claims、核实结果、原文引用、修复记录与内容/转写摘要
  recut/                 精切版：自己的 transcript.jsonl / meta.json（recutOf 指向原会议）/
                         speakers.json / translations.json / minutes.md / minutes.audit.json；
                         录音与 tracks.json 直接复用父目录
```

插件目录只放代码和随包发布的可执行文件，升级会整体替换，所以历史会议、设置和模型都在 DSH home 下（`$DSH_HOME` 未设置时为 `~/.dsh`），并按用途分到三个目录：

```
$DSH_HOME/
  data/dsh-meeting-plugin/
    meetings/          上面的历史会议目录
    settings.json      这台机器的面板设置
    speakers.json      跨会议的名字簿（只存名字，不存声纹）
  cache/dsh-meeting-plugin/
    models/            语音识别等模型
    ort/               精切用的 ONNX Runtime
  state/dsh-meeting-plugin/
    logs/              运行日志
```

可分别用 `DSH_MEETING_DATA`、`DSH_MEETING_CACHE`、`DSH_MEETING_STATE` 覆盖这三个根目录；引擎接收 `--data`、`--models`/`--cache` 与 `--root`。旧版本写在插件目录里的数据，如果新版本第一次启动时旧目录还在且新位置没有对应项，会复制到新位置：不删旧文件，不覆盖已有新数据，并在 data 根写入 `.migrated-from-plugin-dir.json` 防止重复导入。若升级过程已经替换了旧插件目录，旧文件无法从新版本恢复，升级前请先备份旧插件目录里的 `meetings/`、`settings.json`、`speakers.json`（想离线保留模型就一并备份 `models/`）。

## 精度与限制

- **原文为准**：界面始终显示 SenseVoice 的原文，Whisper 结果作为可展开的参考；纪要与工具输出同样基于原文。
- **核实的是转写，不是现实**：程序会确定性检查片段、原文引用、时间和规范说话人；内容是否被支持由一次独立的模型核实判断，仍可能出错。没有核实记录或转写/说话人/Whisper 精修后来改动的纪要显示为未校验或已过期。标记为已核实的也只是相对于当次转写快照成立；重要决定、负责人和期限仍建议点回原文确认。会话里的 `meeting_write_minutes` 写入才带核实记录，直接手写 `minutes.md` 会被当作未校验。核实模型不可用时不会写出全待核实稿覆盖已有纪要：自动流程退避重试，工具调用直接报错，原文件保持不变。
- **幻觉过滤**：静音段上 Whisper 可能"背"出广告或频道口播，这类文本以及长度异常的行会被丢弃。
- **麦克风与远程轨**：麦克风处理方式与输入设备在「设置 → 音频」里选：`clean`（默认）只关闭降噪，保留回声消除与自动增益；`raw` 关闭全部处理；`call` 全部开启。开启「远程会议」后，电脑默认输出设备上的全部声音（不只是会议软件）进入远程轨。两轨在同一个 AudioWorklet 时钟上对齐，远端暂未到达时以静音占位。远端缓冲上限为 1 秒；一次超过上限的卡顿会丢弃最旧的远端缓冲并追回实时，避免从此静音，代价是丢失一段远端音频、远端可能相对麦克风前移，丢弃帧数记入 `tracks.json`。正常情况下麦克风处理、设备延迟和约 50 ms 预缓冲仍可能带来数十毫秒级偏差。建议戴耳机，否则外放回声会同时进入麦克风轨。
- **声源不等于身份**：「麦克风发言人」表示该声纹簇出现在麦克风采集轨上，并不证明此人物理上在房间内；外放、回声消除和旁听者都可能造成串轨。「远程端发言人」是电脑输出里聚出的声纹簇，不包含会议平台的参会者身份；所有远端参与者被会议软件混在同一个输出端，双轨不能把他们拆成平台级的逐人音轨。电脑上的通知、音乐也可能进入远程轨。
- **说话人分离**：每一轨用自己的音频和字幕片段做嵌入与聚类，两轨不共用一个嵌入空间。单人久说、多人抢话、远场录音仍会降低准确度。自动模式下质量不够时引擎只拒绝出问题的那一轨并提示，另一轨照常保存；为某轨填写预计人数即按该人数强制分组（`1` 直接归一组），仍会在报告中保留低可信度警告。也可手动改标签或合并，但只在同一轨内生效。
- **重新精切**：实时分段按静音切分，停顿会切断句子、抢话会挤进一行。「生成精切 / 重新精切」按整场重新判定换人点（两侧各持续约 0.7 秒才判定为换人）再把短间隔接回去，随后重新识别每一段。因此**精切版的文字会与原文有出入**——它是重新识别，不是同一份文本重排。精切版是原会议目录下的 `recut/`：录音共用，翻译、纪要、发言人、精修各自独立；再次精切会覆盖它（新结果写成功后才替换上一版），删除原会议会连同精切版一起删除。
- **平台**：Windows 10/11 x64（浮窗依赖 .NET Framework 4.8）；macOS 12+（浮窗与麦克风），macOS 14.2+ 支持系统声音。macOS 的 Whisper 精修暂未提供，精切需要 Apple Silicon。
- 录音前请确认在场人员知情。

## 故障排查

- **页面显示「会议引擎未启动」，设置里下载模型报 `TypeError: Failed to fetch`**：这是引擎进程没起来，浏览器连不上 `127.0.0.1:41871`，不是模型源的问题。先看插件目录下 `logs/` 里当天的 `logs/engine-YYYY-MM-DD.log`（日志按天轮转，只保留最近三天）。最常见的原因是**源码目录安装（`link:`）但没有安装依赖**，日志里会出现 `Cannot find package 'ws'`；在该目录执行一次 `pnpm install --prod` 再重启插件即可。从 Release 的 tarball 安装不会遇到这个问题。
- **从 GitHub 下载 tarball 超时**：pnpm 继承的是 DSH 进程的环境；本机需要代理时，在启动 DSH 前设置 `HTTPS_PROXY` / `HTTP_PROXY`，或在 `.npmrc` 里配置 `https-proxy`。
- **模型下载失败或停滞**：模型由引擎里的 PowerShell 下载（走系统代理），与浏览器无关；进度显示在设置里，失败原因写入 `logs/engine-YYYY-MM-DD.log`。
- **长会议生成纪要超时**：纪要现在有生成候选和独立核实两次模型调用，每次都把转写作为上下文，默认每次 300 秒，可用环境变量 `DSH_MEETING_MINUTES_TIMEOUT_MS` 调大；核实不可用或超时时，候选条目会降级到待核实区而不会显示为已核实。页面最多等待 20 分钟，会显示「生成超时」而不是一直转圈；如果经常接近上限，可以在设置里把「纪要思考」从「高」降到「自动」或「关闭」。

## 开发

一次检查（需要 Node 24 与 pnpm 11；DSH 运行时里两个都有）：

```powershell
pnpm build:client   # 把 src/client.js 与 src/client/* 构建成公开入口 client.js
pnpm check          # eslint + prettier --check + 无模型离线测试
pnpm test:offline   # 只跑确定性的无模型测试
pnpm test           # tools/run-tests.mjs：全部断言检查，缺 models/ 或侧车的自动跳过
pnpm lint           # eslint
pnpm format         # prettier --write .
pnpm format:check   # prettier --check .，提交前跑这个
```

模块边界、注释与测试约定见 [CONTRIBUTING.md](CONTRIBUTING.md)、[架构说明](docs/ARCHITECTURE.md)、[数据格式](docs/DATA_FORMATS.md) 和 [开发与测试说明](docs/DEVELOPMENT.md)。根 `client.js` 是生成产物，不能直接手改。

`tools/run-tests.mjs` 也能指定模型目录或只跑一个：

```powershell
node tools/run-tests.mjs                     # 默认用仓库里的 models/ 与 samples/
node tools/run-tests.mjs --models D:\models  # 换一个模型目录
node tools/run-tests.mjs --only cluster      # 只跑一个
```

`tools/test-diarize.js` 与 `tools/test-refine.js` 是排练脚本：只打印模型听到了什么，不做断言，因此不在上面的一键检查里。

单独跑某一个脚本：

```powershell
$node = '<node.exe 路径>'

# 离线识别
& $node engine\test-wav.js samples\test-zh.wav models zh

# 说话人分离（可选第三个参数传会议目录，复用它的字幕分段）
& $node tools\test-diarize.js samples\mixed.wav models
& $node tools\test-diarize.js meetings\20261208-144441\audio.wav models meetings\20261208-144441

# 时间轴单测：每段的 t0/t1 必须与源音频逐样本对应（只需要 VAD 模型）
& $node tools\test-timeline.js samples\test-two-speakers.wav models

# 聚类算法单测（不需要模型）
& $node tools\test-cluster.js

# 客户端结构（i18n 字典、slot 注册）
& $node tools\test-client.cjs

# 整场重新精切（写入 <会议目录>/recut，不动原会议）
& $node tools\run-recut.js meetings\20261208-144441 models

# 启动引擎（调试用）
& $node engine\server.js --models models --root meetings --port 41871
```

重新编译浮窗与远程会议的侧车：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-sidecar.ps1
```

脚本使用系统自带的 .NET Framework 编译器（无需 SDK），默认把两个 `.exe` 写到 `sidecar\`；`-Only overlay` 只编译浮窗，`-OutDir <目录>` 换个输出目录。`/codepage:65001` 由脚本固定传入：`Overlay.cs` 是没有 BOM 的 UTF-8，少了它里面的「中」「日」「｜」会编译成乱码。

macOS 的两个侧车只能在装有 Xcode 命令行工具的 Mac 上构建。产物是 universal（arm64 + x86_64）的 `.app`，签名方式由环境变量 `MACOS_SIGN_IDENTITY` 决定：不设时做 ad-hoc 签名（无需付费账号；用户可能需手动放行），设置后使用 Developer ID 签名：

```bash
bash scripts/build-macos-sidecars.sh
```

### 新增界面语言

1. 在 `src/client/i18n.js` 的 `DICT` 中加一份字典（键和 `{占位符}` 与 `en` 保持一致）；
2. 新增 `locale/<tag>.json`，填写 `meta.title` 与 `meta.description`；
3. 如需翻译文档，再加 `README.<tag>.md`。

改完运行 `pnpm build:client`；`tools/test-client-modules.mjs` 会校验键和占位符一致，`tools/test-client-bundle.mjs` 会拒绝过期的打包结果。

## 发布（维护者）

```powershell
$env:NPM_TOKEN = '<npm publish token>'
pwsh tools/release.ps1 -Version 0.4.2 -Notes "本次改动"
```

- `release.ps1`：重新编译 Windows 侧车 → 更新 `package.json` → 提交并推送 → 触发 GitHub Actions 的 `macos-sidecars` 工作流（在 `macos-15-intel` runner 上交叉编译、签名、公证两个通用 `.app`）→ 等待并下载 artifact，解包提交 `sidecar/macos/` → `pnpm pack`（修正 tarball 中 macOS 二进制的可执行位）→ 发布到 npm → 创建 GitHub Release（同时挂上带版本号与不带版本号两个 `.tgz`）→ 依次校验 registry 里的版本、registry 的 tarball 和 Release 资产 URL。省略 `-Version` 时自动递增补丁号，`-DryRun` 只打印步骤。
- 发布机仍然只需要 Windows：Swift 编译在 GitHub 的 macOS runner 上完成，Windows 只负责触发、下载和打包。`-MacRunId <id>` 可以复用一次已经手动触发的工作流运行；失败后可用 `-SkipBump` 续跑。没有配置下面这些 GitHub Secrets 时，工作流只产出 ad-hoc 签名包；`release.ps1` 默认允许发布 ad-hoc 包并打印提示；要强制要求 macOS 侧车**已正式签名且已公证**时加 `-RequireSignedMac`（`-AllowAdHocMac` / `-AllowUnsignedMac` 仍作为兼容参数接受）。复用构建或下载 artifact 时会校验 manifest 的源码 commit 与是否仍匹配当前 macOS 源文件，并校验两个 `.app` 可执行文件的 SHA-256 与 manifest 一致；拒绝版本相同但来源或内容对不上的包。新的 macOS 助手使用 manifest `protocol: 2` 的握手；`protocol` 小于 2 的旧 `.app`（包括本次源码更新后尚未重编的包）会被宿主禁用，必须先重新运行 `macos-sidecars` 工作流生成新包。
- 在 GitHub 仓库的 Settings → Secrets and variables → Actions 中配置（名称固定）：`MACOS_SIGN_IDENTITY`（如 `Developer ID Application: Name (TEAMID)`）、`MACOS_CERT_P12`（导出的 .p12 的 base64，含证书与私钥）、`MACOS_CERT_PASSWORD`、`MACOS_KEYCHAIN_PASSWORD`（临时钥匙串的任意密码）、`MACOS_NOTARY_KEY_P8`（App Store Connect API 的 .p8，原文或 base64）、`MACOS_NOTARY_KEY_ID`、`MACOS_NOTARY_ISSUER_ID`。工作流定义在 `.github/workflows/macos-sidecars.yml`，签名/公证都只在 macOS runner 上做，凭据不要放进仓库。
- `tools/fix-pack-modes.mjs`：Windows 上的 `pnpm pack` 会把所有 tar 条目写成 0644（Windows 文件系统没有可执行位），本脚本在打包后把 macOS `.app` 内的目录与 `Contents/MacOS/*` 改成 0755；`release.ps1` 发布的是修正后的 tarball。`tools/test-pack-modes.mjs` 覆盖这一点。
- `publish-awesome.ps1`：只在要改商店条目时用一次。条目指向 `releases/latest/download/dsh-meeting-plugin.tgz`（资产名不带版本号），以后每次发版都会自动跟上，不需要再为 tarball 提 PR。

依赖 Node（默认使用 DSH 运行时里的 node）、pnpm、已登录的 `gh`，以及环境变量 `NPM_TOKEN`（npm 的 publish token）。

## 许可

MIT。随项目下载的模型各自遵循其原始许可：SenseVoice、Silero VAD、3D-Speaker CAM++、Whisper。
