# doax-xbox-model-viewer

初代Xbox『Dead or Alive Xtreme Beach Volleyball』のモデルをAndroid端末上で閲覧するための研究。目標は、自分で用意したISOを機内モードで選び、キャラクターを回転・ズームして見られることと、同じモデルをテクスチャ付きGLBとして保存し、Blenderで開けること。

北米版のヒトミと衣装「Aries」を対象に検証中。XBEから本体と衣装のファイル選択を追跡し、顔と髪のテクスチャ付きGLBをBlenderで確認した。次は眼・胴体・衣装を同じ姿勢で組み上げ、ゲーム内の正面・側面・背面と照合する。

## 研究記録

- [2026-12-01　ヒトミの本体選択、衣装 Aries、顔と髪のGLB](docs/research/2026-12-01-hitomi-aries.md) — 衣装IDとAFS項目の対応、オブジェクト別の材質、Blenderでの読込と三方向レンダリング。
- [2026-12-01　ヒトミの候補モデルと描画データの検証](docs/research/2026-12-01-hitomi.md) — 対応XBEの識別、AFS項目番号、三角形・テクスチャの実測、行列パレットの復号、静止GLBの合格条件。
