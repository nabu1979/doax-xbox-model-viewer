# DOA2 Ultimate・DOA3のディスク調査

CPU版ColabからDrive上の両ISOを読み取り専用で開き、ファイル長、先頭16バイト、XBE証明書とハッシュ、AFS索引を確認した。両方とも先頭16バイトはゼロだった。タイトルの識別には実行ファイルのSHA-256を使用した。

| ディスク | バイト数 | ゲーム本体 | タイトルID | SHA-256 |
| --- | ---: | --- | --- | --- |
| DOA2 Ultimate 米国・日本版 Disc 2 | 4,387,635,200 | `doa2.xbe` | `54430006` | `30d5bd3ff363afb72ea4d5058537013e284df0930f1921d345aeaf44af288a0c` |
| DOA3 日本版 3.1 | 4,553,310,208 | `default.xbe` | `54430001` | `469cb086048020d04fbc45b05fd5c470b479f06013d77d736c0ea11df5de85df` |

`python tools/inspect_title.py GAME.iso` は全ルートXBEと入れ子のAFSを列挙し、メンバーごとに名前・番号・ISO内の位置・長さを返す。DOA2UはルートにXBEが5個あり、すべて同じタイトルIDを持つ。[検査ツール](../../tools/inspect_title.py)

## かすみから確認した資産の対応

- DOA3の `loadfile.afs` は1,174項目。同名幹のXPR・CATが隣接する組は98組。かすみの衣装ID 0はXBEの `0x301640 + (0 × 25 + 5) × 10` の先頭2ワードからCAT #315、XPR #314を参照し、AFS名は `kas00.cat` と `kas00.xpr`。同じ人物のBINは #310、MOTは #311。衣装ID 2と3も同じ表から実在する組を参照した。かすみの選択用ID表は3、2、0の順で始まる。
- DOA2Uの `doa2/datahdd2.afs` には同名幹の隣接ペアが171組、`doa2/datadvd.afs` には122組ある。前者の #0 / #1 と後者の #24 / #25 はともに `kas00.xpr` / `kas00.cat`。それぞれ1,978,368バイトと769,484バイトで、両アーカイブ間でファイル全体のSHA-256も一致した。人物の `kasumi.bin` と `kasumi.mot` は別の `doa2/datahdd.afs` の #24 / #25。アーカイブに重複や特殊用途のモデルがあるため、これらの組数から選択可能な衣装数は求められない。
- DOA3の `kas00.xpr` にはXPR0・MDLヘッダー、72オブジェクト、87テクスチャ枠がある。先頭OBJの頂点宣言はDOAXリーダーが扱う形式と異なる。DOA2Uの同名XPRには先頭にXPR0マジックが現れず、同じリーダーではヘッダーを復元できない。両タイトルについて、骨格を適用した全身モデルとゲーム画面の三方向照合は未完了。

DOA2 Ultimateでは公開されているストーリー対戦相手の抽選表がヒトミ・バイマン・天狗を除外しているため、この表だけでは全人物を数えられない。DOA3ではディスク内の衣装枠と、セーブフォルダーを検索して追加する枠が別系統である。初期検証はISO収録分を対象とする。[DOA2 Ultimateの抽選表](https://github.com/NoRain211/doa2u-re/blob/main/recomp-runtime/story_roster.c)・[DOA3の衣装ロード](https://github.com/NoRain211/doa3-re/blob/main/docs/doa3-costumes.md)

各タイトルのXBEを識別して、最初の1人の本体・衣装・材質・骨格を選ぶ。正面・側面・背面と静止GLBを照合した後に人物・衣装を広げる。Androidでは設定で各ISOを登録し、登録したタイトルを通常画面で選ぶ。今回の試用版で表示できるタイトルはDOAX。
