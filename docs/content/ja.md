# index 概要

Cove で動くミニアプリを開発できます。端末上のモデルを呼び出し、SQLite にデータを保存し、ユーザーが確認した文章をチャットの下書きに追加できます。

{{diagram}}

## create ミニアプリを作成する

Node.js 22 以降と npm を用意し、次のコマンドを実行してブラウザで翻訳サンプルの Translator を試します。

{{create}}

**Try a sample** を押し、言語を選んで **Translate** を押します。デモでは内蔵の対訳集を使います。自分の文章をモデルで翻訳するには[クイックスタート](quickstart.html)をご覧ください。

## capabilities 開発できるアプリ

- ローカルモデルで[メモを要約](generation.html)し、ユーザーが編集してからチャットに追加する。
- インストールごとに独立した SQLite データベースに[読書リストを保存](storage.html)する。
- ユーザーの同意を得て[テキストファイルを開く](files.html)、[写真を撮る](camera.html)、[音声を文字に起こす](speech.html)。

## compatibility 互換性の確認

このリファレンスは SDK `{{version}}` の **{{groups}} グループ、{{count}} メソッド**を扱います。インストール済みの Cove で使えるメソッドは異なる場合があります。`cove.ready` の完了後に `cove.supports` で個別に確認してください。

# quickstart クイックスタート

Translator を起動して動作を変更し、Cove のサンドボックスで確認します。

## setup プロジェクトを作成する

Node.js 22 以降と npm をインストールします。小文字の英字で始まる未使用のディレクトリ名を指定してください。作成ツールには SDK が同梱されており、TypeScript と esbuild がインストールされます。

{{create}}

表示されたローカル URL を開き、**Try a sample** を押して言語を選び、**Translate** を押します。ブラウザでのデモに Cove は不要です。Ctrl+C でサーバーを停止できます。

## edit アプリを編集する

`src/app.ts` を編集してページを再読み込みします。デモとインストール版はこのファイルを共有します。模擬応答は `src/demo.ts` に記述します。インストール版のエントリーポイントは `src/host.ts` です。

## sandbox Cove でプレビューする

Cove CLI をインストールし、`npm run preview` で模擬出力を確認します。実際の推論には OpenAI 互換のローカルサーバーを起動し、以下のポートとモデル ID を置き換えてください。

{{preview}}

CLI が見つからない場合は[テスト](testing.html)をご覧ください。動作を確認したら[パッケージを作成](packaging.html)します。

## template Brief を使う

編集可能な要約を作成するには、親ディレクトリで次のコマンドを実行します。Brief は確認済みの文章を下書きに追加するために `chat.attach` も要求します。

{{brief}}

# architecture 動作の仕組み

Cove はブラウザのサンドボックスで HTML、スタイル、バンドル済みのコードを実行します。ホストが権限、モデル選択、ストレージを管理します。

{{diagram}}

## startup ホストに接続する

実行時に Cove が `/cove-sdk.js` を提供し、npm パッケージはその接続を使います。`cove.ready` で最初の表示コンテキストを受け取ったら、データベースの移行などアプリ固有の初期化を行います。

## permissions 必要な権限を宣言する

