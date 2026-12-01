# DOAX Viewer for Android

初代Xbox『Dead or Alive Xtreme Beach Volleyball』北米版のISOから、プレイアブル8人の立ち姿を端末内で表示し、テクスチャ付きの静止GLBとして保存するAndroidアプリです。各キャラにつき1衣装・1ポーズに対応します。

**[試用版APK 0.1をダウンロード（arm64・約29 MB）](https://drive.google.com/file/d/1Mwhd4ppJ589c8-EEGLUUK9TLdeQI5--e/view?usp=drivesdk)**

## 使い方

1. Android 7.0以降の64ビットARM端末にAPKをインストールし、自分で用意したISOを端末内のファイルに保存します。表示にはOpenGL ES 3.0が必要です。
2. **ISOを選ぶ**でそのファイルを開くと、ヒトミが表示されます。キャラクター欄から別の人物を選ぶと、その人物の本体・衣装・モーションを読み直します。
3. 画面をドラッグして回転、2本指でピンチして拡大・縮小できます。**GLBを保存**で保存先を選ぶと、表示中のモデルが1ファイルに入ります。Blenderでは「ファイル → インポート → glTF 2.0」で開けます。

ファイル選択と保存にはAndroid標準のドキュメント選択画面を使用します。ISOを読み取り専用で開き、XDVDFSのルート、AFSの該当項目、キャラに必要な資産だけを範囲読みします。クラウド上のファイルはプロバイダーの仕様で範囲読みできない場合があります。機内モードでは端末内のISOと保存先を選んでください。

## 対応版と範囲

北米版の `default.xbe` のSHA-256は `053d44e885fa33c1d15d909a533f39dfbd976e97eeaf67e4fdef8438ea7e5c54` です。XBEと選択した資産の内容を確認してから変換します。日本版は未検証です。かすみの衣装はCyclamen、ほかの7人は初期衣装です。エレナの髪の一部には元ゲームとの比較が必要な輪郭があります。

## ビルドと照合

JDK 17、Android SDK Platform 35、Build Tools 35.0.0を使用します。Gradle Wrapperが指定のGradleと依存ライブラリを取得します。スマホ上の実行にはネット接続は不要です。

```sh
./gradlew :app:assembleArm64Debug
./gradlew :app:assembleEmulatorDebug
```

スマホ用の出力は `app/build/outputs/apk/arm64/debug/app-arm64-debug.apk`、x86_64エミュレーター用は `app/build/outputs/apk/emulator/debug/app-emulator-debug.apk` です。KotlinとFilamentで表示し、Chaquopyで同梱したPython変換コードを動かします。ゲームの資産は利用者のISOから読み取ります。[ソースとライセンス](NOTICE.md)

変換結果はPC上でも検証できます。Python 3.11以降で下記を実行します。2番目のコマンドには対応版ISOと、研究で生成した8人分の参照ZIPを指定します。メッシュ構造・三角形・UV・画像を照合し、頂点・法線の最大誤差を出力します。

```sh
python -m unittest discover -s tests
python tools/check_reference.py /path/to/game.iso /path/to/DOAX-all-8-standing.zip
```

## 研究記録

- [2026-12-02　プレイアブルキャラクター全8人の立ち姿GLB](docs/research/2026-12-02-standing-roster.md) — 新たに5人の初期衣装・モーション・関節を確認。エレナの頭部メッシュのストリップも記録。
- [2026-12-01　ヒトミ・あやね・かすみの立ち姿GLB](docs/research/2026-12-01-standing-trio.md) — 衣装とモーションの項目番号、32本の骨行列と関節の照合、Blenderでの検証結果。
- [2026-12-01　ヒトミ＋Ariesの静止全身GLBと関節の検証](docs/research/2026-12-01-hitomi-bind.md) — XBE由来の基準姿勢、CAT第4節の関節メッシュ8個、境界頂点298個の照合。
- [2026-12-01　ヒトミの本体選択、衣装 Aries、顔と髪のGLB](docs/research/2026-12-01-hitomi-aries.md) — 衣装IDとAFS項目の対応、オブジェクト別の材質、Blenderでの読込と三方向レンダリング。
- [2026-12-01　ヒトミの候補モデルと描画データの検証](docs/research/2026-12-01-hitomi.md) — 対応XBEの識別、AFS項目番号、三角形・テクスチャの実測、行列パレットの復号、静止GLBの合格条件。
