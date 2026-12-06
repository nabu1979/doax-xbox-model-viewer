# DOA3 かすみ衣装2（kas07）スカート obj 6 のテクスチャ・subset 実測報告

対象: DOA3日本版ISO（`~/workspace/doax-iso/doa3-jp.iso`）から、repoの読み込み経路
（`tools/doa3_object.py` の `read_object`、`viewer_session.open_session` 経由）で読み込んだ
kas07 の obj 6。対照は kas06。
測定スクリプト: `~/workspace/doax-iso/kas07-skirt-textures.py`、`kas07-skirt-textures2.py`。
生結果: `kas07-skirt-textures.json`、`kas07-skirt-textures2.json`。
抽出画像: `~/workspace/doax-iso/kas07-textures/`（`kas07-tex*.png` / `kas06-tex*.png`）。
実装変更はしていない。

症状（本人のスクリーンショット）: スペースで kas07 を後ろから見ると、スカート全体が
茶色っぽい無地で、チェック柄はお尻の中央の小さな四角い範囲にだけ出ている。

## 座標系と前後の判定

`read_object` の出力はZミラー済み。本報告の座標はミラーを戻した本来の系
（x, y, z_orig = −z_reader）。
前方向は、胸部オブジェクト（Disc3Chest の obj 1）の頂点重心（z_orig +0.0264）が
骨盤オブジェクト obj 6 の頂点重心（z_orig −0.0327）より +z 側にあることから、
**本来の系で +z が正面**と判定した（リーダー系では −z が正面）。

## kas07 の subset 構成（kas06 と同型）

形状は kas06 と完全同一（頂点1056、三角形832、subset 8件）。
テクスチャ番号は stem ごとにモデル内のテーブルで振り直されるため、kas06 と kas07 で
番号がずれても画像自体は同一のものがある（後述）。

| subset | kas07 | kas06 | 三角形 | 重心 (x, y, z) | 主な法線 | 部位と画像の同定 |
|---|---|---|---|---|---|---|
| 0 | tex34 | tex32 | 250 | (0.00, +0.03, −0.08) | −z | 白い下着の後ろ側（画像は白いパンツ） |
| 1 | tex35 | tex33 | 38 | (0.00, −0.06, 0.00) | −y | 下向きの淡色バンド（下着の下端帯とみられる） |
| 2 | tex36 | tex34 | 34 | (0.00, +0.03, +0.06) | +z | 白い下着の前側 |
| 3 | tex17 | tex16 | 44 | (0.00, +0.12, −0.01) | 混合 | 肌（無地の肌色、腰の上部） |
| 4 | tex25 | tex23 | 82 | (0.00, −0.00, −0.07) | −z | 肌（後ろ側、臀部・腿） |
| 5 | tex26 | tex24 | 64 | (0.00, +0.09, 0.00) | 混合 | 紺のニット（ベストの下端、腰回り） |
| 6 | **tex37** | tex35 | 160 | (0.00, −0.05, −0.01) | 外向き | **スカート表地シート（チェック柄）** |
| 7 | **tex38** | tex36 | 160 | (0.00, −0.05, −0.01) | 内向き（6と逆） | **スカート裏地シート（茶色）** |

subset 6 と 7 は先行実測どおり同位置・逆法線のペアで、スカート全周を覆う
（重心 z の正負は 80/80 に分布）。kas07 でも同位置ペアは158組ある。

## テクスチャ画像の同定（目視確認済み）

抽出は各 stem 自身のモデルから行った（番号はモデルごとに独立）。

