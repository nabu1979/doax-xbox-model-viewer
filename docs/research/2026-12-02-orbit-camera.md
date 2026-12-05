# Androidのカメラ操作

| 操作 | 0.4.6 | 0.4.7 |
|---|---|---|
| 回転 | 0.01ラジアン/px。約628pxで1周 | 横・縦とも表示領域の高さを360°に換算。上下は極の手前まで |
| 指を離した後 | ORBITには減衰なし | 回転・ピンチ・パンとも60Hz換算で速度を0.92倍。実経過時間で積分 |
| ピンチ | 指の間隔差の0.1倍をscrollへ渡し、1pxあたり0.001シーン単位 | 距離を「前回の指間隔 ÷ 現在の指間隔」倍。2倍に開けば半分の距離 |
| パン | ジェスチャ判定後、レイの交点で移動 | 2本指の中心を画面平面に投影。1pxは距離 × 2 × tan(21°) ÷ 高さ |
| 初期・リセット | 固定の目と注視点にブックマークで戻す | 現在の姿勢と衣装を含む外接ボックス中心・外接球半径、現在の縦横比から再計算 |
| 自動回転 | モデルを毎秒12°回転 | カメラを周回させ、モデルは時計回りに27秒で1周。タッチ中と指を離した直後の減速中は休止 |

初期の縦画角は42°、距離は `1.02r / sin(min(42°, 42° × 幅 / 高さ) / 2)` を1.6r〜8rに制限する。方向は元の正面に対して画面右0.85・上0.5・正面1。ピンチとパンは同時に使える。入力中の移動はイベントごとに反映し、慣性に使う速度だけを短時間平滑化する。表示はカメラ移動中にディスプレイのフレームコールバックに合わせて更新する。[カメラ計算](../../app/src/main/java/io/github/doaxviewer/OrbitCamera.kt)・[タッチ入力](../../app/src/main/java/io/github/doaxviewer/OrbitTouch.kt)

旧版の既定値はFilament 1.56.0のORBIT実装とAndroid用ジェスチャ認識器に基づく。[OrbitManipulator](https://github.com/google/filament/blob/v1.56.0/libs/camutils/src/OrbitManipulator.h)・[GestureDetector](https://github.com/google/filament/blob/v1.56.0/android/filament-utils-android/src/main/java/com/google/android/filament/utils/GestureDetector.kt)

縦長・横長・極端に狭い表示領域で距離と方向を照合し、30/60/120Hzで減速結果が揃うこと、60Hzでの速度比0.92、27秒で1周することを確認した。利用者のPixel 10aでは変更前の表示・再生の動作報告がある。0.4.7の実機タッチ操作は未測定。

Androidエミュレーターでは、通常のビューポートへ1本指・2本指のイベントを送り、4分の1周の回転、指間隔を2倍にしたときの距離、同時パン、指を離した後の回転・ズーム、リセットを確認した。機内モードでエレナ＋Panache、モーション061の表示278フレームを保存した。Blender 4.3.2で37メッシュ、16,054三角形、41画像を読み込めた。同じフレーム・まぶたの閉じ具合で生成したホスト参照との最大位置誤差は1.87×10⁻⁹未満で、法線・UV・インデックス・画像は一致した。

換算式とフレームレートの検証はKotlin/JVMで再実行できる。

```sh
kotlinc app/src/main/java/io/github/doaxviewer/OrbitCamera.kt tests/OrbitCameraCheck.kt -include-runtime -d /tmp/orbit-tests.jar
java -jar /tmp/orbit-tests.jar
```
