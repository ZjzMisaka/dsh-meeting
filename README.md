# dsh-meeting

面向 DeepSeek Harness 的本地会议记录插件。它采集麦克风与可选的电脑音频，在浮窗中显示实时字幕和多语翻译，保存分轨转写与说话人标签，并生成可跳回原文的会议纪要。语音识别与说话人分离在本机运行，翻译和纪要使用 DSH 已配置的模型。

[English](README.en.md) | 中文 | [日本語](README.ja.md)

![浮窗字幕：日语原文 + 中文、英文译文](docs/overlay-multilang.png)

## 功能

| 能力 | 说明 |
|---|---|
| 录音 | 麦克风与可选的电脑输出分别保存为 16 kHz 单声道 WAV，共用采集时间轴；系统声音不可用时本场只录麦克风；麦克风断开时录音继续并补静音，原设备返回后自动接回，也可在非阻塞提示中选择本场使用的其他设备 |
| 实时字幕 | 本地语音活动检测与语音识别，支持中、日、英、粤、韩语；独立浮窗显示最近几句 |
| AI校正（实验） | 默认关闭。原始转写先显示，再由所选模型按会议提示词异步校正，删除与新增内容以红绿 diff 显示；原文保留，翻译开启时校正与翻译合并为一次调用；纪要同时参考原文与校正文本并按语境核实 |
| 翻译 | 每条字幕可翻译为多种语言，按语言标注；支持设置模型、思考档位和上文参考 |
| 重新翻译 | 对整场会议重新翻译，可更换模型和思考档位，适用于补语言或提高质量 |
| 说话人分离 | pyannote community-1 对每轨整场音频做帧级分离，再对齐字幕；标签、改名和合并均按轨独立 |
| 本地声纹 | 仅通过「说话人」页签的「试听并记住…」手动登记：先试听并勾选片段，再确认合并或新增；同一人同音轨可保存多条模板（相近自动合并，满 5 条可选一条替换）；`设置 → 声纹` 可试听、改名、合并、删除模板或档案；可开启会中自动匹配，区分后也可手动“匹配声纹”；声纹与试听片段仅在本机，不上传 |
| 逐句回放与搜索 | 点击句首播放对应录音；关键词搜索并在命中之间跳转 |
| 精修 | 可选的 Whisper 终稿，对多语种内容分段识别，分轨会议逐轨处理 |
| 精切 | 按整场录音重新分段并识别，写入原会议的 `recut/`；原版保留，翻译、纪要、发言人与精修各自独立，原版 AI 校正的文字修正按对齐迁移到精切版对应字幕 |
| 纪要 | 生成会议简述、摘要、决策、行动项和待确认问题；原文引用与时间锚点可跳回转写 |
| 核实 | 程序检查片段、原文引用和时间，独立模型判断引用是否支持结论；未核实条目留在原位并附批注，仍可点击回听，记录写入 `minutes.audit.json`。第一次模型返回后先显示标明「尚未核实」的临时草稿，核实完成后自动替换；核实失败则保留上次正式纪要 |
| 历史与管理 | 按时间查看历史会议，支持原版/精切版切换、批量删除；名字簿记住已用过的发言人姓名 |
| 界面 | 跟随 DSH 语言，提供中文、English、日本語 |

## 安装

需要 DSH 桌面端与可用的本地模型。

### 安装插件

```powershell
dsh plugin --profile web add dsh-meeting-plugin
```

从源码目录安装时，在 DSH 的 **插件 → 添加插件** 中选择项目目录，并确保依赖已安装；开发环境的设置见[开发说明](docs/DEVELOPMENT.md)。

### 下载模型

打开左侧栏 **会议 → ⚙ 设置 → 本地模型**，选择所需组件下载：

| 组件 | 体积 | 说明 |
|---|---|---|
| 语音识别（SenseVoice + Silero VAD） | 约 232 MB | 必需 |
| 说话人分离（pyannote community-1 + ONNX Runtime） | 约 34 MB（与精切共用运行库） | 可选 |
| 精切（pyannote segmentation + ONNX Runtime） | 约 116 MB | 可选 |
| Whisper 精修（large-v3-turbo） | 约 570 MB | 可选 |