- **kas07 tex37（subset 6・表地）= チェック柄**。
  [kas07-tex37.png](sandbox://workspace/doax-iso/kas07-textures/kas07-tex37.png)
  512×128。緑・赤・白のタータンチェック全面。kas06 の tex35 と同一画像。
- **kas07 tex38（subset 7・裏地）= 茶色**。
  [kas07-tex38.png](sandbox://workspace/doax-iso/kas07-textures/kas07-tex38.png)
  128×128。ほぼ全面が茶色のグラデーション。ただし画像の最下辺に細いチェック柄の帯がある
  （裾の見返し相当とみられる）。kas06 の tex36 と同一画像。
- kas07 tex34（subset 0）= 白い下着。
  [kas07-tex34.png](sandbox://workspace/doax-iso/kas07-textures/kas07-tex34.png)
  kas06 の tex32 と同一画像。
- kas07 tex36（subset 2）= 白い下着の前側。
  [kas07-tex36.png](sandbox://workspace/doax-iso/kas07-textures/kas07-tex36.png)
- kas07 tex35（subset 1）= 淡いラベンダー〜白の布に横の縫い目線。
  [kas07-tex35.png](sandbox://workspace/doax-iso/kas07-textures/kas07-tex35.png)
- kas07 tex26（subset 5）= 紺のニット（ベスト）。
  [kas07-tex26.png](sandbox://workspace/doax-iso/kas07-textures/kas07-tex26.png)
- kas07 tex25（subset 4）= 肌色（ほぼ無地）。tex17（subset 3）= 完全に無地の肌色（分散0）。

つまりスカートの見た目を決めるのは subset 6（チェック）と subset 7（茶色）の2枚だけで、
チェック柄の供給源は subset 6 のみである。

## 「後ろ中央の小さい範囲」に対応する subset

**そのような専用 subset は存在しない。** チェック柄は subset 6 の全面にあり、
subset 6 はスカート全周（前後80/80）に分布する大きなシートである。
後ろから見た obj 6 の subset 配置（法線 −z の三角形の重心マップ、
`kas07-skirt-textures2.py` の ASCII 出力）でも、下半分は subset 6 と 7 が
混在して全面に広がり、小さな独立領域は無い。

チェックが小さく見えるとすれば、それは subset 6 のうち subset 7 に覆われずに
見えている部分だけ、という形になる。実測で位置が特定できる候補は1つ:

- subset 6 の三角形のうち、subset 7 に同位置の相手を持たないものは **2三角形だけ**で、
  バインドポーズでの重心は (x −0.018, y +0.009, z −0.119) と (x −0.037, y −0.007, z −0.121)。
  いずれもスカート後面の最も外側（z ≈ −0.12）、中心からわずかに左、上〜中段。
- subset 7 側にも相手を持たない2三角形がほぼ同じ場所（x −0.019〜−0.037、y −0.007〜+0.009、
  z ≈ −0.12）にある。両者はほぼ同位置だが頂点位置が完全には一致しない
  （表裏で対角線の取り方が違う箇所に相当）。

スクリーンショットのポーズ（モーション再生中・脚を開いた姿勢）ではバインドポーズの
座標はそのまま対応しないため、この2三角形が画面上の四角と一致するかは本測定では
確定できない（推測: 位置と大きさの桁は整合する）。

## repo の静止GLB書き出し（body_glb 経路）での割り当て

`FightingPose.preview(0, 0)`（内部で `body_glb` を使用）が返す GLB の
`kas07_obj_6` ノードのプリミティブは、subset の順序どおり次の8材質だった:

`kas07_34, kas07_35, kas07_36, kas07_17, kas07_25, kas07_26, kas07_37, kas07_38`

- subset とテクスチャの割り当ては `read_object` の subset と1対1で、
  kas07 自身のテクスチャ番号がそのまま使われる（subset 6 → tex37 チェック、
  subset 7 → tex38 茶色）。統合・入れ替え・番号のずれは無い。
- kas07 は `LINED_SKIRTS` に含まれないため、`lined_skirt_mesh` の巻き直しも
  `cull_skirt_backfaces` の片面化も obj 6 には適用されない。GLB 上では
  表地・裏地とも両面マテリアル（doubleSided）のまま書き出される。

## 推測（実測ではない）

- 症状の機序は本測定の範囲外だが、実測と整合する説明は次のもの:
  スペース側で茶色の裏地（subset 7）が表地（subset 6）の外側に描かれ、
  チェックが見えるのは裏地と同位置でない・裏地に覆われない部分
  （上記の相手なし2三角形の周辺など）に限られる。
  どの描画条件（両面指定、描画順、布変形の適用範囲）でそうなるかは
  スペース側の実装確認が必要で、ここでは断定しない。
- tex38 の最下辺の細いチェック帯は、裏地側から見た裾の見返しとみられるが、
  UV の対応付けまでは追っていない（推測）。