`manifest.json` には必要な機能だけを宣言します。次は [Translator のマニフェスト](https://github.com/tokenfunplus/cove-sdk/blob/main/examples/js/translator/manifest.json)です。

{{manifest}}

利用可能なメソッドでも権限がない場合があります。生成やファイル選択はユーザー操作をきっかけに開始し、拒否やキャンセルに対応してください。

## versions ビューに合わせる

`cove.version` は Cove のリリース、`cove.sdkVersion` はホスト API、npm のバージョンはバインディングを示します。同じ SDK でもパネル、インライン表示、ペアリング済みのスマートフォンで使えるメソッドは異なります。[コンテキストの変更を購読](javascript.html#context)して表示を更新します。

{{connection}}

# javascript JavaScript と TypeScript

ESM パッケージと同梱の TypeScript 型定義で既存プロジェクトを Cove に接続します。

## install SDK をインストールする

```sh
npm install @tokenfunplus/cove-sdk
```

作成ツールを使った場合、SDK は `vendor/` にあります。アプリを `app.js` にまとめ、`index.html` ではホストのスクリプトを先に読み込みます。

{{connect}}

## context メソッドの利用可否を追跡する

Cove 内では `cove` または `getCove()` を使い、単独のブラウザでは[モック](testing.html)を渡します。リスナーは初期値と以降の変更を受け取ります。アンマウント時に戻り値の関数を呼び出してください。

{{context}}

## errors エラーに対処する

`supports` が true でも Promise の拒否を処理してください。選択画面を閉じると `null` が返ることがあります。失敗時は入力内容を保持し、書き込みがタイムアウトしたら再試行の前に保存状態を確認します。

# bindings 言語バインディング

Java、Kotlin、Python、Dart、Go、Swift、Rust でデスクトップ向けミニアプリを作成できます。言語名からサンプルを開けます。

## tools コンパイラを選ぶ

{{tools}}

JavaScript と WebAssembly には同じ権限が適用されます。WebAssembly には同梱モジュールに対応したデスクトップホストとプレビュー CLI が必要です。アプリの外でコンパイルし、実行に必要なファイルだけをコピーしてください。

## archive バインディングを展開する

SDK リポジトリで Node.js 24.22.1、pnpm 10.11.0、Make を使います。以下は Go の例です。言語ごとのコマンドは[コンパイルテスト](https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/compile.mjs)にあります。

{{bindings}}

## bridge ブリッジを接続する

Go の `app.wasm` を入口の HTML と同じ場所に置き、同じバージョンの Go から `wasm_exec.js` をコピーします。次の順番で読み込みます。

{{go}}

ページごとに実行ハンドラーを一つ登録します。`page.js` で初期化を待ってサンプルを呼び出すと、`message` が `Hello` の行が返ります。

{{run}}

前の呼び出しが終わってから次を開始してください。重複した呼び出しは `busy` で拒否されます。

# generation ローカル AI とチャット

Brief でメモを要約し、ユーザーが確認してからチャットの下書きに追加します。

## setup アプリを設定する

[マニフェスト](architecture.html#permissions)で `ai.generate` と `chat.attach` を宣言します。Cove で両方を許可し、Cove が管理する端末上のモデルを選択します。UTF-8 でプロンプトは 32 KiB、下書きへの追加は 16 KiB までです。

## review 生成と共有を分ける

ボタン操作で `summarize` を呼び出し、結果を編集欄に表示します。ユーザーの確認後に `addReviewedText` を呼びます。送信できるのはユーザーだけです。

{{summarize}}

## cancel キャンセルに対応する

`generateLocal` にはローカルモデルが必要です。`generate` は選択中のモデルを使い、確認が必要な場合があります。生成中は [ai.cancel](ai.html#cancel) を使えるようにし、メモを残して再試行をユーザーに委ねます。

# storage SQLite ストレージ

インストールごとに専用の SQLite データベースがあります。新しいアプリで以下を順に実行します。

## migrate テーブルを作成する

ホストの準備ができたら[マイグレーション](sql.html#migrate)を実行します。内側の配列がそれぞれ一つのステップです。スキーマの変更時は既存のステップを残し、末尾に追加します。

{{sql}}

## query メモを書き込んで読み取る

`?` に値をバインドします。結果は `id` と `body` を持つ行の配列です。

{{query}}

## consistency 書き込みの整合性を保つ

関連する変更には `sql.transaction` を使います。タイムアウト後は再実行の前にデータベースを確認してください。`dataVersion()` の値は同一セッション内での一致判定にだけ使えます。

# testing テストとモック

ブラウザで画面の動作をテストし、Cove のサンドボックスでホストとの連携を確認します。

## mock モックを渡す

モックを `CoveSDK` としてアプリに渡します。この例では `Summary of sample notes` を出力し、幅の狭いインライン表示に切り替えます。

{{mock}}

モックは組み込みメソッドと指定したハンドラーを提供します。権限の確認、データの永続化、モデルの実行は行いません。ハンドラーを省くと、操作が利用できない場合をテストできます。

## preview サンドボックスで確認する

生成したプロジェクトで `npm run preview` を実行します。CLI が見つからなければ、`COVEAPP_BIN` に `coveapp` の絶対パスを設定します。インストール後にキャンセル、権限不足、モデル選択も確認してください。

# packaging パッケージの作成

ミニアプリを検証し、作成したアーカイブを Cove にインストールします。

## identity 固定の ID を決める

配布前に `manifest.json` で `publisher` と `app` を設定します。どちらも英小文字で始まり、英小文字、数字、ハイフンの合計 64 文字以内です。更新時も同じ ID を使います。

## build アーカイブを作成する

生成したプロジェクトで以下を実行します。パッケージ作成時は検証を終えてから `<app-id>.coveapp` を置き換えます。

{{pack}}

`dist/` にビルド済みの場合は CLI を直接使えます。

{{cli}}

## install インストールして確認する

Cove でアーカイブを開き、要求された権限を許可して端末上の管理対象モデルを選びます。自分の文章を入力してホストとの連携を確認してください。

# types データ型

`import type` で `@tokenfunplus/cove-sdk` から読み込みます。省略可能なフィールドは存在を確認してから使用してください。
