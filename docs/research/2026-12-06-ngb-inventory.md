# Ninja Gaiden Black（初代Xbox / USA版）ISO 実測調査

調査日: 2026-12-06。実装変更はしていない。数値は全てISOバイト列からの実測。
推測にあたる箇所は「推測」と明記した。

## 0. 対象ISOの同定（実測）

- 対象ISOは利用者が用意した「Ninja Gaiden Black (USA) (En,Ja).iso」で、ファイルサイズ 6,337,134,592 バイトを実測。
  完成したISOで repo の Disc クラスによる再検証を行い、全249ファイルの走査と下記の同定値が
  部分取得時点の実測と一致することを確認した（検証日: 2026-12-06）。
- XBE証明書: タイトル `NINJA GAIDEN Black`、タイトルID `5443000D`、リージョン 1（NTSC）、disc 0、version 5。
- default.xbe の SHA-256: `5fa3997b0d518a9db3867ca6ae2942c99e5349fd138f536ff56772e1a0202200`。
- XDVDFS: パーティション base = 0。ディレクトリ項目の合計は 6,336,512,060 バイトで、ISOファイルサイズ表示（6.34GB）と一致。

## 1. 棚卸し結果

### XDVDFS（全249ファイル）

- ルート直下 215ファイル: AFSアーカイブ 206本、XBE 5本（default / update / dashupdate / NinjaTrilogy / NinjaTomoe）、
  `NinjaLaunchXBEName.def`、`dsstdfx.bin`、`load_img.bin`、`verchk.ins`。
- `Media/` 7ファイル: フォント（ArialUni.Ttf 23MB、font.xpr 等）とサウンドバンク（Sound.xsb / Wave.xwb）。モデルデータなし。
- `movie/` 27ファイル: 全てプリレンダームービー（.sfd）。`pre_movie1`〜`pre_movie14`（一部 `_j` 日本語版あり）、
  `cre.sfd`（クレジット）、`epi.sfd`、`doa4.sfd`（DOA4予告）、`ninja_gaiden.sfd`、`2_VI_WIDE_B.sfd` / `4_VI_STD_B.sfd`、`ninja.aix`。
  モデルデータなし。

### AFSアーカイブ（206本すべてメンバーまで棚卸し済み）

- メンバー総数 3,755件。拡張子別: kmd 724、spr 681、adx 412、mtn 328、sty 326、wva 326、sob 306、itm 294、
  rtm 140、chr 72、grp 43、cam 42、bin 19、mot 18、cmn 7、dmy 5、stg 4、mes 4、map 2、ほか。
- 配置のパターン:
  - キャラクター: `chr_<名前>.afs` に `.kmd`（モデル）＋`.mtn`/`.mot`（モーション）＋`.chr`（パラメータ）＋`.itm`（武器・所持品定義）＋`.wva`（音声）。
  - ステージ: `<地名>_<番号>.afs` は単一のステージKMDのみ。`<地名>_cmn.afs` は小物KMD・`.sob`・`.sty`（イベントスクリプト）。
  - カットシーン: `rtm_<地名>.afs` に `.rtm`（シーン）＋`r` 接頭辞のモーションバンク＋`.cam`。
  - 共通: `cmn.afs`（353メンバー）に主人公のモーションバンク `ryu.mtn`、武器モーションバンク群（`rm_*` / `rs_*` / `rn_*` の .mot）、
    武器・アイテムのKMD、`ryu.chr` / `r_ryu.chr`。
  - 音声・音楽: `bgm.afs`（adx 412件の大半）、`spr.afs`（UIスプライト 155MB）。

### chr_* アーカイブの分類（全62件）

方針として、照合の対象にするのは名前付きキャラクターのうちの5人（リュウ・ハヤブサ、レイチェル、
ムライ、あやね、呉葉）だけであり、それ以外は棚卸しの分類に留める。
分類の基準: XBE登録表の表示名が固有の個人名・固有ボスの名であるものを「名前付き」、
種別・階級・兵科・乗り物・動物を指すものを「無名」とした。

照合対象の5人（13件）:

- リュウ・ハヤブサ: `chr_ryu.afs`、`chr_ryua.afs`〜`chr_ryug.afs`（衣装）、`chr_e_ryu.afs`（イベント用）
- レイチェル: `chr_rei.afs`
- ムライ: `chr_murai.afs`、`chr_s_mur.afs`（魔神ムライの姿と推定）
- あやね: `chr_ayane.afs`
- 呉葉: 対応するアーカイブなし（モデルデータなし。第2節参照）

