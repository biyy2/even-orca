# Even Orca

[English](README.md) | [한국어](README.ko.md) | 日本語

**Even Realities G2** から、[Orca](https://github.com/stablyai/orca) のエージェントを見る・返信する・起動するアプリです。

元は 2ero20ne/orca-glass をベースにしています。

Even Orca は設計上、**セルフホストの Windows + Tailscale 専用**です。セキュリティのため cloudflared / Cloudflare Quick Tunnel、ntfy.sh、その他の公開トンネル、Tailscale 以外の LAN 接続を**意図的に無効化**しています。中継サーバはループバックと Tailscale IP だけで待ち受け、アプリも Tailscale のアドレスしか受け付けません。スマホと PC は同じ tailnet に入れてください。macOS / Linux でも中継サーバは動く可能性がありますが、動作確認はしていません。

Even Orca はローカル / セルフホストの個人利用専用で、**Even Hub Store では公開していません**。G2 で動かす基本の推奨方法は **Even Hub プロトタイプモード**です。QR コードで、スマホが Tailscale 経由で PC から直接アプリを読み込みます。

## 機能

- **Orca チャット + ターミナルのセッション** — ターミナルのエージェントと Orca のチャットセッションを一緒に一覧し、入力待ち(●)かどうかと最新の回答を表示(ツールの出力や思考中の表示は省きます)
- **返信** — 定型文をワンタップで。**1クリックのインライン音声返信**もできます(クリックで開始、クリックで終了、グラスで文字を確認して送信)。話している間もスレッド画面は消えません。文字起こしは PC 上の whisper.cpp で行います
- **Whisper の言語自動判定** — 既定は `auto` で、Whisper が対応するどの言語でも話せます。**多言語モデル**(`*.en` 以外)が必要です。固定したい場合は `WHISPER_LANG` か `bridge/config.json` の `stt` で指定
- **セッションの非表示・復元と並べ替え** — グラスでは長押し、または **⚙ セッション管理** から(上下移動、G2 から非表示、非表示の復元、ターミナルを閉じる)。スマホの設定画面にも並び順と非表示リスト(復元つき)があります。「非表示」は G2 の一覧から外すだけで、Orca のセッションは残ります
- **新規セッション** — 作業場所・エージェント・モデル・最初の指示を選んで起動。エージェントは `claude`、`codex`、`antigravity`(`agy`)、`gemini`、`copilot`、`cursor`(`cursor-agent`)。`bridge/config.json` / `bridge/config.local.json` で変更できます。ブリッジは **この PC にインストール済みの CLI を自動検出**して、それだけを表示します。モデル一覧は固定せず、この PC で都度取得します(`orca agent models`、なければ `agy models` のような CLI 自身の一覧。取得できない/タイムアウト時は `default` のみ。5 分キャッシュ+バックグラウンド更新、ブリッジ起動時と「新規セッション」でも更新)
- **UI 言語は OS 言語に自動追従** — スマホ画面とグラスのメニューが、端末の OS 言語(English / 한국어 / 日本語 / 简体中文 / Español / Français / Deutsch。それ以外は English)で表示されます。言語の切り替え画面はありません
- **使用量の表示** — Even Orca が利用を制限するわけではありません。Orca(`orca account list`)が提供する各 AI サブスクリプション(例: Claude Code、Codex)の 5 時間枠・週枠の残り上限を、グラスでそのまま確認できます。

```
G2 ⇄ Even アプリ(Even Orca) ⇄ Tailscale(tailnet 内のみ) ⇄ PC の中継サーバ ⇄ orca CLI
```

## セットアップ(セルフホスト / Even Hub プロトタイプモード)

`app/app.json` のネットワーク許可リストは**空**で配布されています(PC のアドレスは事前に分からず、コミットしてもいけないため)。Even Hub のアプリはパッケージに載っているホストにしか接続できないので、**自分のクローンから自分用のパッケージをビルド**します。許可リストにはビルド時に自分の Tailscale アドレスが入ります。

1. PC とスマホに Tailscale を入れて同じ tailnet に参加。PC に Orca と Node.js 20+ を入れる
2. このリポジトリをクローン → `npm install --prefix app` → `npm run doctor`
3. `npm run build:app` でアプリのバンドルをビルド(`tsc` → `vite build` → git 管理外の `app/app.personal.json` に許可リストを書き出し → `evenhub pack` で `app/even-orca.ehpk` を作成)
4. `npm start`(前面)または `npm run bg:start`(非表示のバックグラウンド)で中継サーバを起動
5. **プロトタイプモードで起動(基本)。** `app/` で、PC の Tailscale 中継サーバ URL を指す QR コードを生成します:

   ```
   npx evenhub qr -u http://<your-tailscale-ip>:8787/
   ```

   `tailscale serve` を使う場合:

   ```
   npx evenhub qr -u https://<pc>.<tailnet>.ts.net:8443/
   ```

   QR コードをターミナルにそのまま表示したいときは `-e` を付けないでください(`-e` は外部プログラムで開きます)。スマホの Even アプリ / Even Hub で**プロトタイプモード**を有効にして QR コードを読み取ると、Tailscale 経由でローカル PC から Even Orca が直接起動します。

   *任意の代替手段:* 自分でビルドした `app/even-orca.ehpk` を Even Hub の開発者向け手順でサイドロードすることもできます。ローカル運用の基本はプロトタイプモードです。詳細は [docs/WINDOWS.md](docs/WINDOWS.md)
6. `npm run pair` で Tailscale の URL・トークン・接続コード(`eho2.…`)が出ます。コードをスマホの Even Orca に貼り付けるか、URL とトークンを手で入力

トークンは初回起動時に `bridge/.token`(git 管理外)へ生成されます。Tailscale のアドレスは実行時に検出し、コミットされません。

見てみるだけなら、アプリの **「デモを試す」** を押してください。中継サーバは不要です。

Windows の詳細、タスクスケジューラでの自動起動、HTTPS 用の `tailscale serve`、音声の準備: [docs/WINDOWS.md](docs/WINDOWS.md)

## PC の外に出るもの

| 送り先 | 送るもの |
| --- | --- |
| Tailscale の tailnet 内だけ | スマホと PC の通信。Tailscale の IP とループバックだけで待ち受け(`0.0.0.0` は使わない)、`100.64.0.0/10` 以外は拒否、すべての操作にトークンが必要 |
| どこにも送らない | 音声。whisper.cpp で PC の中だけで文字にします(任意) |

アプリが受け付ける接続先は Tailscale のアドレス(`100.64.0.0/10` または `*.ts.net`)だけです。エージェントに送られるのは、定型文と、グラスで確認した文章だけです。

## 必要なもの

Windows 10/11(macOS / Linux は中継サーバのみ、未検証)、Node.js 20 以上、Orca(起動中)、Tailscale。音声返信は任意で、`whisper-cli` と多言語モデルが必要です(`npm run get-model` で large-v3-turbo-q5_0、約550MBを取得)。

## ライセンス

MIT([LICENSE](LICENSE))。