脚本安装方式：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -All
```

脚本可重复执行，已存在的文件会跳过；`-WithDiarization`、`-WithSegmentation`、`-WithWhisper` 用于按需追加。

### Windows

- 支持 Windows 10/11 x64。浮窗依赖 .NET Framework 4.8；发布包已包含编译好的 WPF 侧车 `.exe`，无需本地编译。
- 新装默认开启「远程会议」，把电脑默认输出保存为独立远程轨。电脑上的通知、音乐等非会议声音也会进入该轨。

### macOS

- macOS 12 及以上支持麦克风会议与浮窗；系统声音采集需要 macOS 14.2 及以上，并使用 Core Audio tap。新装默认关闭「远程会议」，可在设置 → 音频中开启。
- 使用 `sidecar/macos/` 下的 AppKit 浮窗 `MeetingOverlay.app` 与 Core Audio 助手 `SystemAudio.app`，与 Windows 侧车协议相同。
- 首次录制远程轨时，macOS 会请求 `DSH Meeting System Audio` 的录制权限。权限被拒绝或助手尚未就绪时，本场只录麦克风，设置中会显示原因和重试入口。授权位置为系统设置 → 隐私与安全性 → 音频录制。
- macOS 暂不提供 Whisper 精修；精切和说话人分离仅支持 Apple Silicon。实时字幕、翻译和纪要功能不受影响。
- 未配置 Developer ID 时，macOS 侧车为 ad-hoc 签名。升级后可能需要重新授予麦克风或系统音频权限。若系统阻止打开，可在系统设置 → 隐私与安全性中允许，或对相应 `.app` 执行 `xattr -dr com.apple.quarantine <路径>`。签名与公证配置见[发布说明](docs/RELEASING.md)。

## 快速开始

1. 点击左侧栏 **会议 → 开始新会议**，首次使用时授予麦克风权限。
2. 在 **设置 → 翻译目标** 中勾选需要的语言；录制中新增的目标语言只作用于之后的内容。
3. 说话时浮窗显示字幕；点击 **停止** 后，按设置运行自动精修和自动纪要。修正纪要或翻译可在转写、纪要页签中手动触发。
4. 需要区分说话人时点击 **区分说话人**；点击发言人标签可以改名、拆分或合并同轨发言人。
5. 在转写页搜索、逐句回放或使用 **精修 / 生成精切**；历史会议从 **历史** 页签打开。

详细操作见[使用说明](docs/USAGE.md)，中文功能与限制说明见 [DETAIL.md](docs/DETAIL.md)。

## 设置与数据

设置保存在用户数据目录的 `settings.json`，键、默认值与作用见[设置参考](docs/SETTINGS.md)。完整默认值也由 [contracts.js](lib/contracts.js) 定义。

历史会议、设置、名字簿、模型缓存和日志存放在 DSH home 下的独立数据目录，不随插件升级被替换。会议目录结构、设置迁移和旧版数据迁移见[数据格式](docs/DATA_FORMATS.md)。可通过 `DSH_MEETING_DATA`、`DSH_MEETING_CACHE`、`DSH_MEETING_STATE` 调整根目录。

## 注意事项

- 会议纪要是对转写内容的辅助整理。核实记录只说明引用与当次转写快照一致，不代表事实已经得到独立确认；重要决定、负责人和期限应回看原文。
- 「麦克风发言人」与「远程端发言人」是采集轨上的声纹聚类，不是会议平台中的参会者身份。外放、回声、通知和音乐可能进入相应轨道，建议使用耳机。声纹档案和试听片段为可选项，仅保存在本地插件数据目录，不会上传；删除会议默认保留它们，确认删除时可选择同时删除相关声纹，删除名字簿里的名字不再删除声纹。
- 精切版是重新识别后的转写，文字可能与实时原文不同。再次精切会覆盖当前精切版，删除原会议也会删除其精切版。
- Whisper 可能对静音或低信噪比片段生成无关文本，程序会过滤部分异常结果，但仍建议抽查。
- 录音前请确认在场人员知情。

更多限制与常见问题见[使用说明](docs/USAGE.md)和[故障排查](docs/TROUBLESHOOTING.md)。

## 开发

需要 Node 24 与 pnpm 11：

```powershell
pnpm install --frozen-lockfile
pnpm build:client   # 从 src/client.js 与 src/client/* 生成根目录 client.js
pnpm check          # ESLint、格式检查和无模型测试
pnpm test:offline   # 仅无模型测试
```

模块边界、测试方式与发布流程见 [CONTRIBUTING.md](CONTRIBUTING.md)、[架构说明](docs/ARCHITECTURE.md)、[开发与测试](docs/DEVELOPMENT.md) 和[发布说明](docs/RELEASING.md)。根目录 `client.js` 为生成产物，不应直接编辑。

## 许可

MIT。随项目下载的模型与运行库遵循各自许可：SenseVoice、Silero VAD、pyannote community-1、WeSpeaker、ONNX Runtime、Whisper；详见[第三方说明](docs/THIRD_PARTY.md)。
