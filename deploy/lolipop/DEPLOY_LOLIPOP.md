# RECLUSE — GMOロリポップ！公開手順書

このフォルダ（`lolipop-upload/` または `recluse-lolipop.zip` を解凍した中身）は、GMOロリポップ！レンタルサーバーにそのままアップロードして公開できる本番用ファイル一式です。

- **ドメイン直下**（例: `https://example.com/`）でも、**サブディレクトリ**（例: `https://example.com/recluse/`）でもそのまま動作します。
- Node.js サーバーは不要です（ロリポップ標準の Apache / LiteSpeed + PHP 8.x で Gemini AI 解析と 7,654 ブランドの SQLite 検索が動作します）。

---

## 含まれているファイル構成

```text
.htaccess                 # API ルーティング・SPA 対応・設定ファイル/DBの直接閲覧ブロック
index.html                # アプリ本体
assets/                   # ビルド済み JS / CSS / フォント
illust/                   # イラスト素材
icon.svg, icon-*.png      # PWA アイコン・マニフェスト
api/
  ai.php                  # Gemini API サーバー側中継（APIキーをブラウザに渡さない）
  brands.php              # ブランドDB検索 API（SQLite 読み取り専用）
  config.example.php      # APIキー設定ファイルのひな形
data/
  brands.sqlite           # 7,654ブランドの査定・商品情報データベース（約4.8MB）
```

---

## 公開手順（3ステップ）

### 1. サーバーへアップロードする
ロリポップ！FTP（または FileZilla などの FTP ソフト）で、公開フォルダ（ドメイン直下、または `/recluse/` などの任意フォルダ）に **このフォルダの中身をすべてアップロード** してください。

> **重要:** 先頭にドットが付く隠しファイル **`.htaccess`** も必ずアップロードしてください。FileZilla 等で隠しファイルが非表示になっている場合は、表示設定をオンにしてアップロードしてください。

### 2. Gemini API キーを設定する（AI 写真解析を有効化）
1. サーバー上の `api/config.example.php` をコピーして、同じ `api/` フォルダ内に **`api/config.php`** を作成します。
2. `api/config.php` を開き、`'gemini_api_key' => ''` の部分に Google AI Studio で取得した Gemini API キーを貼り付けて保存します。

```php
return [
    'gemini_api_key' => 'ここに取得したAPIキーを貼り付け',
    'gemini_model' => 'gemini-4-hydrogen',
    'rate_max' => 40,
    'rate_window_sec' => 600,
];
```

> `api/config.php` は `.htaccess` により外部ブラウザからの直接アクセスが拒否されています。
> ※ API キーを設定しなくても、7,654 ブランドの検索・内蔵ルール査定は動作します。

### 3. ロリポップ管理画面の確認
ロリポップ！ユーザー専用ページで以下を確認してください。

- **サーバーの管理・設定 → PHP設定**: PHP **8.1 以上**（CGI版または LiteSpeed版）を選択
  - ロリポップ標準で `pdo_sqlite` / `curl` / `mbstring` は有効です。
- **セキュリティ → 独自SSL証明書導入**: **HTTPS（SSL）を有効化**
  - スマホでのカメラ撮影・現在地取得（近くの回収先・フリマ検索）は HTTPS 接続が必須です。

---

## 動作確認

公開後、ブラウザで以下の URL にアクセスして正常応答を確認できます（`https://あなたのドメイン/` の部分は設置先に合わせて読み替えてください）。

1. **アプリ表示**: `https://あなたのドメイン/`
2. **ブランドDB確認**: `https://あなたのドメイン/api/brands/status`
   - `{"available":true,"total":7654,...}` のように返れば OK
3. **AI 設定確認**: `https://あなたのドメイン/api/ai/status`
   - `{"available":true,"model":"gemini-4-hydrogen"}` と返れば AI 査定が有効です
4. **保護確認**: `https://あなたのドメイン/api/config.php` および `https://あなたのドメイン/data/brands.sqlite`
   - **403 Forbidden** になれば保護が正常に働いています

---

## よくあるつまずき

- **API が 404 になる**: `.htaccess` がアップロードされていない可能性があります。`index.html` と同じ階層に `.htaccess` があるか確認してください。
- **カメラ・位置情報が使えない**: `http://` ではなく `https://` でアクセスしているか（独自SSL有効化済みか）確認してください。
- **内容を更新して再ビルドしたいとき**: プロジェクトルートで `npm run build:lolipop` を実行すると、`lolipop-upload/` と `recluse-lolipop.zip` が最新の内容で再生成されます。
