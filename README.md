# doax-xbox-model-viewer

初代Xbox『Dead or Alive Xtreme Beach Volleyball』のモデルをAndroid端末上で閲覧するための研究。目標は、自分で用意したISOを機内モードで選び、キャラクターを回転・ズームして見られることと、同じモデルをテクスチャ付きGLBとして保存し、Blenderで開けること。

北米版のヒトミ（Aries）、あやね（Nymph）、かすみ（Cyclamen）について、各人のモーションを使った立ち姿を、テクスチャ付き全身GLBに書き出した。3体ともXBEの骨行列と関節の接続を照合し、Blenderで三方向から確認した。ゲーム内の同一フレームとの画像照合とAndroid実機での検証は未実施。

## 研究記録

- [2026-12-01　ヒトミ・あやね・かすみの立ち姿GLB](docs/research/2026-12-01-standing-trio.md) — 衣装とモーションの項目番号、32本の骨行列と関節の照合、Blenderでの検証結果。
- [2026-12-01　ヒトミ＋Ariesの静止全身GLBと関節の検証](docs/research/2026-12-01-hitomi-bind.md) — XBE由来の基準姿勢、CAT第4節の関節メッシュ8個、境界頂点298個の照合。
- [2026-12-01　ヒトミの本体選択、衣装 Aries、顔と髪のGLB](docs/research/2026-12-01-hitomi-aries.md) — 衣装IDとAFS項目の対応、オブジェクト別の材質、Blenderでの読込と三方向レンダリング。
- [2026-12-01　ヒトミの候補モデルと描画データの検証](docs/research/2026-12-01-hitomi.md) — 対応XBEの識別、AFS項目番号、三角形・テクスチャの実測、行列パレットの復号、静止GLBの合格条件。
