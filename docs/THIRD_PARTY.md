# Third-party notices

The plugin's own source is MIT-licensed. Optional models and the ONNX Runtime are
downloaded separately and remain under their own licenses.

## Speaker separation

- **pyannote/speaker-diarization-community-1 pipeline** — segmentation,
  WeSpeaker ResNet34 speaker embeddings, PLDA parameters, AHC and VBx. Upstream:
  [pyannote/speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1).
  The community-1 model card is CC BY 4.0; `pyannote/segmentation-3.0` is MIT;
  WeSpeaker is by the WeSpeaker authors (CC BY 4.0 for the pyannote wrapper).
  The PLDA/VBx parameters are derived from the upstream pyannote.audio and
  BUT Speech@FIT work; retain their attribution when redistributing.
- **Diarization artifacts** — pinned copies published at
  [briox/diarization-js-community-1](https://huggingface.co/briox/diarization-js-community-1):
  `segmentation-3.0.onnx` (MIT), `embedding-resnet34.onnx` (CC BY 4.0) and
  `plda-params-vbx.json`.
- **diarization-js 0.1.0** — JavaScript implementation of the pipeline, by
  Brieuc Lambert, Apache License 2.0. The installed npm package includes its
  `LICENSE` and `NOTICE`. `engine/lib/diarization-pipeline.js` is an adapted
  copy of its `dist/pipeline.js` (Apache-2.0) that uses the project's optimized
  AHC implementation and reports clustering progress.
- **Microsoft ONNX Runtime** — distributed as the `onnxruntime-node` and
  `onnxruntime-common` npm packages, MIT License. The plugin downloads the
  runtime into its cache on first use instead of bundling it.

## Other local models

SenseVoice, Silero VAD and Whisper are downloaded separately and keep their
respective upstream licenses. See each model card in the downloaded cache for
the exact terms.
