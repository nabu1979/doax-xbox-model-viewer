# DOA2 Ultimate・DOA3のディスク調査

今回の対象はDOA2 Ultimateの米国・日本版Disc 2（4,387,635,200バイト）とDOA3日本版（4,553,310,208バイト）。名前とサイズはDriveのファイル情報で確認した。両タイトルのXBEハッシュ、内部の衣装数、描画は元ディスクでの確認待ち。

`python tools/inspect_title.py GAME.iso` でXDVDFSのルート・サブディレクトリと `default.xbe` を範囲読みする。結果にはゲームパーティション開始位置、XBE証明書のタイトルID・名前・リージョン・版、実行ファイルのSHA-256、各ファイルの位置と長さを含む。DOAX実データのXBEではタイトルID `54430007` と既知のSHA-256を確認した。[検査ツール](../../tools/inspect_title.py)

DOA2 Ultimateでは公開されているストーリー対戦相手の抽選表がヒトミ・バイマン・天狗を除外しているため、この表だけでは全人物を数えられない。DOA3ではディスク内の衣装枠と、セーブフォルダーを検索して追加する枠が別系統である。初期検証はISO収録分を対象とする。[DOA2 Ultimateの抽選表](https://github.com/NoRain211/doa2u-re/blob/main/recomp-runtime/story_roster.c)・[DOA3の衣装ロード](https://github.com/NoRain211/doa3-re/blob/main/docs/doa3-costumes.md)

各タイトルのXBEを識別して、最初の1人の本体・衣装・材質・骨格を選ぶ。正面・側面・背面と静止GLBを照合した後に人物・衣装を広げる。Androidでは設定で各ISOを登録し、登録したタイトルを通常画面で選ぶ。今回の試用版で表示できるタイトルはDOAX。
