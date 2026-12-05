# DOAX Viewer for Android

初代Xbox『Dead or Alive Xtreme Beach Volleyball』北米版のISOから、プレイアブル8人を端末内で表示するAndroidアプリです。全328種類のうち各キャラクターが着用できる307着から衣装を選び、ISO内のモーションを再生して、選んだ瞬間の姿勢をテクスチャ付きの静止GLBとして保存できます。

このリポジトリにゲームのデータは一切含まれていません。表示する資産は、利用者自身が用意したISOから端末内で読み取ります。

**DOA2 Ultimate Disc 2** と **DOA3 日本版3.1** も再生できます。下部パネルの「タイトル / データ」で各ISOの登録・変更とタイトルの切り替えができます。対応数はディスクの通常衣装で基本モデルを表示・保存できる範囲です。

| タイトル | 人物 | 衣装 | 個人モーション | 共通 | タッグ単体 |
| --- | ---: | --- | ---: | ---: | ---: |
| DOA2U | 14人（天狗除外） | 164着・髪型込み248モデル | 3,979 | 428 | 388 |
| DOA3 | 17人 | 78着・髪型込み88モデル | 5,322 | 446 | 450 |

3作品とも衣装とモーションは画面の番号順に並びます。髪型を選べる衣装は、衣装欄では1着にまとまります。タッグ単体は相方名で検索できます。「ペア単体」で、相方と同時に始まるモーションに絞れます。ループ・連続・0.5xはシークバー横で切り替えます。連続をオンにすると単体モーションを番号順に再生します。[モーションの対応範囲とAndroidでの確認](docs/research/2026-12-03-fighting-shared-motions.md)

一度開いた衣装は、次に選んだときに端末内のモデルキャッシュを使います。アプリを閉じてもメッシュとテクスチャが残り、別のポーズで開けます。上限は192 MiBで、最後に使ってから時間がたったモデルから自動で削除します。Androidの設定でアプリのキャッシュを消すと、次に開いたときにISOから作り直します。

髪や布と同様に、体の二次変形も専用形状を持つモデルでは反映しています。対象はDOAXの8人、DOA2Uの全187モデル、DOA3の全46モデルです。DOA2Uの最後の25モデルと、レイファンの布の固定点は0.4.20配布後の追加です。[衣装別の検証結果](docs/research/2026-12-04-fighting-chest.md)

