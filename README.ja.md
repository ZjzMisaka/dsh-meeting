# dsh-meeting

会議プラグイン：画面のフローティング表示でリアルタイム文字起こしと多言語字幕、声紋による話者分離と話者名、時刻アンカーから原文へ戻れる議事録を生成します。

[English](README.en.md) | [中文](README.md) | 日本語

![フローティング字幕：日本語の原文に中国語・英語の訳](docs/overlay-multilang.png)

## 機能

| 機能 | 内容 |
|---|---|
| 録音 | マイク（任意でシステム音声をミックス）→ 16 kHz モノラル WAV。無音も含めて連続書き込みし、字幕と時間軸を一致させる |
| リモート会議 | 設定でオンにすると PC のシステム音声を会議にミックス。既定はオフで、従来の動作は変わりません |
| リアルタイム字幕 | Silero VAD + SenseVoice-Small。中 / 日 / 英 / 広東語 / 韓国語、CPU で遅延 0.8–1.5 秒ほど |
| フローティング字幕 | 独立ウィンドウ。透明・最前面・クリック透過で直近 3 行を表示し、訳文を言語ごとに並べる |
| 翻訳 | 字幕 1 件につき 1 回のモデル呼び出し。中 / 日 / EN を複数選択でき、訳文には言語タグが付く。自動の補完は会議終了後 30 分以内だけで、その後は文字起こしタブの **再翻訳** で会議全体をやり直せます（思考モデルも可）。失敗した行は再試行できます |
| 話者分離 | 会議後に **話者を分ける** を押すと、行ごとの声紋をクラスタリングして人数を自動推定し、各行に「話者 1/2/3」を付与。再実行も削除もできます |
| 再分割 | 会議後に **再分割** を押すと、録音全体を切り直して（またぐ文を戻し、混ざった発話を分ける）再認識し、新しい会議として保存します。元の会議は残り、ツールバーで 2 つの版を行き来できます |
| 行ごとの再生 | 行頭の ▶ でその行の録音を再生、もう一度押すと停止。必要な区間だけを読み込みます |
| 文字起こし検索 | 上部の検索欄で絞り込み、該当箇所をハイライトして「3/17」を表示。Enter / Shift+Enter で前後移動、Esc で解除 |
| 精修 | 任意の Whisper パス。同一言語の区間ごとに実行するため、中日混在でも言語を取り違えない |
| 自動議事録 | 会議の概要（長い会議ではトピック別の要点も）→ 要約・決定・アクション・未確認事項を生成。各項目は元の行へリンク（全文は文字起こしタブ） |
| 閲覧ページ | 左サイドバーの「会議」から開く。文字起こしと議事録の 2 タブ、原文優先で精修は必要なときだけ表示 |
| 多言語 UI | 表示言語は DSH（中 / 英 / 日）に追従 |
| 履歴と管理 | 保存済み会議を時刻順に一覧し、文字起こしと議事録を見返せます。チェックして複数削除も可能 |
| 発言者の名前 | 発言者バッジをクリックすると、名前の変更・この行を別の話者へ移す・話者ごと統合ができます。結果は会議ディレクトリに保存されます |
| 名前帳 | 変更した発言者名を記憶し、次回から候補表示。設定で削除可能。声紋は保存しません |

| 会議ページ | 議事録 |
|---|---|
| ![会議ページ：文字起こし・翻訳・話者](docs/main.png) | ![議事録：概要・要約・決定・アクション](docs/minutes.png) |

## インストール

### 1. プラグインのインストール

プラグインは npm に公開済みです。コマンド一つで、オーバーレイのサイドカー・エンジン・依存関係がまとめて入ります：

```powershell
dsh plugin --profile web add dsh-meeting-plugin
```

ソースディレクトリから入れることもできます：

1. このフォルダを任意の場所に置く；
2. DSH で **プラグイン → プラグインを追加** を開き、このフォルダを選ぶ；
3. DSH の画面を再読み込みする。

左サイドバーに「会議」が現れれば完了です。エンジンは `127.0.0.1:41871` のみを待ち受けます。