その他の固有名モデル（29件）:

- ムラマサ: `chr_masa.afs`
- ガモフ: `chr_gamof.afs`
- ダイナモ: `chr_daina.afs`
- 将門: `chr_s_hor.afs`（将門のモデル `s_rid.kmd` を含む。同梱の `s_hor.kmd` は馬のモデル）

- ドーク: `chr_doku.afs`、`chr_s_dok.afs`
- アルマ: `chr_aruma.afs`、`chr_arub.afs`（ARUMA B）、`chr_s_aru.afs`（SUPER ARUMA）
- ヴィゴル神聖皇帝: `chr_kotei.afs`、`chr_s_kot.afs`
- マルバス: `chr_marub.afs`
- スモウゴン: `chr_sumau.afs`
- 化石恐竜: `chr_kasek.afs`
- 翼竜: `chr_yoku.afs`
- ヒュドラブッカス: `chr_hyudo.afs`
- ヨツン・フラウ: `chr_furau.afs`
- ガルラ: `chr_garra.afs`
- グール: `chr_guuru.afs`
- 国士太渓: `chr_taike.afs`
- シャドウ系: `chr_kage.afs`、`chr_s_kag.afs`（爪シャドウ）
- ハイキ: `chr_haiki.afs`
- タイタン: `chr_titan.afs`
- ウィップ: `chr_whip.afs`
- ウナギ: `chr_unagi.afs`
- ミスト: `chr_mist.afs`
- ハムシ: `chr_hamu.afs`
- ヨウニン: `chr_yonin.afs`

無名モデル（20件）:

- 一般兵・部隊: `chr_army.afs`（陸軍）、`chr_m_arm.afs`（マシーンアーミー）、`chr_swat.afs`（SWAT）
- 階級・兵種の忍者と僧兵: `chr_genin.afs`（下忍）、`chr_hanin.afs`（半忍）、`chr_jonin.afs`（上忍）、`chr_sohei.afs`（僧兵）
- 騎馬武者系: `chr_rider.afs`、`chr_horse.afs`
- 乗り物: `chr_tank.afs`（戦車）、`chr_truck.afs`（装甲トラック）、`chr_heri.afs`（ヘリ）、`chr_ufo.afs`
- 動物: `chr_bat.afs`（コウモリ）、`chr_cat.afs`（猫）、`chr_crow.afs`（カラス）、`chr_fish.afs`（魚）、
  `chr_rat.afs`（ネズミ）、`chr_dino.afs`（恐竜）
- その他: `chr_dragn.afs`（ブラックドラゴンの波動アイテムのみで、モデルは入っていない）

## 2. キャラクター照合（5人）

照合の対象は次の5人に限る: リュウ・ハヤブサ、レイチェル、ムライ、あやね、呉葉。
（当初は Wikipedia「NINJA GAIDEN」の登場キャラクター節を基準に広く取ったが、本人の最終決定でこの5人に絞った。
対象から外した名前付きキャラは本節末尾に記す。）
判定材料は次の4系統を全て使った: (a) `chr_*.afs` のメンバー名、(b) 全206 AFSのメンバー名検索、
(c) XBE内のキャラクター登録表（表示名 ↔ `CHAR_*` 内部名、全105件を抽出）、(d) XBE内文字列検索。

### リュウ・ハヤブサ（主人公）— ある

- `chr_ryu.afs`: `ryu.kmd`（ゲームプレイ用、59オブジェクト）＋ `r_ryu.kmd`（カットシーン用、63オブジェクト相当）。
- モーション: `cmn.afs` の `ryu.mtn`（44トラック。イベント用バンク `chr_e_ryu.afs` の `e_ryuk.mtn` で
  ID 1,893件／実モーション258件・全件44トラックを実測）＋ 武器別バンク `rm_kt.mot` 等の .mot 群（cmn.afs）。
- 登録表: `CHAR_RYU <- HAYABUSA`。

### あやね — ある

- `chr_ayane.afs`: `ayane.kmd` ＋ `aya_a.kmd`（ストーリー用バリエーション）＋ `ayane.chr`。
- モーション: `cmn.afs` の `ayaf.mtn` / `ayag.mtn` / `ayah.mtn`、カットシーン用に `rtm_ssato.afs` の `ayad.mtn`、
  `demo.afs` の `rryah.mtn`。
- 登録表: `CHAR_AYANE <- AYANE (RTM)`、`CHAR_AYA_A <- AYANE(STORY)`。

### 呉葉（くれは）— 実時間モデルは存在しない（プリレンダー側のみ、という見立てを検証）