DOAXの通常頭部に揺れのレコードがある7人は、髪とリボンの全91本が動きます。リサには該当するレコードがありません。ヒトミ・あやね・かすみは長い毛束を含む頭部を2つのスキンに分けて表示します。[人物別の毛束と検証範囲](docs/research/2026-12-04-0845-physics.md#0420配布後のdoax頭部)

DOA2Uのかすみがモーションの再生中・停止中に瞬きし、静止GLBにも保存時の目の形が残ります。髪型違いを含む全77モデルが対象です。[対応範囲と原作との照合](docs/research/2026-12-02-face-and-chest.md#doa2uのかすみの自発瞬きと静止glb)

**[0.4.24-preview APKをダウンロード（arm64・29.7 MB）](https://drive.google.com/file/d/1PUojzSCYCdQ-2MXT9cUxfmJR5QfFZMY0/view?usp=drivesdk)**

下部メニューに「タイトル / データ」と衣装・髪型の選択をまとめ、上端の半透明タブで開閉できるようにしました。「GLB」と「スクショ」は同じサイズ・配色です。DOA2Uのかすみの瞬きに対応し、モーション一覧から連結を除外しました。前版と同じ署名のversionCode 30です。[ビルドしたソース](https://github.com/nabu1979/doax-xbox-model-viewer/commit/73c0fd8ffe87212c564565e8984ca36cf1b2d26f)

APKのSHA-256は `dbddf9c60cf9869d0f035f249b94977442b86824ae60db68082b1d49cb1f2a07` です。

過去の版は [変更履歴](CHANGELOG.md) を参照。


## 使い方

1. Android 7.0以降の64ビットARM端末にAPKをインストールし、自分で用意したISOを端末内のファイルに保存します。表示にはOpenGL ES 3.0が必要です。
2. 開発版では初回に **タイトル / データ** で遊びたい作品の **選択** を押し、ISOを開きます。次回からは同じISOを自動で開きます。ISOを移動・差し替えしたときは同じ作品の **変更** から選び直せます。キャラクター欄から別の人物を選ぶと、その人物の本体・衣装・モーションを読み直します。
3. キャラクターの横の **衣装** を押し、衣装名または3桁の番号で検索して選びます。髪型のある衣装は **衣装・髪型** のタブで選びます。着替えるときは、選択中のモーションとフレームが保たれます。
4. 開発版のDOA2UとDOA3では、人物を選ぶと個人モーション000の先頭（画面表示は1フレーム目）で一時停止します。DOAXは人物別の立ち姿で始まります。モーション欄で番号を選んで **再生** を押すとループし、**一時停止** でその瞬間に止まります。開発版では、シークバー横の **ループ**、**連続**、**0.5x** を個別に切り替えられます。連続再生は選択中の番号から次のモーションへ進み、一覧の最後で停止します。ループも有効なら一覧の先頭へ戻ります。スライダーで直接フレームを選べます。ドラッグで回転、2本指のピンチで拡大・縮小できます。
5. **表示** で背景、通常・ワイヤーフレーム・クレイ、自動回転を選べます。**視点リセット** で、今の姿勢と画面サイズに合わせて正面右上から全身を収めます。床は表示中の衣装と姿勢の最下点に接し、**床の影** と **床のグリッド** は個別に切り替えられます。背景はダーク・ライト・チェッカーを選べます。初期設定はダーク、影とグリッドは両方オンです。床は透明で、グリッドは正方形の20分割です。
6. 下段の **スクショ** で、現在のモデル・背景・床を含むビューポートをPNGに保存できます。
7. **GLB** を押すと、画面に出ているフレームを固定してAndroidの保存先選択画面を開きます。ファイル名にはキャラクター・衣装ID・モーション番号・画面と同じ1始まりのフレーム番号が入ります。表示モードにかかわらず、保存するGLBは元のテクスチャ付きモデルです。Blenderでは「ファイル → インポート → glTF 2.0」で開けます。

ファイル選択と保存にはAndroid標準のドキュメント選択画面を使用します。ISOを読み取り専用で開き、XDVDFSのルート、AFSの該当項目、キャラに必要な資産だけを範囲読みします。クラウド上のファイルはプロバイダーの仕様で範囲読みできない場合があります。機内モードでは端末内のISOと保存先を選んでください。

### DOA2 Ultimate・DOA3の再生

下部パネル左のタイトル名から各作品のISOを1回ずつ登録します。登録後は通常画面のタイトル欄から切り替えられます。次回起動時には最後に開いたISOを使用します。

縦画面では下部パネル上端中央の「⌄」タブでメニューを閉じ、画面下端の「⌃」タブで開きます。横画面では右側パネルの縁にタブが付きます。モデルを回転・ズームしても、選んだ表示状態を保ちます。

キャラクターを選ぶと、その人物で使用できる衣装が表示されます。DOA2Uのかすみとレイファンは各20着から衣装を選び、「髪型」でその衣装に収録された髪型を選びます。DOA3のかすみも、衣装5着から選んで「髪型」を切り替えます。各衣装にポニーテール・三つ編み・髪を下ろすの3種類があります。色違いや上着の有無は衣装欄で選べます。モーション欄でその人物のモーション番号を検索・選択し、再生ボタンで再生／一時停止、スライダーでフレーム移動、「GLBを保存」で表示中の姿勢を書き出します。衣装を変更してもモーション、停止フレーム、視点が保たれます。[DOA3の衣装と髪型の対応](docs/research/2026-12-03-fighting-wardrobes.md#doa3日本版31の衣装と髪型)・[作品別の衣装番号](docs/research/2026-12-03-fighting-costume-extension.md#対応範囲と残作業)

## 対応版と範囲

DOAX北米版の `default.xbe` のSHA-256は `053d44e885fa33c1d15d909a533f39dfbd976e97eeaf67e4fdef8438ea7e5c54` です。XBEと選択した資産の内容を確認してから変換します。DOAX日本版は未検証です。初回の表示衣装は、かすみがCyclamen、ほかの7人が初期衣装です。反射を使う衣装では、元テクスチャから算出した平均反射色を焼き込みます。視点移動で変化する光沢は近似です。エレナの髪の一部には元ゲームとの比較が必要な輪郭があります。

## スペース版とインターフェース計画

このアプリのWeb移植版（Museスペース「DOAX」）がある。ISOは端末側のファイルを直接参照し、ブラウザ上で同じ変換・表示を行う。スペース版のソースと移植記録は `space-port` ブランチに置く。

スペース版で再設計したインターフェース（常時全画面表示＋右端レール）は、Androidアプリ側への実装予定として [インターフェース設計](docs/space-interface-plan.md) に記載する。

スペース版は原典アプリの誤りには合わせず、正しい側へ直す方針で開発している。意図的な差分は `space-port` ブランチ側の記録に残す。

## ビルドと照合

JDK 17、Android SDK Platform 35、Build Tools 35.0.0を使用します。Gradle Wrapperが指定のGradleと依存ライブラリを取得します。スマホ上の実行にはネット接続は不要です。

```sh
./gradlew :app:assembleArm64Debug
./gradlew :app:assembleEmulatorDebug
```

スマホ用の出力は `app/build/outputs/apk/arm64/debug/app-arm64-debug.apk`、x86_64エミュレーター用は `app/build/outputs/apk/emulator/debug/app-emulator-debug.apk` です。KotlinとFilamentで表示し、Chaquopyで同梱したPython変換コードを動かします。ゲームの資産は利用者のISOから読み取ります。[ソースとライセンス](NOTICE.md)

床とDOA2Uの布に使うFilamentマテリアルはコンパイル済みです。マテリアルを編集したときはFilament 1.56.0の `matc` で再生成できます。

```sh
matc -p mobile -a opengl -o app/src/main/assets/stage.filamat app/src/main/materials/stage.mat
matc -p mobile -a opengl -o app/src/main/assets/grid.filamat app/src/main/materials/grid.mat
matc -p mobile -a opengl -a vulkan -o app/src/main/assets/cloth_corner.filamat app/src/main/materials/cloth_corner.mat
```

布の材質を更新したときは、同じバージョンの `matinfo app/src/main/assets/cloth_corner.filamat` で、GLSLとVulkanの両方に `SKN|DEP|VSM`（0x58）があることを確認します。これは影をオンにして動く布を表示するときに使う頂点シェーダーです。

変換結果はPC上でも検証できます。Python 3.11以降で下記を実行します。2番目のコマンドには対応版ISOと、研究で生成した8人分の参照ZIPを指定します。メッシュ構造・三角形・UV・画像を照合し、頂点・法線の最大誤差を出力します。

```sh
python -m unittest discover -s tests
python tools/check_reference.py /path/to/game.iso /path/to/DOAX-all-8-standing.zip
python tools/check_motion.py /path/to/game.iso
python tools/check_wardrobe.py /path/to/game.iso
```

`check_motion.py` は全モーションの先頭・中央・末尾の行列を評価し、各キャラクターの3姿勢について、表示用スキンから計算した頂点・法線と静止GLBを照合します。

## 研究記録

- [DOAXの着用者別の結びひもとAndroid検証](docs/research/2026-12-02-doax-wardrobe-ties.md)
- [DOA2 UltimateとDOA3のかすみの髪と顔の頂点の比較](docs/research/2026-12-02-fighting-head-strands.md)
- [Siriusの結びひもと衣装12着の二次変形](docs/research/2026-12-02-sirius-attachments.md)
- [Spicaの14本の連鎖、着替え時の視点とメニューの検証](docs/research/2026-12-02-spica-and-wardrobe-view.md)

- [Androidのカメラ操作と換算値](docs/research/2026-12-02-orbit-camera.md)
- [エレナの髪・リボンと衣装パーツの二次更新](docs/research/2026-12-02-doax-strands.md)

- [3作の瞬き・口の形・胸の変形を比較](docs/research/2026-12-02-face-and-chest.md)
- [DOAXの胸と水着の二次変形を元のXBEと照合](docs/research/2026-12-02-doax-chest.md)
- [Androidの肌色・照明・色変換の比較](docs/research/2026-12-02-display-color.md)
- [ゲーム内の動作単位とMOTスロットの調査](docs/research/2026-12-02-action-banks.md)
- [DOA2 Ultimateのかすみの胸像と、首の継ぎ目の35フレーム検証](docs/research/2026-12-02-doa2u-kasumi-bust.md)
- [DOA2 Ultimateのかすみの頭部・髪・両眼の検証](docs/research/2026-12-02-doa2u-kasumi-head.md)
- [DOA3のかすみの行動0をISOから姿勢付きGLBにする](docs/research/2026-12-02-doa3-kasumi-motion.md)
- [DOA3のかすみの全身と12か所の関節の検証](docs/research/2026-12-02-doa3-kasumi-body.md)
- [DOA3のかすみの瞳・首・胸像GLBの検証](docs/research/2026-12-02-doa3-kasumi-bust.md)
- [DOA2 Ultimate・DOA3のディスク調査](docs/research/2026-12-02-title-inventory.md)

- [Android 0.4.0の表示・接地と保存の検証](docs/research/2026-12-02-viewer-ui.md)
- [全328衣装の登録表、着用条件と検証](docs/research/2026-12-02-wardrobe.md)
- [全8人のモーション選択と停止姿勢の検証](docs/research/2026-12-02-motion-viewer.md)

- [2026-12-02　プレイアブルキャラクター全8人の立ち姿GLB](docs/research/2026-12-02-standing-roster.md) — 新たに5人の初期衣装・モーション・関節を確認。エレナの頭部メッシュのストリップも記録。
- [2026-12-01　ヒトミ・あやね・かすみの立ち姿GLB](docs/research/2026-12-01-standing-trio.md) — 衣装とモーションの項目番号、32本の骨行列と関節の照合、Blenderでの検証結果。
- [2026-12-01　ヒトミ＋Ariesの静止全身GLBと関節の検証](docs/research/2026-12-01-hitomi-bind.md) — XBE由来の基準姿勢、CAT第4節の関節メッシュ8個、境界頂点298個の照合。
- [2026-12-01　ヒトミの本体選択、衣装 Aries、顔と髪のGLB](docs/research/2026-12-01-hitomi-aries.md) — 衣装IDとAFS項目の対応、オブジェクト別の材質、Blenderでの読込と三方向レンダリング。
- [2026-12-01　ヒトミの候補モデルと描画データの検証](docs/research/2026-12-01-hitomi.md) — 対応XBEの識別、AFS項目番号、三角形・テクスチャの実測、行列パレットの復号、静止GLBの合格条件。