ソースディレクトリからインストールする場合（`dsh plugin add <dir>`、pnpm では `link:` として記録）、依存関係はインストールされません。DSH は `ws` と `sherpa-onnx-node` を同梱しており、エンジンはそちらへフォールバックするため、現行のホストでは追加作業は不要です。同梱しない古いホストの場合のみ、そのディレクトリで `pnpm install --prod` を実行してください。Release の tarball から入れる場合は依存関係も入ります。

### 2. 設定からモデルをダウンロード

サイドバーの **会議** を開き、右上の **⚙ 設定** から「ローカルモデル」を表示します。

| 構成 | サイズ | 必須 |
|---|---|---|
| 音声認識（SenseVoice + Silero VAD） | 約 232 MB | 必須 |
| 話者分離（3D-Speaker CAM++） | 約 27 MB | 任意 |
| 再分割（pyannote segmentation-3.0） | 約 6 MB | 任意 |
| Whisper 精修（whisper.cpp + large-v3-turbo） | 約 570 MB | 任意 |

各行の **ダウンロード** を押すと MB 単位で進捗が表示されます。ダウンロードはエンジン内で動くため、ページを閉じても中断しません。音声認識モデルが無い場合はページ上部に設定からのダウンロードを促す表示が出て、任意モデルが無い場合はその機能だけが隠れます。

### 3. スクリプトを使う場合（任意）

```powershell
# コアのみ（約 232 MB、必須）
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1

# 話者分離を追加（約 27 MB）
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -WithDiarization

# 再分割セグメンテーションを追加（約 6 MB）
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -WithSegmentation

# Whisper 精修を追加（約 570 MB）
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -WithWhisper

# すべて
powershell -ExecutionPolicy Bypass -File scripts/download-models.ps1 -All
```

スクリプトは冪等です（既存ファイルはスキップ）。オフライン配布や一括導入に向いています。

## 使い方

1. サイドバーの **会議 → 新しい会議** を押す（初回はマイク許可）；
2. 話すとフローティング字幕が流れ、訳文が下に並ぶ；
3. **⚙ 設定 → 翻訳先** で複数選択。録音中に追加した言語はそれ以降の発話だけが対象で、会議後に追加した言語は自動で補完されません。文字起こしタブの **再翻訳** で会議全体を補ってください；
4. **停止** を押すと、任意の Whisper 精修のあと議事録が生成されます（話者分離は自動ではなくなりました）；
5. 話者を分けたいときはヘッダーの **話者を分ける** を押します。自動モードで信頼度が低い場合は保存されずにその旨が表示されます。「想定人数」に実際の人数を入れるとその人数で分けます。結果が不満なら **話者を削除** で消すか、**もう一度分ける** で再実行；
6. **議事録** タブで確認。時刻を押すと文字起こしの該当行へジャンプ。自動議事録がオフの場合は **議事録を生成** で作成・再生成できます。生成中はボタンが **生成中…** になり押せなくなります；
7. 精度を上げたいときは **今回を精修**。精修結果は各行の「精」ボタンの後ろにあり、「精修を表示」で全文表示できます。
8. 区切りが不自然なとき（1 文が 2 行に割れている、2 人の発話が 1 行に混ざっている）は **再分割** を押します。録音全体を切り直して再認識し、新しい会議として開きます（元の会議は残ります）。履歴には「再分割」の印が付き、ツールバーで 2 つの版を行き来できます。

### ページの見方

- **文字起こし**：時刻（▶ でその行を再生）・ID・話者・原文・訳文。精修がある行には「精」トグルが付く。上部の検索欄で該当箇所をハイライトし、Enter / Shift+Enter で移動できます。
- **議事録**：概要（短い会議は 1 段落、長い会議はトピック別の要点付き）・要約・決定・アクション・未確認事項。アンカーで文字起こしの該当行へジャンプ。
- **ツールバー**：1 行目は状態・件数・タブ（文字起こし / 議事録 / 履歴）と全体操作（精修を表示、開始 / 停止、設定）。保存済みの会議を開いているときは **元を開く** / **再分割版を開く** も出ます。2 行目はタブごとの操作だけ：文字起こしタブは検索欄と話者を分ける / 話者を削除 / 今回を精修 / 再分割 / 再翻訳 / 文字起こしをコピー、議事録タブは生成 / 更新 / 議事録をコピー、履歴タブは非表示。分離・精修・再分割・翻訳・再翻訳の進捗と警告は必要なときだけ細い行に出ます。
- **話者バッジ**：クリックで改名、この行を別の話者へ、新しい話者の作成（分割）、未定にする、話者ごと統合ができます。

