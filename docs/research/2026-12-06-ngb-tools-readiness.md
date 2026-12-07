# ngb_tools 動作準備確認（2026-12-06 初版 / 同日更新: 許可取得後に実行確認済み）

対象: 先行プロジェクト `angeldev07/ninja-gaiden-black-port` の Python ツール群 `ngb_tools` を、この環境（Muse VM）で動かせるかの確認。

## 結論

- **本人の明示的な許可を取得し、Python 3.13 を導入のうえ、全 CLI モジュールの起動確認を実測で完了した。** `afs / xpr / kmd / gallery / stage / audio / xbe / checkpoint / hygiene / remote / release` の11モジュールすべてが `--help` で usage を表示し正常終了（exit 0、import エラーなし）。主要サブコマンド（`afs list`、`afs inventory`、`xpr export`、`kmd info`、`kmd export`、`gallery build`、`stage export`）の `--help` も同様に正常。
- **ゲームデータを使った実行はまだ未実施。** ISO の棚卸しは別調査が担当中。本作業では ISO に触れていない。

## repo

- clone 先: `ngb-port/`
- commit: `bef2010f4c60c7c80e4ece78d147cfe85248d88a`（2026-10-31 "Checkpoints: named game saves the loader loads on its own (#30)"、clone 時の出力で確認）
- 構成: 本体は Windows 向け C ポート（`port/`、MSVC 必須でこの環境では対象外）。Python ツールは `src/ngb_tools/`、ドキュメントは `docs/`、テストは `tests/`。
- 依存: `pyproject.toml` の `dependencies = []`。**標準ライブラリのみ**（dev 用に ruff / mypy のピン留めあり、実行には不要）。
- Python 要件の根拠: `pyproject.toml` の `requires-python = ">=3.13"`、README の "Python 3.13 for the tools and tests (standard library only)"、ruff `target-version = "py313"`、mypy `python_version = "3.13"`。

## Python 3.13 の導入（2026-12-06 実施、実測）

- uv を公式インストーラ（`https://astral.sh/uv/install.sh`）でユーザー領域へ導入。システム領域への変更なし。
  - 実測: `~/.local/bin/uv`、**uv 0.13.13 (x86_64-unknown-linux-gnu)**
- `uv python install 3.13` で CPython をユーザー領域へ導入。
  - 実測: **Python 3.13.18**、実体は `uv管理下のPython 3.13.18`
  - 注意: `~/.local/bin` は PATH に入っていない。使うときは上記の絶対パスか `uv python find 3.13` で解決する。

## ツール一覧（`docs/tools/tools.md` とソース構成より）

実行形式（repo ルートから、未インストール時）: `PYTHONPATH=src python -P -s -m ngb_tools.<tool> …`
（インストール時は `python -I -m ngb_tools.<tool> …`）

| モジュール | 用途 | 主なサブコマンド |
| --- | --- | --- |
| `ngb_tools.afs` | AFS コンテナの一覧・抽出・棚卸し（構造、不変条件、マジック、エントロピー） | `list` / `extract` / `inventory` |
| `ngb_tools.xpr` | XPR0 テクスチャ（単体、または KMD 内蔵分）を PNG へ書き出し。DXT1/3/5、P8、A8、ARGB、deswizzle 対応 | `list` / `export`（`--kmd` で KMD 内蔵 XPR0） |
| `ngb_tools.kmd` | KMD モデルを glTF 2.0 / GLB / OBJ へ書き出し。階層・マテリアル・テクスチャ付き。モーションのベイク（`--motions <bank.mtn/.mot>:<ids>`）と武器アタッチ（`--attach`）対応 | `info` / `export` |
| `ngb_tools.gallery` | `chr_*` 全件の GLB 一括書き出し＋コンタクトシート生成 | `build`（`--game DIR` / `--only CHR` / `--out DIR`） |
| `ngb_tools.stage` | ステージ（ゾーン全パーツ）を glTF/GLB へ書き出し、当たり判定の付加も可 | `info` / `export` |
| `ngb_tools.audio` | ADX、Xbox ADPCM (.wva)、XWB を WAV へ変換。スペクトログラム分析 | `adx` / `wva` / `xwb` / `analyze` |
| `ngb_tools.xbe` | XBE 実行ファイルの解析（ヘッダ、証明書、セクション、カーネル import、文字列） | （ファイル引数＋ `--strings` / `--json` / `--md`） |
| `ngb_tools.checkpoint` | ゲームセーブの名前付きコピーと、ローダ単体実行用サンドボックス（ポート本体＝Windows 側と連携） | `saves` / `add` / `list` / `prepare` / `run` |
| `ngb_tools.hygiene` | ゲームデータが repo に混入するのを防ぐガード（フック・CI 用） | （`--staged` 等） |
| `ngb_tools.remote` | ローダ（`--remote` 起動中）へのコマンド送信。tools.md 未記載だったが `--help` で用途確定 | `status`、`"god on"`、`"input …"` 等を引数で渡す |
| `ngb_tools.release` | リリース用 CLI（`ngb-release`）。`--help` で起動確認 | `--tag` / `--dry-run` / `--build` / `--out` |

CLI ではない内部パッケージ（`__main__` なし、`-m` 実行不可が正常）: `ngb_tools.teamninja`、`ngb_tools.data`、`ngb_tools.port`。

前提ツール（外部）: ISO の展開には `extract-xiso`（XboxDev、v2.7.1 は Win64 版の記載。Linux 版の有無は未確認）。

出力先の規則: `extract` 系は repo 内への書き込みを拒否し、データ側（`NGB_DATA` 配下）へ書く設計。

## 動作確認結果（2026-12-06、Python 3.13.18 で実測）

実行コマンド形式: repo ルートで `PYTHONPATH=src <python3.13> -P -s -m ngb_tools.<module> --help`

| 項目 | 結果 |
| --- | --- |
| clone | 成功（commit は上記） |
| 構成・ドキュメント確認 | 完了 |
| Python 3.13 導入 | 成功（uv 0.13.13 経由、**Python 3.13.18**、ユーザー領域のみ） |
| モジュール起動（`--help`） | **11モジュール全て成功**: afs / xpr / kmd / gallery / stage / audio / xbe / checkpoint / hygiene / remote / release。いずれも usage を表示し exit 0、import エラーなし |
| サブコマンド起動（`--help`） | 成功: `afs list`、`afs inventory`、`xpr export`、`kmd info`、`kmd export`、`gallery build`、`stage export` |
| ゲームデータを使った実行 | 未実施（ISO の棚卸しは別調査が担当。本作業では ISO に触れていない） |

## ブロッカー

1. ~~セキュリティチェックによる実行禁止~~ → **解消**（2026-12-06、本人の明示的な許可を取得）。
2. ~~Python 3.13 がない~~ → **解消**（uv 経由で 3.13.18 を導入、上記の通り）。
3. **extract-xiso の Linux 対応が未確認（残る留保）**
   tools.md の記載は Win64 版のみ。ISO 展開が要る段階で、Linux 版バイナリの有無か代替（既存の XDVDFS 読み取り手段）を確認する。今回の範囲では未着手。

## 次にやること

1. ISO 側の棚卸し結果（別調査）と突き合わせ、対象5人分の `chr_*` に対して `afs list` → `kmd info` の順で実データ確認へ進む。
2. ISO 展開手段（extract-xiso の Linux 版または代替）をその段階で確定する。
