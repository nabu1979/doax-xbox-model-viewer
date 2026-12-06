# DOA3 胸部二次変形 対象衣装センサス

調査日: 2026-12-06。使用データ: DOA3日本版ISO `~/workspace/doax-iso/doa3-jp.iso`（実データ）。
実装変更はしていない。読み取りと検証のみ。

## 方法

- 正本コード: `app/src/main/python/doa3_chest.py` の `Disc3Chest`。`tools/` に同名ファイルは存在せず、APKビルドの `prepareFightingReaders`（app/build.gradle）が tools/ からコピーするのは doa2u_head / doa3_object / doa3_motion / doa3_neck / inspect_title / fighting_costumes の6モジュールのみで、doa3_chest.py は含まれない。よって胸部処理の正本は app 側のこのファイル。
- 列挙経路: `viewer_session.open_session` で全17キャラクター × `session.outfits` の全衣装を開き、`session.stem` を収集（カタログ経路で辿れる全モデル）。計88モデル、stemの重複なし。これは研究記録（docs/research/2026-12-04-fighting-chest.md）の「DOA3の88モデル」と一致する。
- 検証: 各セッションについて、`viewer_session` の `DOA3_CHEST_MODELS` ゲートを迂回し、`Disc3Chest(session.model, session.cat, session.rig, session.select)` を直接構築して成否を記録した。あわせて軽量プローブ（tools/check_fighting_chest_coverage.py のDOA3分岐と同手順）でCAT内LNKディレクトリの胸レコード有無を確認した。
- スクリプト: `~/workspace/doax-iso/chest-census.py`、生結果: `~/workspace/doax-iso/chest-census.json`。

## 結論

- **構築成功は46モデル**で、原典の「46モデル」（研究記録: 「DOA3でLNKの胸の2差分を持つのは46モデル」）と**正確に一致**する。
- 成功した46 stem は、原典 `viewer_session.DOA3_CHEST_MODELS`（46件）と**集合として完全一致**する。リスト外で成功するもの、リスト内で失敗するものはどちらも無い。セッションのゲート（`session.chest is not None`）も全88件でこの結果と一致した。
- 失敗は42モデルで、理由は全件同一: **胸レコードのデータ自体が無い**。LNKセクション自体は存在し署名・件数・テーブルも正常だが、胸レコードへのディレクトリスロット（table+16）が -1（空）だった。検証条件にデータが引っかかって落ちたケースは1件も無い。
  - 失敗時の例外は `ValueError` ではなく `struct.error`（doa3_chest.py 55行目）。`word()` が符号なしで -1 を 4294967295 と読み、record位置が異常値になって次の読み取りで落ちるため。実害はないが、原典コードの失敗の出方はこの形になる。
  - 内訳: 成功46件は女性7キャラの全モデル（kasumi 15、ayane 5、leifan 7、tina 4、hika＝エレナ 4、hitomi＝kor 6、christie＝gok 5）。失敗42件は男性10キャラの全モデルで、いずれもレコード無し。女性キャラで失敗したモデルは無い。

## 確定リスト（構築成功46件）

aya00 aya01 aya02 aya03 aya04 / gok00 gok01 gok02 gok03 gok04 / hik00 hik01 hik02 hik03 / kas00 kas01 kas02 kas03 kas04 kas05 kas06 kas07 kas08 kas11 kas12 kas13 kas14 kas15 kas16 / kor02 kor04 kor05 kor09 kor10 kor11 / lei00 lei01 lei02 lei03 lei04 lei05 lei06 / tin00 tin01 tin02 tin03

## スペース側ホワイトリストとの差分

スペース（JS移植）の現行リスト43件と、実データで確定した46件の差分:

- **追加すべきもの（3件）: kas06、kas07、kas08**。いずれも実ISOで Disc3Chest 構築が成功し、原典リストにも含まれる。スペース側ではこの3着（かすみ衣装2の髪型バリアント群）で胸部処理が構築されない状態になっている。
- **現リストにあるが実データで失敗するもの: 0件**。スペース側43件は全て構築成功側に含まれる。
- スペース側リストにあって原典リストに無いものも0件（差分は kas06/07/08 の欠落のみ）。

