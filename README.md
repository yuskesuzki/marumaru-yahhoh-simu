# ◯◯ヤッホー！ロケ地アプリ (`marumaru-yahhoh-simu`)

ローカル番組「ナイツ塙の東葛ヤッホー」のロケ地決定システムをモチーフにした、全国の市区町村で街区ロケ地の決定と街歩き記録ができるWebアプリケーションです。

仕様の詳細は [doc/SPECIFICATION.md](doc/SPECIFICATION.md) を参照してください。

## 主な機能

- **市区町村プロジェクト一覧・作成モード**
  - 全国の都道府県・市区町村（政令指定都市は「区」単位）をオートコンプリートで検索・選択してプロジェクトを作成
  - 作成単位として「**街区単位（町名ごと）**」または「**市区町村単位（1エリア）**」を選択可能（作成後も街区表示モードから登録済み地物データを維持したまま相互に切り替え可能。市区町村単位でも街歩き地図モードでは丁目レベル［丁目が無い町は町名］のポリゴンを取得・表示し、逆ジオコーディングで丁目まで補完）
  - 作成済みプロジェクトの進捗（完了／決定中／未ロケ街区数、訪問地点数）を一覧表示・削除
- **街区表示モード**
  - 住所LODから取得した町名ポリゴンを、SVG `viewBox` 直接制御による高解像度ベクターマップ（最大80倍ズーム・画面内カリング＆ラベル衝突回避付き）で表示
  - 街区の状態に応じて色分け（未ロケ: 灰 / 決定済: 赤 / ロケ完了: 緑）＋街区名ラベル・訪問地点ピン表示
  - 検索・状態フィルタ付きの街区一覧ドロワー（地図上へのフォーカスズーム機能付き）、ロケ地リセット（訪問地点の保持／削除を選択可能）
  - 街区地図の**印刷用PDF出力**（A4/A3、縦/横/自動、1×1〜4×4分割、全体索引図・のりしろ5%・隣接ページ案内付き）
- **ロケ地決定モード**
  - 未ロケ街区を束にしたトランプの山から、「シャッフル開始」→カードタップ→3Dフリップで次のロケ地をランダム決定
  - 確定した街区は地図上で赤色に表示（複数街区の連続決定に対応、誤って決定した街区は「決定取消」で未ロケに戻せる。街区一覧ドロワーや街歩き地図から未ロケ街区を手動で「ロケ決定」にすることも可能）
- **街歩き地図モード**
  - MapLibre GL JS を使用し、背景地図（OpenStreetMap / 地理院地図: 標準・淡色・写真）を街区ポリゴンを保持したまま切り替え
  - 街区内の丁目・小字ごとの個別ポリゴン（住所LOD `hasPart`）をオンデマンド取得・キャッシュし、地図上に境界破線＆丁目ラベルを表示
  - 現在位置表示（`flyTo` 移動）および街区全体へ戻るボタン
  - 地図タップで訪問地点（場所名・住所・電話番号・URL・コメント・複数写真）を登録、ピンタップで編集・位置微調整（ドラッグまたは地図タップ）・確認付き削除
  - 住所入力欄から Geolonia Community Geocoder でジオコーディングし、該当位置へ移動してピンを登録
  - 訪問地点ダイアログの「緯度経度から住所取得」ボタンで、保持中の丁目／街区ポリゴン（都道府県＋市区町村＋町名＋丁目）および `@geolonia/open-reverse-geocoder`（範囲外の都道府県＋市区町村補完）から住所を自動補完
  - 「ロケ完了」で新規登録・編集・位置変更・削除をロック、「ロケ再開」で再編集可能（未ロケ街区は「ロケ決定」、決定済み街区は「決定取消」で状態を変更可能）
- **GIS向け GeoJSON エクスポート**
  - 市区町村プロジェクト（一覧・街区表示モード）からは市区町村一式、街歩き地図モードからは街区一式を GeoJSON（街区ポリゴン＋訪問地点Pointを統合）としてダウンロード可能

## 技術スタック

- **フロントエンド**: React 19, TypeScript, Vite, Tailwind CSS, React Router, MapLibre GL JS, Lucide React
- **バックエンド**: TypeScript, Hono (`@hono/node-server`), Node.js ビルトイン SQLite (`node:sqlite`)
- **テスト**: Vitest

## セットアップ・起動方法

### 前提環境

- Node.js v22 以降（`node:sqlite` が利用可能な環境。開発時は Node.js v26 で動作確認済み）

### インストール

```bash
npm install
```

### 開発サーバー起動

APIサーバー（`http://localhost:3001`）と Vite 開発サーバー（`http://localhost:5173`）を同時に起動します。

```bash
npm run dev
```

### 本番ビルド・起動

```bash
npm run build
npm start
```

単一ポート（`http://localhost:3000`）でAPIとビルド済みフロントエンドを配信します。

### テスト・型チェック

```bash
npm run typecheck
npm test
```

### 全国市区町村マスターデータの再生成

住所LODから `data/municipalities.json` を再取得したい場合は以下を実行します（リポジトリに生成済みファイルを含めています）。

```bash
npm run fetch:municipalities
```

> **補足**: スマートフォン等の実機から LAN IP 経由でアクセスした場合、ブラウザ仕様により現在位置取得（Geolocation API）には HTTPS または `localhost` が必要です。

## 利用データ・出典

- **街区・市区町村ポリゴンデータ**: [住所LOD (Linked Open Addresses Japan)](https://uedayou.net/loa/)
- **ジオコーディング**: [Geolonia Community Geocoder](https://github.com/geolonia/community-geocoder)
- **逆ジオコーディング**: [@geolonia/open-reverse-geocoder](https://github.com/geolonia/open-reverse-geocoder)（保持街区ポリゴン外の補完に利用）
- **背景地図タイル**:
  - [OpenStreetMap](https://www.openstreetmap.org/) (`© OpenStreetMap contributors`)
  - [国土地理院タイル](https://maps.gsi.go.jp/development/ichiran.html) (`© 国土地理院`)