本人の見立て「プリレンダだけかも」を、次の範囲で検証した。

- ファイル名・メンバー名: 全 `chr_*.afs`（62件）にも、全206 AFSの全メンバー（3,755件）にも、
  kureha を含む名前はない。
- XBE登録表（105件）: KUREHA の項目はない。XBE内文字列にも "Kureha" は0件。
- KMD内部名の全件走査: 全アーカイブのKMDメンバー全件について、ヘッダ +0x58 の内部モデル名を読み取った。
  kureha に該当する内部名はない（別名で格納されたモデルも、この方法で拾える）。
- ISOバイト列の全文検索: 取得済み範囲の全バイトを対象に "kureha"（大文字小文字不問、ASCII／UTF-16LE）を検索した。
  ヒットは8件のみで、全て `ssato_cmn.afs` 内のイベントスクリプト `.sty` にある同じ台詞
  "You must find Miss Kureha..."（言語・版違いのスクリプト8本に各1件）だった。
  モデル名・ファイル名・シーン参照としての出現は0件。
  なお未取得の範囲は `movie/` の `.sfd` 動画ファイル13本（一部のみ取得の1本を含む）だけで、
  AFSアーカイブとXBEは全て取得済み範囲に収まっている。モデルデータが未検索範囲に残る余地はない。
- 実時間ムービー側の受け皿の確認: 里の実時間シーン用 `rtm_ssato.afs` に入っているKMDは3件のみ
  （`ss_orb.kmd`＝小物、`rkunai.kmd`＝クナイ、`rm_ysk02.kmd`）。
  `rm_ysk02.kmd` はタグ実測で OBJINFO／XPR0／HITMDL のみで、骨格（HIERARC）もモーフ（MORPH）も持たず、
  ステージKMD（例: `ssato_01.kmd`）と同じ構成の静的な背景セットだった。人物モデルではない。
  実時間シーンで動く人物（リュウ、あやね）のモデルとモーションバンクは `chr_*` 側にあり、
  呉葉に相当するものはそちらにもない。
- 結論: 実時間描画用のモデル（KMD等）はISO内に存在しない。データとして確認できる呉葉の存在は台詞テキストのみ。
  登場場面は実時間ではなくプリレンダー動画（`movie/*.sfd`）側にある、という見立てはこのデータ配置と整合する。
  ただし動画ファイルの中身そのものは確認していない（どの pre_movie にどの場面が入っているかは未検証）。

### レイチェル — ある（内部名 `rei`）

- `chr_rei.afs`: `rei.kmd`（人型モデル。HIERARC・MORPH・ACSSRI あり）＋ `rei.mtn` ＋
  `ham.kmd` / `ham.mtn`（ハンマー＝彼女の武器）＋ `rei.chr`。
- 同定の根拠: 登録表の `CHAR_REI`、修道院カットシーン用バンク `rtm_chrch.afs` の `reib.mtn`（1.5MB）、
  `debug.afs` のシーン台本 `s_rachel.sty`、`bgm.afs` の音声 `rachel_death_v.adx`、
  テクスチャの色傾向（黒い衣装と淡い肌色が支配的）。未割当ての主要人物モデルは他に残っていない。
- 留意: 登録表の表示名は "RACHEL" ではなく "REI" であり、同定はファイル名の直接対応ではなく上記根拠の積み重ねによる。

### ムライ（Murai）— ある

- `chr_murai.afs`: `murai.kmd`（ゲームプレイ用。KMD名 'murai'、OBJINFO／XPR0／HIERARC／MORPH／ACSSRI／MISCDATA／OBJHIT）
  ＋ `r_mur.kmd`（カットシーン用。KMD名 'r_mur'）＋ `murai.mtn` ＋ `e_mur.mtn`（イベント用）＋
  `mchak.mtn`（武器ヌンチャクのバンク）＋ `murai.chr` / `r_mur.chr` ＋ `mchak.itm` ＋ 音声 `.wva`。
- モーション実測: `murai.mtn` は ID 801件／実モーション48件で、全件44トラック（ガモフ・マサの57とは異なり、
  リュウと同じ人型標準の44）。
- 派生: `chr_s_mur.afs` に `s_mur.kmd`（登録表の SUPER MURAI。TEXANM スロット付き）。
  XBE内のミッション目標文字列に "DEFEAT FIEND MURAI!" があり、`s_` 系がミッション用の強化形態である
  配置パターンから、`s_mur` が魔神ムライの姿にあたると見られる（対応付けはパターンからの推定）。
  黒使大兄はムライの変装した身分であり、専用モデルは無い（ムライ本人のモデルを使う）。