## 全stem成否表

| キャラ | 衣装ID | stem | 胸レコード | Disc3Chest構築 | 備考 |
|---|---|---|---|---|---|
| ayane | 0 | aya00 | LNK-3/2 | 成功 | obj=1, 形状頂点=740, グループ=295 |
| ayane | 1 | aya01 | LNK-3/2 | 成功 | obj=1, 形状頂点=740, グループ=295 |
| ayane | 2 | aya02 | LNK-3/2 | 成功 | obj=1, 形状頂点=1048, グループ=430 |
| ayane | 3 | aya03 | LNK-3/2 | 成功 | obj=1, 形状頂点=1218, グループ=413 |
| ayane | 4 | aya04 | LNK-3/2 | 成功 | obj=1, 形状頂点=1218, グループ=413 |
| bass | 0 | bas00 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| bass | 2 | bas02 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| bass | 3 | bas03 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| bass | 4 | bas04 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| leon | 0 | bay01 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| leon | 1 | bay02 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| leon | 2 | bay03 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| leon | 3 | bay04 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| leon | 4 | bay05 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| genfu | 0 | gen00 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| genfu | 1 | gen01 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| genfu | 2 | gen02 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| genfu | 3 | gen03 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| christie | 0 | gok00 | LNK-3/2 | 成功 | obj=0, 形状頂点=1149, グループ=480 |
| christie | 1 | gok01 | LNK-3/2 | 成功 | obj=0, 形状頂点=1551, グループ=534 |
| christie | 2 | gok02 | LNK-3/2 | 成功 | obj=0, 形状頂点=1551, グループ=534 |
| christie | 3 | gok03 | LNK-3/2 | 成功 | obj=0, 形状頂点=614, グループ=239 |
| christie | 4 | gok04 | LNK-3/2 | 成功 | obj=0, 形状頂点=614, グループ=239 |
| hika | 0 | hik00 | LNK-3/2 | 成功 | obj=2, 形状頂点=1707, グループ=700 |
| hika | 1 | hik01 | LNK-3/2 | 成功 | obj=1, 形状頂点=3184, グループ=1445 |
| hika | 2 | hik02 | LNK-3/2 | 成功 | obj=1, 形状頂点=1707, グループ=700 |
| hika | 3 | hik03 | LNK-3/2 | 成功 | obj=1, 形状頂点=1495, グループ=623 |
| janlee | 0 | jan00 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| janlee | 1 | jan01 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| janlee | 2 | jan02 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| janlee | 3 | jan03 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| janlee | 4 | jan04 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| kasumi | 0 | kas00 | LNK-3/2 | 成功 | obj=1, 形状頂点=1425, グループ=581 |
| kasumi | 1 | kas01 | LNK-3/2 | 成功 | obj=1, 形状頂点=1498, グループ=610 |
| kasumi | 2 | kas02 | LNK-3/2 | 成功 | obj=1, 形状頂点=1425, グループ=581 |
| kasumi | 3 | kas03 | LNK-3/2 | 成功 | obj=1, 形状頂点=1425, グループ=581 |
| kasumi | 4 | kas04 | LNK-3/2 | 成功 | obj=1, 形状頂点=1498, グループ=610 |
| kasumi | 5 | kas05 | LNK-3/2 | 成功 | obj=1, 形状頂点=1498, グループ=610 |
| kasumi | 6 | kas06 | LNK-3/2 | 成功 | obj=1, 形状頂点=552, グループ=210 |
| kasumi | 7 | kas07 | LNK-3/2 | 成功 | obj=1, 形状頂点=552, グループ=210 |
| kasumi | 8 | kas08 | LNK-3/2 | 成功 | obj=1, 形状頂点=552, グループ=210 |
| kasumi | 11 | kas11 | LNK-3/2 | 成功 | obj=1, 形状頂点=1091, グループ=450 |
| kasumi | 12 | kas12 | LNK-3/2 | 成功 | obj=1, 形状頂点=1091, グループ=450 |
| kasumi | 13 | kas13 | LNK-3/2 | 成功 | obj=1, 形状頂点=1091, グループ=450 |
| kasumi | 14 | kas14 | LNK-3/2 | 成功 | obj=1, 形状頂点=1091, グループ=450 |
| kasumi | 15 | kas15 | LNK-3/2 | 成功 | obj=1, 形状頂点=1091, グループ=450 |
| kasumi | 16 | kas16 | LNK-3/2 | 成功 | obj=1, 形状頂点=1091, グループ=450 |
| hitomi | 2 | kor02 | LNK-3/2 | 成功 | obj=1, 形状頂点=1027, グループ=427 |
| hitomi | 4 | kor04 | LNK-3/2 | 成功 | obj=1, 形状頂点=971, グループ=410 |
| hitomi | 5 | kor05 | LNK-3/2 | 成功 | obj=1, 形状頂点=1594, グループ=588 |
| hitomi | 9 | kor09 | LNK-3/2 | 成功 | obj=1, 形状頂点=713, グループ=305 |
| hitomi | 10 | kor10 | LNK-3/2 | 成功 | obj=1, 形状頂点=1598, グループ=546 |
| hitomi | 11 | kor11 | LNK-3/2 | 成功 | obj=1, 形状頂点=950, グループ=384 |
| ein | 0 | kte00 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| ein | 1 | kte01 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| ein | 2 | kte02 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| leifan | 0 | lei00 | LNK-3/2 | 成功 | obj=0, 形状頂点=581, グループ=239 |
| leifan | 1 | lei01 | LNK-3/2 | 成功 | obj=0, 形状頂点=581, グループ=239 |
| leifan | 2 | lei02 | LNK-3/2 | 成功 | obj=0, 形状頂点=581, グループ=239 |
| leifan | 3 | lei03 | LNK-3/2 | 成功 | obj=0, 形状頂点=581, グループ=239 |
| leifan | 4 | lei04 | LNK-3/2 | 成功 | obj=0, 形状頂点=1040, グループ=411 |
| leifan | 5 | lei05 | LNK-3/2 | 成功 | obj=0, 形状頂点=704, グループ=295 |
| leifan | 6 | lei06 | LNK-3/2 | 成功 | obj=0, 形状頂点=1368, グループ=551 |
| hayate | 0 | nin00 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| hayate | 1 | nin01 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| hayate | 2 | nin02 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| hayate | 3 | nin03 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| ryu | 0 | ryu00 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| ryu | 1 | ryu01 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| ryu | 2 | ryu02 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| ryu | 3 | ryu03 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| bayman | 0 | sam00 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| bayman | 1 | sam01 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| bayman | 2 | sam02 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| bayman | 3 | sam03 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| brad | 0 | sui00 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| brad | 1 | sui01 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| brad | 2 | sui02 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| brad | 3 | sui03 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| brad | 4 | sui04 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| tina | 0 | tin00 | LNK-3/2 | 成功 | obj=1, 形状頂点=1602, グループ=653 |
| tina | 1 | tin01 | LNK-3/2 | 成功 | obj=1, 形状頂点=1405, グループ=598 |
| tina | 2 | tin02 | LNK-3/2 | 成功 | obj=1, 形状頂点=1405, グループ=598 |
| tina | 3 | tin03 | LNK-3/2 | 成功 | obj=0, 形状頂点=1797, グループ=755 |
| zack | 0 | zac00 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| zack | 1 | zac01 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| zack | 2 | zac02 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
| zack | 3 | zac03 | なし | 失敗 | レコードスロット空（offset=-1）→ struct.error（doa3_chest.py:55） |
## 未確認・推測

- 本調査は「構築（LNKパースと検証）が通るか」までで、構築後の weight/bake の数値が実ゲームと一致するかは対象外（kasumi等の一部モデルでは過去の検証で実機照合済みの記録が repo 側にあるが、全46件分ではない）。
- 失敗42件の「レコード無し」は、当該ISO（日本版3.1）の実データでの確認結果。他バージョンのディスクでは未確認。
