# 说话人分离：选型与验证

## 选型

准确性优先时，当前版本采用 **pyannote/speaker-diarization-community-1** 的
完整管线，并通过 `diarization-js@0.1.0` 在 Node 中运行导出的 ONNX 模型：

1. `segmentation-3.0.onnx` 以 10 秒滑窗、1 秒步长输出每帧的本地说话人活动；
2. `embedding-resnet34.onnx` 为每个窗口内的本地说话人提取 WeSpeaker 声纹，
   默认排除重叠帧，避免把两个人的声音平均成一个向量；
3. PLDA 参数、AHC 初始聚类和 VBx 重聚类得到全录音统一的说话人编号；
4. 重建帧级时间线，再将字幕逐条对齐到时间线。

它取代了旧版“每条字幕切一段 → 一个 CAM++ 向量 → k-means + silhouette 选人数”。
旧流程在字幕跨说话人、句子太短或一个句子只有半句被切出来时会直接抽到混合或
残缺声纹；新流程先独立解决“谁在何时说话”，字幕只负责最后的文本归属。

没有采用 Python + PyTorch 的官方代码或 Sortformer：两者部署体积与 GPU/依赖成本
明显更高；community-1 的 ONNX 路线在保持同一模型家族和 VBx 聚类的同时，只增加
约 34 MB 模型和已有的共享 ONNX Runtime。代价是推理时间和内存高于旧 CAM++，
这是准确性优先时接受的取舍。

模型文件放在 `models/diarization/community1/`：

| 文件 | 大小 | 来源 |
|---|---|---|
| `segmentation-3.0.onnx` | 5.6 MB | pyannote segmentation-3.0，社区镜像导出的 ONNX |
| `embedding-resnet34.onnx` | 25.3 MB | pyannote community-1 的 WeSpeaker ResNet34 |
| `plda-params-vbx.json` | 1.0 MB | community-1 的 PLDA/VBx 参数 |

下载地址固定在 [engine/lib/model-urls.json](../engine/lib/model-urls.json) 的提交
版本上，每个文件同时固定 SHA-256；下载文件落盘前会校验，脚本启动或应用内下载
流程复用已有文件时也会校验，不匹配就重新下载。许可证与署名见
[THIRD_PARTY.md](THIRD_PARTY.md)。模型、参数与运行库都只在本机运行。

## 字幕对齐规则

每条字幕保留原有 `id/t0/t1/text`，不重切、不改写：

- 取该字幕时间范围内覆盖时长最长的说话人；
- 只有该说话人占已检测语音的**严格多数**（>50%）才归属；
- 置信度为“多数占比 × 字幕中被声纹时间线覆盖的比例”，低于 0.25 时留空；
- 50/50 均分、三方均分、以及声纹时间线没有覆盖的字幕都留空，不再按前后邻居猜；
- 一轨有标签的字幕覆盖率低于 25% 或没有任何标签时，该轨自动结果被拒绝；
- 编号按首次出现重排为 1..N，仍为每轨独立的数字命名空间。

一条字幕若真的跨两人，仍只能有一个标签；它会归给占多数的一方并留下较低的置信度。
要拆开这句话，应使用精切或手动改派。这是字幕级数据格式的限制，不是声纹模型能
凭空拆开的文本。

预计人数设置 `1` 仍直接把本轨归为一组；`2–20` 不再强行限制 community-1 的人数，
只在质量报告里记录 `requestedSpeakers` 与 `speakerCountMatches`。强制一个小于真实
人数的 K 会系统性合并说话人，与准确性优先的目标冲突。

## 本地验证

| 录音 | 旧 CAM++ 自动结果 | 新 community-1 自动结果 |
|---|---|---|
| `samples/test-two-speakers.wav`（29.1 秒） | 2 人，7 条字幕 | 2 人，7 个话轮；7 条字幕全部对齐且与旧分组一致 |
| 官方 `0-four-speakers-zh.wav`（56.9 秒） | **2 人**（把 4 人合并成 2 组） | 帧级时间线 **4 人**、15 个话轮；47 个窗口、73 个有效声纹，VBx 得到 4 簇。7 条实时 VAD 字幕中 3 人获得标签、1 条跨说话人均分而留空，说明字幕本身还需要精切拆分 |

第二条是带有 4 人参考结果的 sherpa-onnx 公开示例录音；旧自动模式明显少检出了
2 人，新管线恢复为 4 人。这两条只是冒烟对照，不等同于带 DER 标注的完整基准，
真实会议还会受重叠、混响、远场和轨道混合影响。

复现：

```powershell
node tools/test-diarize.js samples/test-two-speakers.wav models
node tools/test-diarize.js path\to\0-four-speakers-zh.wav models
pnpm test
```

前者输出话轮、字幕归属与质量报告；`pnpm test` 覆盖对齐纯函数、模型/运行库能力
判定、真实两轨录音的端到端分离，以及原有引擎回归。首次运行需要先下载模型和
ONNX Runtime。

## 长音频与资源占用

`tools/test-diarize-worker.mjs` 将双人样例重复为 116.4 秒，通过真实 worker 处理，
验证进度消息、事件循环持续响应、全部字幕对齐且仍为 2 人。`pnpm test` 在本机
约 20 秒完成。

更长的手动基准可用：

```powershell
node tools/benchmark-diarization.js samples/test-two-speakers.wav 10 models
```

本机 CPU 结果（同一段双人音频重复，无 GPU）：

| 时长 | RTF | 处理耗时 | 说话人数 | 覆盖率 | 峰值 RSS |
|---|---|---|---|---|---|
| 116.4 秒 | 0.17 | 约 20 秒 | 2 | 99.8% | 由 worker 结束时释放 |
| 5.3 分钟 | 0.23 | 75 秒 | 2 | 99.8% | 798 MB |
| 10.2 分钟 | 0.34 | 209 秒 | 2 | 99.8% | 1008 MB |

为控制内存，精度优先配置把分段和声纹批量从库默认的 32/64 降到 8/8。5.3 分钟
基准的峰值 RSS 因此从约 2.6 GB 降到约 0.8 GB，代价是处理时间从约 57 秒增加到
75 秒；聚类结果与字幕归属不变。这部分是重复音频的规模测试，不是带标注的 DER
评测。

## 已知边界

- 输入仍是麦克风轨与远程轨两路混音，不能恢复会议平台中的真实参会者身份；远端
  多人是同一轨上的声纹簇。外放回声、通知音和音乐仍会污染声纹。
- 远程轨或麦克风轨上抢话很严重时，任何单标签字幕都只能选占多数的一方。
- 新模型首次分离会加载两个 ONNX 会话；上面的基准里 10 分钟音频峰值 RSS 约 1 GB。
  推理在独立 worker 中执行，不阻塞 `/state`、录制或界面，worker 结束后释放会话。
- 质检失败或留空的字幕会在界面汇总提示：显示已归属数量、待确定数量、跨说话人
  数量，以及预计人数与自动人数是否一致；可以据此手动指定或先精切再重新区分。
- ONNX Runtime 1.31.1 没有 macOS Intel 构建，因此 Intel Mac 不再提供说话人分离；
  Apple Silicon Mac、Windows x64 可用。该限制与现有精切一致。