- 登録表: `CHAR_MURAI <- MURAI`、`CHAR_R_MUR <- MURAI (RTM)`、`CHAR_S_MUR <- SUPER MURAI`。

### 対象から除外した名前付きキャラクター

- ムラマサ（`chr_masa.afs` にモデルあり。登録表 `MURAMASA <-> CHAR_MASA`）、ガモフ（`chr_gamof.afs`）、
  ダイナモ（`chr_daina.afs`）、将門（`chr_s_hor.afs` の `s_rid.kmd` と同定。赤い鎧のテクスチャ実測と
  ミッション目標文字列 "DEFEAT MASAKADO, THE RED SAMURAI!" が根拠）: 本人の最終決定で対象外。
  いずれもモデルの存在自体は実測で確認できているが、照合対象には含めない。
- ドーク（`chr_doku.afs` / `chr_s_dok.afs` にモデルあり）、アルマ（`chr_aruma.afs` ほか）、
  マルバス（`chr_marub.afs`）、ニケ、イシュタロス、ヴィゴル神聖皇帝（`chr_kotei.afs` ほか）:
  異形（魔神化した姿の者）のため対象外。モデルの有無そのものは棚卸しで確認できているが、照合は行わない。
- ジョセフ、ハヤテ: 基準の記事（Wikipedia「NINJA GAIDEN」登場キャラクター節）に記載がないため対象外。
  なお両者とも、登録表・文字列・メンバー名のいずれにも該当がなく、専用モデルは見つかっていない。

### 衣装バリエーション（リュウ）

- `chr_ryu.afs` に加え `chr_ryua.afs` 〜 `chr_ryug.afs` の7セットがあり、各セットが
  ゲームプレイ用KMD（`ryua.kmd` 等）＋カットシーン用KMD（`r_rya.kmd` 等）の2本構成。
- 登録表の対応する表示名: HAYABUSA (NORMAL) / (RYUKEN) / (COMIC) / (DOA) / (MAJIN) / (MIRAI) / (GENIN)。
  どのアーカイブがどの表示名かまでの対応付けは未実施。

## 3. 形式の切り分け（DOA3との比較、実測）

### コンテナ層 — 同一

- XDVDFS: DOAと同一。repo の `disc.py`（Disc クラス）の方式で全249ファイルを列挙できた。
- AFS: DOAと同一のCRI AFS。repo の `afs_extract.read_entries` が無変更で全206アーカイブの
  メンバー表（名前付き）を読み切った。

### テクスチャ — 同一（XPR0）

- NGBのテクスチャは KMD 内に埋め込まれた XPR0 が保持する。マジック `XPR0`、ヘッダ長・レコード列の構造は DOA の単独 .xpr と同一。
- 実測: `ryu.kmd` 内蔵XPR0のテクスチャレコード19件すべてを repo の `texture_rip.describe` で解釈でき、
  形式は DXT1（fmt 12）と DXT5（fmt 15）、寸法も 256x512 等の妥当な値になった。復号処理はそのまま流用できる。
- 相違点: バッファ系レコード（kind 0/1/2）のフィールド配置が DOA と違う（実測: kind 0 レコードでは
  words[1] が `0x800001` のフラグ値で、実データオフセットは words[2] 側）。
  repo の `resources()` の範囲検証はこのレコードで落ちるため、流用時はテクスチャレコードに限定するか検証の読み替えが要る。

### モデル — 別構造（ただしXPR0が土台）

- NGBのモデルは `.kmd` = Team Ninja チャンク形式。先頭12バイトのタグ（`KMD`）、+0x0C サイズ、+0x10 スロット数、
  +0x14 使用スロット数、+0x18 スロット表位置（KMDでは 0x80）、+0x58 にモデル名、という共通ヘッダを持つ（複数ファイルで実測）。
- スロットの中身: `OBJINFO`（オブジェクト毎のレコードを持つチャンク。ryu.kmd では59スロット＝59オブジェクト）、
  `XPR0`（テクスチャ＋頂点バッファ＋インデックスバッファ）、`HIERARC`（骨・ノード階層。ryu.kmd では59スロット中57使用）、
  `MORPH`（顔などのモーフ）、`ACSSRI`、`MISCDATA`、`OBJHIT`、`HITMDL`、`TEXANM`、`EFFSCR`。
- メッシュ記述は XPR0 内の USERDATA レコード（オブジェクト毎に1件。ryu.kmd では先頭の集計レコード＋59件）が持ち、
  頂点形式は FVF 宣言（XYZ|NORMAL|TEX1、スキン付きは XYZB1 等）、インデックスは u16 の三角ストリップ。