## 設定

モデルフォルダ隣の `settings.json` に保存され、ページの操作がそのまま反映されます。

| キー | 既定 | 意味 |
|---|---|---|
| `refine` | `false` | 精修を許可する。ページの「今回を精修」で実行 |
| `refineMaxMinutes` | `30` | 自動精修を行う長さの上限 |
| `threads` | `14` | Whisper の CPU スレッド数 |
| `translateTo` | `[]` | 翻訳先。既定は空で、設定から選択 |
| `translateModel` | `auto` | リアルタイム翻訳のモデル。設定で選択 |
| `translateEffort` | `off` | 翻訳の思考段階：`auto` / `off` / `low` / `high` / `max`。字幕はオフが最速 |
| `translateContext` | `2` | 翻訳時に直前の字幕を参照として送る（0〜5 件、`0` で無効） |
| `retranslateModel` | `auto` | 再翻訳のモデル。リアルタイム翻訳とは別に指定でき、会議後は思考モデルも使えます |
| `retranslateEffort` | `auto` | 再翻訳の思考段階：`auto` はモデル準拠 |
| `retranslateBudget` | `8000` | 再翻訳 1 リクエストの推定出力トークン上限（500–32000）。大きいほど一度に多く翻訳し、切り捨てられた場合は自動で分割して再試行します |
| `remoteMeeting` | `false` | リモート会議：PC の出力音声を会議に混ぜる。sidecar が必要、ヘッドホン推奨、次回の会議から有効 |
| `autoMinutes` | `true` | 会議後に議事録を自動生成 |
| `minutesModel` | `auto` | 議事録のモデル。設定で選択 |
| `minutesEffort` | `auto` | 議事録の思考段階：`auto` はモデルに従う。オフは速く安いが品質が下がる場合がある |
| `minutesLanguage` | `auto` | 議事録の言語：`auto`（会議の主導言語）、`zh`、`ja`、`en` |
| `minutesPrompt` | 空 | 議事録の追加指示。プロンプトにそのまま追加され、別名や用語の修正に使える |
| `minRms` | `0.002` | この RMS より静かな区間は破棄（約 -54 dBFS、上げると厳しくなる） |
| `expectedSpeakers` | `0` | 想定の発言者数。`0` は自動推定、値を入れるとその人数で分ける |
| `meetingLanguage` | `auto` | 会議の言語。`auto` は多言語会議（行ごとに判定）、`zh` / `ja` / `en` で単一言語に固定 |
| `overlayScale` | `1` | オーバーレイの拡縮（0.6–1.5）。低解像度では小さく |
| `overlayDrag` | `false` | オーバーレイをドラッグ可能にする（クリックスルーは無効） |
| `overlayLines` | `3` | オーバーレイの表示行数（2-5）。多いほどリアルタイム翻訳の対象が増える |

`auto` は DSH のモデル一覧の先頭を使う意味です。ドロップダウンで具体的なモデルを指定できます。

## データ

```
meetings/<タイムスタンプ>/
  audio.wav              16 kHz モノラル、連続録音
  transcript.jsonl       リアルタイム字幕 {seq,id,t0,t1,text,lang}
  transcript.final.jsonl 最終版：原文 + speaker + refined
  transcript.whisper.jsonl Whisper 精修の結果（同一言語の区間ごとに認識）
  speakers.json          話者結果：人数・信頼度（silhouette / 最大クラスタ比）・話者ごとの件数と秒数
  speaker-names.json     発言者に付けた名前（改名・統合のときに書き込まれる）
  translations.json      { "s0001": { "zh": "…", "ja": "…" } }
  meta.json              開始時刻・長さ・件数（再分割版は recutOf も保持）
  minutes.md             概要 + 要約/決定/アクション/未確認（#sNNNN アンカー付き）
```

