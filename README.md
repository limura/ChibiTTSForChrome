# ChibiTTSForChrome

Chrome 拡張の中で日本語音声を合成・再生する検証です。合成は専用 Worker、再生は拡張の Offscreen Document で行います。

## 準備とテスト

PowerShell で実行します。初回の依存導入、検証用 Chromium の取得、標準モデルと辞書の取得にはネット接続が必要です。

```powershell
npm.cmd ci
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path (Get-Location).Path 'node_modules/.cache/playwright'
& .\node_modules\.bin\playwright.cmd install chromium
npm.cmd run build
npm.cmd test
```

ビルドは chibi-runtime のカタログに固定された TTS Int4、yomi Int4、`words.tsv` を取得し、サイズと SHA-256 を検証します。取得済みのファイルは `.model-cache/` に保存され、以降はオフラインで再ビルドできます。実行時は拡張に同梱した資材のみを読み込み、上流ローダーでも検証します。

試聴する場合は、検証用 Chrome プロファイルで `chrome://extensions` を開き、デベロッパーモードを有効にして `dist/extension` を「パッケージ化されていない拡張機能を読み込む」から選びます。ツールバーの拡張メニューから開き、話者と文章を選んで「読み上げ」「停止」を操作できます。

自動テストは使い捨ての Chromium プロファイルで、オフラインのまま音声を合成し、出力に接続した Web Audio のグラフに音声信号が流れることを測定します。合成中と再生中の停止、および停止後の無音も確認します。ウィンドウを表示して実行する場合は `$env:CHIBI_HEADED = '1'` の設定後に `npm.cmd test` を実行します。

## 追加モデルを取り込む

検証用拡張の「モデル管理」から chibi-tts 用 GGUF を選びます。対象は GGUF v3、chibi-tts レイアウト2、24 kHz、Int4（Q4_1）または Int8（Q8_0）で、上限は32 MiBです。モデルはファイル内容の SHA-256 で識別し、検証と試験合成を通過したモデルと全話者の情報を拡張自身の IndexedDB に保存します。

同名話者はモデルのファイル名と ID の先頭8文字で見分けられます。モデル管理では表示名を変更し、通常の話者欄での表示を切り替え、非表示の話者も試聴できます。選択中の話者を非表示にするか、そのモデルを削除すると、話者欄で改めて選択できます。モデル削除時は IndexedDB のファイルと設定を一緒に削除します。

oneesan と sasayaki の検証を実行する場合は、展開済みの配布フォルダーを指定します。

```powershell
$env:CHIBI_TEST_MODELS = '展開済みの chibi-tts-sasayaki-oneesan フォルダーの絶対パス'
npm.cmd test
```

テストはそのフォルダーの `oneesan/gguf/` と `sasayaki/gguf/` にある Int4／Int8 の4本を読み取り、使い捨てプロファイルに取り込みます。

## TabSpeech のブラウザーテスト

TabSpeech の生成資材を配置してから、Playwright 同梱 Chromium で設定画面と実際の本文読み上げを検証します。Chromium の導入は上の準備手順と共通です。

```powershell
node scripts/build.mjs --tabspeech ../TabSpeech/TabSpeech
$env:TABSPEECH_SOURCE = (Resolve-Path ../TabSpeech).Path
$env:CHIBI_HEADED = '1'
node --test tests/tabspeech.test.mjs
```

## CaptionSpeaker のブラウザーテスト

Chrome 上で YouTube のプレイヤーと字幕レスポンスをテスト用データに置き換え、実際の字幕処理と音声再生を検証します。

```powershell
node scripts/build.mjs --captionspeaker ../CaptionSpeaker/CaptionSpeaker
$env:CAPTIONSPEAKER_SOURCE = (Resolve-Path ../CaptionSpeaker).Path
$env:CHIBI_HEADED = '1'
node --test tests/captionspeaker.test.mjs
```

## 配布用 ZIP

共通ライブラリ側で `npm ci` を実行した後、拡張のリポジトリを指定します。Python 3 と Node.js が必要です。

```powershell
python scripts/package-extension.py ../TabSpeech
python scripts/package-extension.py ../CaptionSpeaker
```

ZIP は各拡張のリポジトリ直下に `<拡張名>-<manifest のバージョン>.zip` として生成されます。各ビルドで標準モデルと辞書をカタログの SHA-256 と照合します。ZIP には `manifest.json` を直下に置き、拡張本体、TTS・yomi の実行資材、標準モデル、辞書、ライセンスと帰属表示を含めます。ファイル順・日時・属性・テキストの改行を固定し、同じ内容から同一の ZIP を再生成します。出力先を変える場合は `--output` を指定できます。

## 上流資材

ChibiTTSForChrome のソースは [MIT ライセンス](LICENSE.txt)です。ランタイムの chibi-runtime 0.2.0 と開発用の Playwright は Apache-2.0 です。ビルドには本プロジェクトの LICENSE.txt と、ランタイムの npm パッケージに含まれる LICENSE をコピーします。

標準モデルと辞書は下記の固定リビジョンからビルド時に取得します。各モデルカードに従い、標準モデルと yomi の辞書 `words.tsv` には Apache-2.0 が適用されます。モデルと依存パッケージの実体、ブラウザー、生成済みの拡張はソースリポジトリの管理対象外です。追加 GGUF は手元のファイルを検証に使います。

- [chibi-runtime](https://github.com/simulacra-inc/chibi-runtime)
- [chibi-tts 標準モデルのモデルカード](https://huggingface.co/simulacra-inc/chibi-tts/blob/f1d97065f3bd87586e2af41aef24e9acc8569c95/README.md)
- [chibi-yomi 標準モデルと辞書のモデルカード](https://huggingface.co/simulacra-inc/chibi-yomi/blob/d76d99c3c193db5bdd3086cb1723e80fb70749fd/README.md)

### ことせかい音声カタログ

両拡張の「chibi-tts の声を管理」から利用できます。カタログ取得・試聴・ライセンス確認・個別モデルの取得はユーザー操作で行います。通常は固定の HTTPS カタログを使用します。取得時はサイズ・SHA-256・GGUFの話者IDを検証し、カタログ指定の話者だけを表示します。GGUFを手動で取り込む場合には全話者を選べます。取得済み声やライセンスは各端末の IndexedDB に保存し、設定同期でモデル本体を自動取得することはありません。

公開カタログは CORS に対応しているため、Chrome の必須ホスト権限を追加せずに取得します。Safari 用パッケージは実機確認済みのカタログホスト権限を追加します。

非公開カタログの動作確認は ZIP の生成時だけ `CHIBI_CATALOG_TEST_URL=http://<private-ip>:<port>/catalog.json` を指定できます。プライベートLANアドレスまたはlocalhostのみ受理し、テスト用のhost permissionは生成ZIPだけに追加します。リリース時には必ず環境変数を外して通常のビルドを作り直してください。既存の署名済みSafariプロジェクトへ同期する場合も同じ環境変数を引き継ぎます。

実際のカタログでの検証: `CHIBI_CATALOG_FIXTURE=/path/to/site node --test tests/catalog.test.mjs`。テスト用 ZIP を展開した拡張のルートを `CATALOG_EXTENSION_ROOT` に指定すると実ブラウザの取り込み・発話テストも行います。