- DOA3 との違い: DOA3 は「単独XPR内のオブジェクトレコード（kind 0）」がモデル本体で、階層もXPR側に寄っている。
  NGB は OBJINFO／HIERARC が XPR0 の外の兄弟チャンクに分かれており、`model_format.read_mesh` の読み替えでは足りず、
  チャンク走査＋USERDATA記述子の新規パーサが要る。XPRリソース走査とテクスチャ復号は流用できる。

### モーション — コンテナは別、キー符号化とポーズモデルは同一系譜

- `.mtn` は `chr_dat` チャンク（3スロット。slot 0 がバンク本体、slot 1 は別オフセット表、slot 2 は16バイトの定数）。
  `.mot` はバンク本体のみの形で、武器用バンクが `cmn.afs` に入っている。
- バンク本体: 先頭に ID 表（u32 オフセット列、0終端）。モーションは「トラックデータの後にオフセットヘッダ」が並ぶ配置で、
  ヘッダはトラック数分の u32（バンク先頭からのオフセット、トラックデータ側を指す）＋0終端。
- トラックのキー符号化は DOA3 の `scalar_track` と同一方式を実測で確認した:
  制御 u16 の bit 0-1 が種別（値のみ／接線1つ／接線2つ）、bit 2-11 が次のキーまでのフレーム数、
  bit 12-15 と続く u16 で符号付き20ビット値 ×1e-4、接線は s16。
  （実測例: gamof 先頭キー = 種別3・149フレーム・値 0.1474。）
- トラック数: リュウ系とムライは44（ルート3＋体幹9＋四肢4×8。四肢はIKターゲット格納で、DOA3 の pose_matrices と同じ考え方）。
  一方で44でないバンクもある（gamof・masa とも57を実測）。キャラにより異なるため、DOA3 の全キャラ44固定とは読み替えが要る。
- ID解決の違い: DOA3 は XBE のアクション表経由でバンク内スロットを引く。NGBはバンク内 ID 表で完結する。

### .chr と .cat — 別物

- DOA3 の `.cat` は難読化ヘッダ付き companion（描画リスト＋CAT cloth レコード）。
- NGBの `.chr` は `chr_dat2` チャンク（5スロット）のキャラクターパラメータで、形式も役割も違う。
  NGB には cloth 専用ファイルがなく、KMD 内にも cloth チャンクはない。
  布・二次モーションのデータがどこにあるかは今回の範囲では特定できていない（`.chr` のスロット内容の解析が別途要る）。

### 衣装・髪の分かれ方

- DOA: 衣装毎の XPR／CAT ペア＋髪のバリエーション、という分かれ方。
- NGB: 衣装毎に完全な KMD 一式（ゲームプレイ用＋カットシーン用の2本セット）で、髪は各KMD内のオブジェクトとして内蔵される。
  独立した髪ファイルや髪差し替えの仕組みはファイル構成上見当たらない。顔の表情は MORPH チャンクが担う。

## 4. 再利用可否の見立て

そのまま流用できる（実測で動作確認済み）:

- XDVDFS 読み取り（repo の Disc クラス相当）。
- AFS メンバー表の読み取り（repo の afs_extract）。
- XPR0 のテクスチャレコード解釈とテクスチャ復号（texture_rip の describe / decode）。
- モーションのキーデコード中核（DOA3 の scalar_track 系。符号化が同一方式のため）。

新規に要る:

- KMD チャンク走査、OBJINFO／HIERARC／USERDATA 記述子からのメッシュ構築（FVF解釈、三角ストリップ展開、階層適用）。
- `.mtn` / `.mot` バンクの ID 表読みと、トラック数可変（44／57）への対応。
- HIERARC ベースのスケルトン構築とIKソルブの接続（考え方は DOA3 の pose_matrices と同じだが、ノード対応付けは新規）。
- `.chr`（chr_dat2）の解析 — 二次モーションや当たり判定まで扱う場合。

読み替えで済む:

- XPR0 のバッファ系レコード（kind 0/1/2）はフィールド配置が DOA と違うため、resources() の検証ロジックの読み替え。

## 5. 未確認・未着手

- `.chr` のスロット内容の意味付け（二次モーション／cloth相当データの有無を含む）。
- リュウ衣装アーカイブ（ryua〜ryug）と登録表の表示名との対応付け。
- どの pre_movie が呉葉の登場場面か（ムービーの中身の確認はしていない）。