プラグイン単位の状態は会議ディレクトリの外にあり、既定では `models/` と同じ場所です。`settings.json` はこのマシンのパネル設定、`speakers.json` は会議をまたぐ名前簿（名前のみで声紋は保存しません）。別の場所に置きたいときは環境変数 `DSH_MEETING_DATA` をそのディレクトリに向けてください。エンジンは `--data` として受け取ります。

## 精度と制限

- **原文が基準**：画面には常に SenseVoice の原文を表示し、Whisper は開いて見る参考情報です。議事録やツール出力も原文を使います。
- **幻覚フィルタ**：無音区間で Whisper が広告やチャンネル宣伝を「読む」ことがあります。該当する行や、原文と長さが大きく違う行は破棄します。
- **マイク**：既定ではマイクのみを録音します。リモート会議では設定 → 動作 → 「リモート会議」をオンにしてシステム音声を混ぜてください。ハウリング防止のためヘッドホン推奨です。
- **再分割**：リアルタイムの区切りは無音だけを見るため、短い間で文が割れ、相槌や割り込みが 1 行に混ざります。再分割は録音全体で話者の切り替わりを判定し直し（両側が約 0.7 秒続くことを条件にするので、誤って割るより見落とす側に倒します）、短い間隔を繋ぎ直してから各区分を認識し直します。したがって **テキストは元と異なります**（同じ文章の組み替えではなく再認識です）。元の会議は残るので、いつでも比べたり戻したりできます。
- **対応 OS**：Windows 10/11 x64（字幕ウィンドウは .NET Framework 4.8）。
- 録音する旨を同席者に伝えてください。

## トラブルシューティング

- **「エンジンが起動していません」と表示され、モデルのダウンロードが `TypeError: Failed to fetch` で失敗する**：エンジンプロセスが落ちていて、ブラウザが `127.0.0.1:41871` に接続できていません。モデル配布元の問題ではありません。プラグインの `logs/` にある当日のログ（`logs/engine-YYYY-MM-DD.log`）を確認してください。ログは日ごとに切り替わり、直近 3 日分だけ残ります。最も多い原因は**ソースディレクトリからのインストール（`link:`）で依存関係が入っていない**ことで、ログに `Cannot find package 'ws'` が出ます。そのディレクトリで `pnpm install --prod` を実行してからプラグインを再起動してください。Release の tarball から入れた場合は発生しません。
- **GitHub からの tarball ダウンロードがタイムアウトする**：pnpm は DSH プロセスの環境を引き継ぎます。プロキシが必要な環境では、DSH を起動する前に `HTTPS_PROXY` / `HTTP_PROXY` を設定するか、`.npmrc` に `https-proxy` を設定してください。
- **モデルのダウンロードが失敗・停滞する**：モデルはエンジンが PowerShell 経由（システムプロキシ）で取得します。ブラウザは関与しません。進捗は設定に表示され、失敗理由は `logs/engine-YYYY-MM-DD.log` に書かれます。
- **長い会議で議事録がタイムアウトする**：議事録は全文を 1 回のモデル呼び出しで作るため、既定の上限は 300 秒です。`DSH_MEETING_MINUTES_TIMEOUT_MS` で延ばせます。画面にはタイムアウトが表示されます。頻発する場合は「議事録の思考」を「高」から「自動／オフ」に下げてください。

## 開発

まとめて実行（`node` と `pnpm` が必要。DSH のランタイムに両方入っています）：

```powershell
pnpm test           # tools/run-tests.mjs：アサートする 9 つのチェック。models/ が無ければモデル必須のものはスキップ
pnpm lint           # eslint
pnpm format         # prettier --write .
pnpm format:check   # prettier --check .、コミット前に実行
```

`tools/run-tests.mjs` はモデルディレクトリの指定や 1 件だけの実行もできます：

```powershell
node tools/run-tests.mjs                     # リポジトリの models/ と samples/ を使う
node tools/run-tests.mjs --models D:\models  # 別のモデルディレクトリを指定
node tools/run-tests.mjs --only cluster      # 1 つだけ実行
```

