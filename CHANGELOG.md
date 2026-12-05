# 変更履歴

**[0.4.23-preview APKをダウンロード（arm64・29.7 MB）](https://drive.google.com/file/d/1BGsECA3F0RtGQ8TBi1GwL8S1PI7eP0Cf/view?usp=drivesdk)**

3作品のモデルキャッシュと番号順の衣装・モーション選択を収録しました。DOA2UとDOA3は初期表示でモーション000の先頭に立ちます。両作のスカートの表地・裏地を修正し、DOA2Uのヒトミ03にも対応しました。前版と同じ署名のversionCode 29です。[衣装別の確認結果](docs/research/2026-12-04-doa3-skirt-lining.md)・[ビルドしたソース](https://github.com/nabu1979/doax-xbox-model-viewer/commit/23ead3bc8ce45d6fe0e50e9c10814e18c055fd97)

APKのSHA-256は `67527117cd9200af3dbad3fe190fc1232a3e27e5c778e3be051706683e90b956` です。

**[0.4.22-preview APKをダウンロード（arm64・29.7 MB）](https://drive.google.com/file/d/1JGEpd3cVXOuDTZKsvliqDe_piqFUCIJ5/view?usp=drivesdk)**

DOAXでは独立した衣装の揺れが設定された着用者と水着の全1,488通りに対応します。DOA2Uのかすみ8衣装とあやね11の布を収録し、影をオンにしても再生・保存できます。前版と同じ署名のversionCode 28です。[衣装の検証記録](docs/research/2026-12-03-fighting-wardrobes.md#doa2uのかすみあやねの布9モデル)・[ビルドしたソース](https://github.com/nabu1979/doax-xbox-model-viewer/commit/20ee58b0fcf0a44ef9195214c85a2077bb0c6040)

APKのSHA-256は `198ad13c24d617b8c2a332e150d5eaeeed2d515f0dfe24184c6ba4bdeec18dae` です。

**[0.4.21-preview APKをダウンロード（arm64・29.6 MB）](https://drive.google.com/file/d/1gbmaLS_5RcXeDqGmbrEh-Uw9rcS71vLT/view?usp=drivesdk)**

DOAXは通常頭部の髪・リボン91本と、着用者×水着908通りの独立した衣装の揺れを収録しています。DOA2Uでは胸の揺れを専用形状のある187モデルすべてに反映しました。前版と同じ署名のversionCode 27です。[衣装の検証記録](docs/research/2026-12-04-0845-physics.md)・[ビルドしたソース](https://github.com/nabu1979/doax-xbox-model-viewer/commit/6f7969db194e41b2c9ef7bf9fc0859e7b3a36add)

APKのSHA-256は `69525ec83444c961192e1d1732751232d94356f1b99bdd7f7c03f6751930a9b0` です。

**[0.4.20-preview APKをダウンロード（arm64・29.6 MB）](https://drive.google.com/file/d/1YFFRBLzB8jUZjs5y60Ah7_-PrhESHU5s/view?usp=drivesdk)**

DOA3のレイファン衣装03とティナ衣装03に胸の揺れを追加しました。日本版3.1で専用の形状データがある全46モデルに対応しています。2着の再生・逆シーク・テクスチャ付き停止GLBを原作と照合しました。[検証結果](docs/research/2026-12-04-fighting-chest.md)・[ビルドしたコミット](https://github.com/nabu1979/doax-xbox-model-viewer/commit/2602b121759c4f5e0e33fc5b0af80f6caf54ac90)

APKのSHA-256は `285855eed4be124c8a1f40ad2806d35cb0df8c9929f2931317d9024c09b308a1` です。

**[0.4.19-preview APKをダウンロード（arm64・29.8 MB）](https://drive.google.com/file/d/1gD7x4AGCBiv02diwvfqCEBTJ8Mvb1fSt/view?usp=drivesdk)**

DOAXの髪と水着の結びひも、DOA2U・DOA3の胸の揺れの対応を追加しました。DOA3はあやね2着とレイファン4着で、スカートの表地と裏地を正しく描き分けます。[揺れ・髪・水着の検証結果](docs/research/2026-12-04-0845-physics.md)・[スカートの修正](docs/research/2026-12-04-doa3-skirt-lining.md)・[ビルドのソース](https://github.com/nabu1979/doax-xbox-model-viewer/commit/67253f564170efb36caa3b9d60a27eadd2bb715d)

APKのSHA-256は `2b86d6f6f668572cd7ddb22ffae7c389d74f88726f8931d191da56a015678719` です。

**[0.4.18-preview APKをダウンロード（arm64・29.6 MB）](https://drive.google.com/file/d/12zbszSxPH95mLcvrkhBaMXKdsLpdQa-V/view?usp=drivesdk)**

3作品共通の専用再生エンジンを搭載しました。モーションを初めて選ぶと端末内で髪・衣装を含む姿勢を準備し、再生中はAndroidからFilamentへ直接渡します。DOA3のかすみは5着それぞれで3種類の髪型を選べます。胸の揺れと停止GLBを検証したDOA2Uの94モデル・DOA3の22モデルを含みます。[再生・保存の検証結果](docs/research/2026-12-04-motion-engine.md)・[衣装と髪型の対応](docs/research/2026-12-03-fighting-wardrobes.md#doa3日本版31の衣装と髪型)

**[0.4.17-preview APKをダウンロード（arm64・29.8 MB）](https://drive.google.com/file/d/1yVQjwSiVIxoJkJUL4Pq5F5s5PqFVyTvO/view)**

DOA2Uは272枚、DOA3は173枚の布で原作の動きを再現します。DOA3のかすみ9着とヒトミ09ではスカートと太ももの接触も補正します。両作品のティナの初期衣装は、左右の腕に付いた計18本の装飾が動き、停止した姿勢でGLBに残ります。エレナはDOA2Uの全13モデルとDOA3の全4着で髪が動きます。[衣装別の対応範囲・検証結果・APKのSHA-256](docs/research/2026-12-04-android-preview.md)

**[0.4.16-preview APKをダウンロード（arm64・29.5 MB）](https://drive.google.com/file/d/1jDbQxq5Dm5EVdFmvosw17QFaWG_7H9B4/view?usp=drivesdk)**

初期表示は3作品の全対応キャラクターで立ち姿になりました。対戦2作品はDOA2Uの個人モーション3,979本、DOA3の5,322本を選べます。ランチャーはDOAXのボールAの三角形を描いたワイヤーフレームです。[人物別の初期姿勢](docs/research/2026-12-03-fighter-standing-poses.md)・[アイコンの原データと作り方](docs/research/2026-12-03-launcher-ball.md)

**[0.4.15-preview APKをダウンロード（arm64・29.3 MB）](https://drive.google.com/file/d/1l28cRXYnELf18WbPyKN72U8altg9xFhl/view?usp=drivesdk)**

0.4.15-previewではDOA2Uのかすみを76着から選べます。衣装31では腕と髪の接触を含む姿勢を再生でき、停止したフレームをテクスチャ付きGLBに保存できます。[追加衣装とAndroidでの検証](docs/research/2026-12-03-fighting-wardrobes.md#かすみの追加33着と衣装39)

**[試用版APK 0.4.0をダウンロード（arm64・約29 MB）](https://drive.google.com/file/d/1Mwhd4ppJ589c8-EEGLUUK9TLdeQI5--e/view?usp=drivesdk)**

**0.4.14-preview（arm64）**　DOA3日本版のかすみで初期衣装と衣装01を選べます。停止したフレームと視点を保ったまま着替え、どちらの全身もテクスチャ付きGLBで保存できます。[2着の関節とAndroidでの検証結果](docs/research/2026-12-03-doa3-kasumi-costumes.md)

**0.4.13-preview（arm64）**　DOA2 Ultimate Disc 2のかすみも、初期衣装を全身で表示・保存できます。5本のモーション全272フレームで原作の腕・脚の位置を照合しました。[全身の組み立てと照合結果](docs/research/2026-12-02-doa2u-kasumi-body.md)

**0.4.12-preview（arm64）**　DOA2 Ultimate Disc 2とDOA3日本版3.1を追加しました。かすみの初期衣装で、DOA2Uは上半身、DOA3は全身を表示できます。5本のモーションからフレームを選び、髪の揺れも含めた静止GLBを保存できます。[対応範囲とAndroidでの確認](docs/research/2026-12-02-fighting-android.md)

**0.4.11-preview（arm64）**　ヒトミのKiwi、ティナのDolphinなど55通りで結びひもの揺れを追加しました。対象の水着35着は全8人で、揺れが再生中の表示と停止姿勢のGLBに反映されます。[対応衣装と検証結果](docs/research/2026-12-02-doax-wardrobe-ties.md)

**0.4.10-preview（arm64）**　Albireoなど20着で、着用者に応じた結びひもを復元しました。新たに129通りの組み合わせで揺れと停止フレームのGLB保存に対応します。[衣装と着用者の対応表](docs/research/2026-12-02-doax-wardrobe-ties.md)

**0.4.9-preview（arm64）**　8人全員でSiriusなど9着の首と背中の結びひもを復元し、DhenebとArcturusの揺れにも対応しました。12着の揺れを表示・静止GLBの両方に反映します。[対応衣装と照合結果](docs/research/2026-12-02-sirius-attachments.md)

**[0.4.8-preview（arm64・約29 MB）をダウンロード](https://drive.google.com/file/d/1Ih2GY22yDgkNkt5PVg1Hb7Zqk4nEYeVg/view)**　衣装を変更しても視点とフレームを保持します。下のメニューは操作を終えて4秒でフェードアウトし、画面に触れると戻ります。8人全員のSpicaで、水着パーツの揺れを表示と停止フレームのGLBに反映します。

**[0.4.7-preview（arm64・約29 MB）をダウンロード](https://drive.google.com/file/d/1Xf1VBnAzHIZdkJOwEaRho8iwiQGHRwBC/view)**　1本指で回転、2本指でピンチとパンができ、指を離すと滑らかに減速します。エレナのポニーテールとリボンの揺れ、身体との接触を表示と静止GLBに反映します。

**[0.4.6-preview（arm64・約29 MB）をダウンロード](https://drive.google.com/file/d/1Jm1ek7RYshi56IH3sTRqlyxjzplQDB6T/view)**　8人の自動瞬きに対応しました。モーションの再生中・一時停止中ともにまぶたが動き、静止GLBに保存ボタンを押したときの目の形が残ります。

**[0.4.5-preview（arm64・約29 MB）をダウンロード](https://drive.google.com/file/d/1d37KLm16pd0X63IlC87YQe-2NWv3jSj0/view)**　DOAXの身体と水着に胸の揺れを反映します。再生、一時停止、シーク、着替え、静止GLB保存で同じフレームの揺れを再現できます。

**[0.4.4-preview（arm64・約29 MB）をダウンロード](https://drive.google.com/file/d/1sCL5MudU87o99vVJhmtOlzAz0iI27SSy/view)**　衣装とモーションの選択画面で、各行の☆を押すとお気に入りに登録できます。★を押すと解除します。「お気に入りのみ」と検索を併用できます。登録はキャラクターごとに端末内に保存します。

**[0.4.3-preview（arm64・約29 MB）をダウンロード](https://drive.google.com/file/d/1-Sy22JKCW9q99SsQFtkHGtOgxSa3rLMr/view?usp=drivesdk)**　自動回転はモデルを上から見て時計回りです。[背景3種と床4状態の比較画像](https://drive.google.com/file/d/1B1b7YdUrIkXPwe35SW12DNrlDctzH_BE/view?usp=drivesdk)

[0.4.1-preview（arm64）を試す](https://drive.google.com/file/d/119MPawjYTif1HvVgQaYFqYPfvZUmvMsf/view)　この開発版はDOAXの肌色とワイヤーフレーム表示を修正し、再生設定を追加しています。[ヒトミの修正前後の比較画像](https://drive.google.com/file/d/1YL1VS6ijkcbZ5Tv56DO3QODm6IptBdEx/view)