`tools/test-diarize.js` と `tools/test-refine.js` はリハーサル用で、モデルが聞き取った内容を表示するだけでアサートしないため、上の一括チェックには入っていません。

スクリプトを単体で実行する：

```powershell
$node = '<node.exe のパス>'

# オフライン認識
& $node engine\test-wav.js samples\test-zh.wav models zh

# 話者分離（第 3 引数に会議ディレクトリを渡すとその字幕区間を再利用）
& $node tools\test-diarize.js samples\mixed.wav models
& $node tools\test-diarize.js meetings\20261208-144441\audio.wav models meetings\20261208-144441

# タイムライン単体テスト：各区間の t0/t1 が元音声とサンプル単位で一致すること（VAD モデルのみ）
& $node tools\test-timeline.js samples\test-two-speakers.wav models

# クラスタリング単体テスト（モデル不要）
& $node tools\test-cluster.js

# クライアント構成（i18n 辞書・slot 登録）
& $node tools\test-client.cjs

# 録音全体の再分割（新しい会議ディレクトリを書き、元は変更しない）
& $node tools\run-recut.js meetings\20261208-144441 models

# エンジン単体で起動
& $node engine\server.js --models models --root meetings --port 41871
```

字幕ウィンドウとリモート会議用サイドカーの再ビルド（.NET Framework 同梱のコンパイラを使用、SDK 不要）。`/codepage:65001` は必須です：`Overlay.cs` は BOM なしの UTF-8 で、中の「中」「日」「｜」といったリテラルがこれ無しでは文字化けしてコンパイルされます：

```powershell
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$ref = 'C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8'

# 字幕ウィンドウ
& $csc /nologo /noconfig /target:winexe /codepage:65001 /out:sidecar\MeetingOverlay.exe `
  "/r:$ref\System.dll" "/r:$ref\System.Core.dll" "/r:$ref\System.Net.Http.dll" `
  "/r:$ref\PresentationFramework.dll" "/r:$ref\PresentationCore.dll" "/r:$ref\WindowsBase.dll" `
  "/r:$ref\System.Xaml.dll" "/r:$ref\System.Web.Extensions.dll" sidecar\Overlay.cs

# リモート会議用のシステム音声サイドカー
& $csc /nologo /noconfig /target:winexe /codepage:65001 /out:sidecar\SystemAudio.exe `
  "/r:$ref\System.dll" "/r:$ref\System.Core.dll" sidecar\SystemAudio.cs
```

### UI 言語の追加

1. `client.js` の `DICT` に辞書を追加（キーは `en` と同一）；
2. `locale/<tag>.json` に `meta.title` と `meta.description` を追加；
3. 必要なら `README.<tag>.md` を追加。

キーがずれると `tools/test-client.cjs` が失敗します。

## リリース（メンテナ向け）

```powershell
$env:NPM_TOKEN = '<npm publish token>'
pwsh tools/release.ps1 -Version 0.4.2 -Notes "今回の変更"
```

- `release.ps1`：字幕ウィンドウとシステム音声のサイドカーを再ビルド → `package.json` を更新 → コミットして push → `pnpm pack` → npm へ公開 → GitHub Release を作成（バージョン付きとバージョンなしの 2 つの `.tgz` を添付）→ registry のバージョン、registry の tarball、Release アセットの URL を順に検証します。`-Version` を省略するとパッチ番号を自動で上げ、`-DryRun` は手順を表示するだけです。
- `publish-awesome.ps1`：ストアのエントリ自体を変えるときだけ使います。エントリは `releases/latest/download/dsh-meeting-plugin.tgz`（バージョンを含まないアセット名）を指しているため、以降のリリースは自動で反映され、tarball の PR は不要です。

Node（既定では DSH ランタイムの node）・pnpm・ログイン済みの `gh`、および環境変数 `NPM_TOKEN`（npm の publish token）が必要です。

## ライセンス

MIT。ダウンロードするモデルはそれぞれのライセンスに従います：SenseVoice、Silero VAD、3D-Speaker CAM++、Whisper。
