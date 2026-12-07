> Provenance: web research conducted 2026-12-06. Claims below retain the source report's VERIFIED / INFERRED / UNVERIFIED distinctions and were later checked against the USA disc where noted in the inventory report.

# Ninja Gaiden Black (2005, Xbox, Team Ninja) — File Formats & Model Extraction

## Summary

**The breakthrough source is a 2026 open-source project, `angeldev07/ninja-gaiden-black-port`, whose `docs/` vault and Python `ngb_tools` package document — and actually export — Ninja Gaiden Black (NGB) models, textures and animations.** It labels its own claims VERIFIED / INFERRED / UNVERIFIED, and this report preserves that distinction. Verified live in the research browser on 2026-12-06.

Headline answers:

- Models/textures/animations are **not** in loose `.bin`/`.dat` files. Almost everything is in **206 CRI AFS archives** on the disc. Character models are **`.kmd` (KMD chunk)** files inside per-character **`chr_*.afs`** archives (62 of them); each KMD **embeds a standard Xbox `XPR0` Packed Resource** holding its textures + vertex/index buffers. Animations are **`.mtn`/`.mot`** files (`chr_dat` chunk) — mostly in the global **`cmn.afs`**, not in the character archives.
- There is **no general compression or encryption** on the AFS/KMD data (entropy analysis; only media codecs: DXT textures, ADPCM audio).
- **No Noesis plugin for Xbox NGB was found.** The working, documented extractor today is `ngb_tools` (AFS → KMD → glTF/GLB/OBJ + PNG textures, with hierarchy, skin option and baked `.mtn`/`.mot` motions). Older generic tools (AFS Explorer, extract-xiso, Game Extractor) only get you to/into the AFS layer.
- Relation to DOA3/DOA2U: **same family, different model packaging.** All three use CRI AFS archives and motion files called `.mot`; DOA3/DOA2U models are a **`.xpr` + `.cat` costume pair** (the DOA `.xpr` documented by XeNTaX is a Team Ninja "MDL"-header bundle, *not* a bare Microsoft XPR0), whereas NGB uses KMD chunks that *contain* a true XPR0. Do not expect Greed Xplorer / DOA tools to open NGB KMDs, or vice versa.
- Character files confirmed: **Ryu = `chr_ryu.afs` → `ryu.kmd` + `r_ryu.kmd`, plus 7 outfit archives `chr_ryua.afs`–`chr_ryug.afs`; Ayane = `chr_ayane.afs` → `aya_a`; Rachel = `chr_rei.afs` (codename `rei`); Gamov is recognised in the export gallery as "Gamof" but its container name is not published in the docs I could read. Kureha, Muramasa, Joseph and Hayate have no documented `chr_*` file — see §5 for why that is plausibly correct for at least Muramasa/Hayate.**

Engine note: the project's XBE analysis calls NGB's engine **"Kunai"** (MSVC 13.10, XDK 5849, D3D8) — https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/index.md (index, read 2026-12-06)

---

## Findings

### 1. Disc files / containers containing models, textures, animations

Source for this whole section (PAL disc, project's own counts, tagged VERIFIED): https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/reverse-engineering/ngb-disc.md and https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/afs.md (both verified live, 2026-12-06)

**Disc image / layout (PAL examined; NTSC-U is title ID 5443000D):**
- Redump image 7,825,162,240 bytes, XGD2, game partition at `0x18300000`; extracted with XboxDev `extract-xiso` → **249 files, ~6.34 GB**.
- By type: `.sfd` ×26 (4.53 GB, CRI Sofdec movies, `movie/`), **`.afs` ×206 (1,686,644,736 bytes)**, `.xbe` ×5 (`default.xbe` main game 4,743,168 bytes; `NinjaTrilogy.xbe`, `NinjaTomoe.xbe`, `update.xbe`, `dashupdate.xbe`), `.ttf` ×2 in `Media\`, `.aix` ×1 (`movie\ninja.aix`), **`.xpr` ×3 standalone** (`font.xpr`, `dlcustom.xpr`, `Fonts\kfont.xpr` — 1,929,216 bytes total), `Media\Wave.xwb` + `Sound.xsb`, `.bin` ×2 (`dsstdfx.bin`, `load_img.bin` — the latter holds the outfit file table, see §5).

**The AFS layer — where the assets actually are:**
- "Almost all NGB assets are in 206 `.afs` files." Groups (meaning INFERRED by the project, names/counts VERIFIED):
  - **Globals:** `bgm.afs` (445 MB, 95 ADX music), `spr.afs` (158 MB, sprites/UI), `sse.afs` (58 MB, 317 ADX voices), **`cmn.afs` (50 MB, 353 entries — weapons, motion banks, common data)**, `demo.afs`, `debug.afs` (39 entries, dev/test leftovers incl. boss-viewer scripts), `live00.afs`.
  - **Characters: 62 × `chr_*.afs`** — e.g. `chr_ryu`, `chr_ryua`–`chr_ryug`, `chr_ayane`, `chr_rei`, `chr_doku`, `chr_murai`, `chr_kotei`, `chr_dino`, `chr_dragn`, `chr_tank`.
  - **Stages:** 17 zone prefixes (`boff, cave, chrch, hell, hori, makai, pyrmd, rail, ssato, stdim, suiro, tln_a, tln_b, tomb, tower, yasik, zppln`), each as `<zone>_NN.afs` + `<zone>_cmn.afs`.
  - **Cutscenes:** 12 × `rtm_*.afs` (real-time cutscene resources per zone).
- **AFS format (CRI Middleware, public format):** magic `AFS\0` at 0x00; u32 entry count at 0x04; TOC of N×(u32 offset, u32 size) at 0x08; pointer to attribute table after TOC; data contiguous, **aligned to 0x800**; attribute table = N×0x30 bytes (name[32] ASCII NUL-padded, 6×u16 date fields, trailing u32). All 206 NGB files have name tables — **all 3,766 entries are named** (max 23 chars). No nested AFS. NGB quirk: the attribute trailing u32 is *not* the entry size (it mirrors the header read as u32 array) — repackers must reproduce it.
- **What the 3,766 entries are (magic histogram, VERIFIED):**

  | Entry type | Count | Size | Example | Contents |
  |---|---|---|---|---|
  | `KMD` chunk | 724 | 751.8 MiB | `boff_01.afs#0 boff_01.kmd` | **models & scenes** |
  | `XPR0` | 689 | 163.7 MiB | `cmn.afs#253 menu.spr` | sprites/UI packed resources |
  | `chr_dat` chunk | 328 | 116.7 MiB | `boff_cmn.afs#3 eryun.mtn` | **animation banks (`.mtn`)** |
  | `itm_dat2` chunk | 600 | 1.4 MiB | `bf_hpole.sob` | object/item placement (`.sob`, `.itm`) |
  | `chr_dat2` chunk | 72 | 1.5 MiB | `chr_army.afs#13 army.chr` | character parameters (`.chr`) |
  | `rtm_dat` chunk | 140 | 1.5 MiB | `chijo_00.rtm` | real-time cutscene sequences |
  | `stry_dat` chunk | 326 | 35.5 MiB | `s_boff01.sty` | bytecode scripts |
  | `.wva` | 326 | 43.3 MiB | `bf_wfall.wva` | SFX banks (Xbox ADPCM) |
  | `ADX` | 412 | 480.1 MiB | `0611_bgm.adx` | music/voices |

  So: **models = `.kmd` inside `chr_*.afs` (characters) / zone AFS (stages); textures = the XPR0 slot inside each KMD (plus standalone `.spr`/`.xpr` for UI); animations = `.mtn`/`.mot` inside `cmn.afs` and stage-common AFS.**

### 2. Model, texture and animation format details

Common Team Ninja chunk header — https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/chunk-teamninja.md (verified live, 2026-12-06):
- `0x00` char[12] NUL-padded ASCII tag (`KMD`, `chr_dat`, `itm_dat2`, `stry_dat`, `rtm_dat`, `chr_dat2`, `MESSTR`, `JPFONT`, `STG_ETC`); `0x0C` u32 chunk size (does *not* bound KMD slots); `0x10` u32 n_slots; `0x14` u32 n_used; `0x18` u32 table_pos (`0x20` generally, **`0x80` in KMD**); `0x1C` u32 header size `0x20`; at table_pos: u32[n_slots] subchunk offsets relative to chunk (0 = empty). Regularity checked on 2,198/2,198 tagged entries (INFERRED header, VERIFIED on `ryu.kmd`).

**Model — KMD** — https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/kmd.md (verified live, 2026-12-06; status "draft", slots INFERRED from all 724 KMDs):
- Fixed slots: **0 `OBJINFO`** (one record per mesh/object, all 724), **1 `XPR0`** (textures + VBs + IBs, all 724), 2 `HIERARC` (bone/node hierarchy, 239), 3 `HITMDL` (collision, 375), 4 `TEXANM` (216), 5 `MORPH` (morph targets, 49), 6 `ACSSRI` (accessories, 36), 7 `MISCDATA` (153), 8 `OBJHIT` (hitboxes, 111), 9 `EFFSCR` (55). Name at `0x58`, 8 floats at `0x60` (INFERRED bounding box).
- Worked example `ryu.kmd` (`chr_ryu.afs#0`, 1,018,944 bytes): 59 objects = 59 OBJINFO / 59 VB / 59 IB / 1 pushbuffer / 60 USERDATA; XPR0 at `0x3000`, size `0xDC000`, header `0x6590`; HIERARC 59 slots (57 used), MORPH, ACSSRI, MISCDATA, OBJHIT with 11 hitboxes.
- Geometry (VERIFIED on ryu + r_ryu): object *k* ↔ OBJINFO *k* ↔ HIERARC node *k* ↔ USERDATA *k+1* ↔ *k*-th VB/IB in the XPR0. Mesh descriptor (USERDATA *k+1* payload): 0x28-byte header (`+8` D3D FVF, `+0x14` vertex count, `+0x18` stride, `+0x24` index count), then per-submesh 0x60-byte records (+0x50 D3DMATERIAL8 if flagged) with texture stages of 0x40 bytes (texture index + render states); index source at `+0x10` (2 = IB, 0 = pushbuffer).
- Vertex formats: FVF `0x112` (XYZ|NORMAL|TEX1, stride 32: pos/normal f32×3, uv f32×2); **`0x116` (XYZB1|NORMAL|TEX1, stride 36 — adds one f32 skin weight; the skinned pieces)**; `0x042` (XYZ|DIFFUSE, stride 16, shadows); `0x142` and others occur in other characters, covered by the generic FVF decoder. Indices: **u16 triangle strips**, degenerate-joined, alternating winding. Some geometry (Ryu's head/face) is drawn from the **NV2A pushbuffer** inside the XPR0 instead of the IB.
- Skeleton/skinning: HIERARC header root at `+0x28`; entries `u16 self, parent (0xFFFF = root), n_children, subtree_size, children[]`. **Nodes are the objects themselves.** TRS lives in OBJINFO (`+0x30` T, `+0x40` R, `+0x50` S). **Vertices are stored in their bone's local space**, so the hierarchy must be applied to assemble the model. Skinned (XYZB*) pieces hang off their parent bone and ignore their own translation. Ryu's skeleton: hip(2)→chest(0)→head(1); shoulders 8/14→elbows 4/10→hands 5/11; thighs 6/12→knees 7/13→feet 3/9; T-pose, 1.78 m. Object groups (OBJINFO `+0xC`): 1 = detail body, 4 = skinned joints, 5 = low LOD, 2 = shadow (INFERRED), 3 = effect (INFERRED). **Open items: exact skin-weight semantics and non-zero rotation order are still "Pending" in the doc** — the exporter has a `--skin` mode, but treat weight fidelity as work-in-progress.
- Multipart variant: some characters/stages use a descriptor starting with `u32 n_parts`, each part with its own VB/IB; the tool concatenates parts into one object. With it, **59 of 60 main character KMDs export** (only `unagi` fails, HIERARC variant).

**Texture — XPR0** — https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/xpr0.md (verified live, 2026-12-06) and https://xboxdevwiki.net/XPR (index, read 2026-12-06):
- XPR = **Xbox Packed Resource, the standard Microsoft XDK format** (magic `XPR0` / 0x30525058), packing textures, palettes, vertex buffers, index buffers and pushbuffers. In NGB it appears standalone (689 AFS entries, mostly `.spr`), as `Media\*.xpr`, and inside every KMD.
- Header: `0x00` magic `XPR0`; `0x04` u32 total size; `0x08` u32 header_size (GPU data starts there; *not* necessarily 0x800-aligned — ryu: `0x6590`, contradicting xboxdevwiki's "always 2048"); resource headers follow until `0xFFFFFFFF`; each resource's Data offset is relative to header_size. Resource `Common` values: texture `0x00040001` (20-byte header), palette `0x00830001`, vertex buffer `0x00800001`, index buffer `0x00010001`, pushbuffer (24-byte header in NGB, not Cxbx's 20), USERDATA exactly `0x80000000`. Texture Format field packs dimensions, D3DFORMAT (bits 8–15), mip count, log2 U/V.
- Pixel formats seen (VERIFIED by export): **DXT1/BC1 `0x0C`** (14 of ryu's textures), **DXT4/5 / BC3 `0x0F`** (5 of ryu's, alpha effects), DXT2/3 `0x0E`, P8 `0x0B` (palettised, menu), A4R4G4B4 `0x04` (fonts), A8 `0x19`, V8U8 `0x28` and L6V5U5 `0x27`/`0x37` (signed bump/normal maps). **DXT data is NOT swizzled** (linear 4×4 blocks — confirmed against xemu and by eye); uncompressed formats **are Morton-swizzled** and must be deswizzled. Ryu's 19 textures are all 1-mip, 16×16 to 256×512.
- **Compression/encryption overall:** AFS entropy analysis — no zlib/gzip signatures, only 2/3,766 entries in the high-entropy band, no type mostly high-entropy → **no general-purpose compression or encryption hiding the formats** (INFERRED for full entries; codecs are per-medium: DXT, ADPCM). The one encrypted thing found is unrelated to models: save/system data `TDATA/5443000d/system.dat` (0x550 bytes, XcSHA-signed, encrypted).

**Animation — MTN/MOT** — https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/mtn.md (verified live, 2026-12-06; status "current"):
- `.mtn` = a `chr_dat` chunk with 3 slots (0 = bank; 1, 2 uninterpreted). `.mot` = slot 0's body alone, no chunk header.
- Bank layout: id table of u32 offsets (0-terminated); many ids alias a 4-frame filler. **`ryu.mtn` is `cmn.afs#22`: 1,890 ids, 258 distinct motions.** Ryu's weapon banks are `cmn.afs#6–21` (`rm_*`, `rs_*`, `rn_*.mot`; `rm_kt.mot` katana bank has 167 motions).
- Motion: u32 header of per-track offsets (0-terminated); track data sits *before* its header. **Always 44 tracks**, all same duration (0 discrepancies in 425 motions). Keys: u16 control (bits 0–1 type: 1 = value, 2 = +1 tangent, 3 = +2 tangents, 0 = end; bits 2–11 frames to next key; bits 12–15 high bits of a **signed 20-bit value**), then low u16 value + s16 tangents. 97% are type-1 keys at 1-frame spacing — animation is essentially **pre-sampled at (assumed) 60 fps**. Units **1e-4 m and 1e-4 rad**; linear interp for type 1, Hermite for 2/3 (INFERRED).
- **Track semantics (44 = 3 + 9 + 4×8, VERIFIED visually):** tracks 0–2 root/hip position; 3–11 Euler angles of hip, chest, head; 12–43 = 4 limbs × 8 = **IK target position (xyz), hand/foot Euler, and two parameters (H = elbow/knee pole; G undeciphered)**. I.e. **NGB does not store per-bone joint angles for limbs — it stores IK targets, and the engine (and now `ngb_tools.kmd.rig`) solves 2-bone IK per frame** after deducing the humanoid skeleton from HIERARC. Identified Ryu motions: id 1 idle/guard, 3 walk, 90 run, 36 forward jump; `rm_kt` 141 katana guard, 151 spinning slash.
- Weapons are separate KMD models attached via `.itm` tables — https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/weapons.md (verified live, 2026-12-06): each weapon in `cmn.afs` is a `<name>.kmd` + `<name>.itm` pair (Dragon Sword `katana` #70 / `.itm` #192, upgrades `kata2`/`kata3`; nunchaku `nchak`, flail `flail`, Lunar `rod`, War Hammer `hammer`, Dabilahro `zanba`, Kitetsu `yoto`, Unlabored Flawlessness `boku`, sheath `sheath`). `.itm` slot 1 = 0x20-byte attachment records {state/variant, bone object-index, position, Euler rotation}; bones used: 11 right hand, 5 left hand, 0 chest, 2 hip; state 1 = stowed, 2/3 = in hand.

### 3. Relation to Dead or Alive 3 / Dead or Alive 2 Ultimate

**Shared (documented):**
- **Developer/engine lineage:** Team Ninja; contemporary reviews already noted "Ninja Gaiden uses the same engine [as Dead or Alive 3]" — https://exigentduality.com/SAReviewWharf/display.php?game=Ninja Gaiden&platform=Xbox (index). NGB's own engine is called "Kunai" in its XBE per the port project. Treat "same engine" as lineage, not file-format identity.
- **CRI AFS archives in all three.** DOA3's assets are in `loadfile.afs`; DOA2U's in `datahdd.afs` and `datahdd2.afs` (one source spells the second `datahhd2.afs`) — FreeStepDodge tutorial: https://www.freestepdodge.com/threads/dead-or-alive-3-custom-skins-costumes-thread.4698/page-2 (index, read 2026-12-06).
- **`.mot` motion files in both.** In DOA3, a character in `loadfile.afs` is `<name>.bin` (character/moveset data) + `<name>.mot` (plus `m_<name>.mot`, `c_<name>.mot`) — https://www.FreeStepDodge.com/threads/doa3-modding.8912/page-2 (index). In NGB, `.mot` is the raw body of a `.mtn` bank. Same extension/concept, but NGB's bank structure (44 IK tracks, 20-bit keys) is documented on its own terms; **no source I found asserts the DOA3 `.mot` internals are identical — do not assume byte compatibility.**
- **XPR name, different thing (key distinction):**
  - NGB: textures/geometry buffers live in a **true Microsoft XPR0** (magic `XPR0`, XDK resource headers) *embedded in* the KMD — §2.
  - DOA3/DOA2U: the model itself is a file pair **`<costume>.xpr` + `<costume>.cat`** (e.g. `kas00.xpr`, `tng04.xpr`/`.cat`, `kas10.cat`, `chi.cat`). The XeNTaX/Watto spec for the DOA `.xpr` describes an *archive* format, little-endian, **compression: none, encryption: none**, whose header contains the ASCII **`MDL`** at offset +20, a file count and two directories of file offsets — i.e. a Team Ninja model bundle, not a bare XPR0: https://wiki.xentax.spektr.name:443/index.php?title=Dead_Or_Alive&diff=41684&oldid=41683 and https://www.watto.org/specs.html?specs=Archive_XPR_MDL (index). You need **both** `.xpr` and `.cat` to use a DOA model in-game (FreeStepDodge, above). NGB has no `.cat` files at all in its inventory.
  - So the honest summary: **both games draw on the Xbox XPR ecosystem and the XPR name, but DOA's costume `.xpr` and NGB's KMD-embedded `XPR0` are different containers.** A DOA XPR viewer will not open a KMD.
- **Skeletons differ even within DOA:** DOA3 skeletons are stored *in `default.xbe`* (not in the model files), and the DOA3-modding thread warns that archived `.doa3` skeleton files "are converted to the doax-doa2u format of skeletons" — i.e. DOA3 ≠ DOAX/DOA2U skeleton format (FreeStepDodge DOA3 modding, above). In NGB, by contrast, the hierarchy is *in the KMD* (HIERARC) with TRS in OBJINFO. **Model/animation structures are therefore not interchangeable between NGB and DOA3/DOA2U**, despite the shared AFS + `.mot` + XPR heritage.
- **Hairstyles:** DOA2U keeps alternate-hairstyle models as extra files in `datahdd.afs`, and costumes in `datahdd2.afs` (FreeStepDodge p3: https://www.freestepdodge.com/threads/dead-or-alive-3-custom-skins-costumes-thread.4698/page-3, index). No equivalent separate hair-part files are documented for NGB; hair is just objects within the character KMD (Ryu's head is the pushbuffer-drawn object with MORPH).

### 4. Existing tools, Noesis plugins, viewers, documentation

| Tool | What it does for NGB | Bones/anim? | Source |
|---|---|---|---|
| **`ngb_tools` (angeldev07/ninja-gaiden-black-port, Python 3.13, stdlib only)** | `ngb_tools.afs` list/extract/inventory AFS; `ngb_tools.xpr` list/export textures to PNG (DXT1/3/5, P8, A8, ARGB, deswizzle; `--kmd` reads the XPR0 inside a KMD); **`ngb_tools.kmd` info/export → glTF 2.0 / GLB / OBJ+MTL with hierarchy, materials and textures**; `ngb_tools.stage` exports whole zones to GLB; `ngb_tools.gallery` batch-exports all 62 `chr_*` main KMDs to GLB + contact sheet | **Yes, partially:** glTF has one node per HIERARC bone; `--skin` flag exists (weight semantics still "Pending"); **`--motions <bank.mtn/.mot>:<ids>` bakes MTN/MOT motions into the GLB** (44-track humanoid rig, FK trunk + IK limbs); `--attach <weapon.kmd>@<weapon.itm>#<state>` mounts weapons | https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/tools/tools.md (verified live) |
| Results claimed by that tool | Ryu `ryu.kmd` → 27 objects, 9,143 verts, 13,431 tris, 0 issues; `r_ryu.kmd` → 39 objects, 20,623 tris; **59/60 main character KMDs export** (unagi fails); gallery: 49/62 `chr_*` exported in the Oct-2026 run, 20 with animated idle | — | https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/kmd.md ; https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/reverse-engineering/characters.md (verified live) |
| **extract-xiso** (XboxDev) | Extracts the XISO/Redump image to the 249-file tree (step 0 for everything) | n/a | tools.md above |
| **AFS Explorer / AFSLib / Sewer56 AfsLib / QuickBMS** | Generic CRI AFS unpacking — works for the AFS layer (NGB's AFS is the standard format; the port docs cite AFSLib and Sewer56/AfsLib as reference implementations). Mind the NGB attribute-trailing-u32 quirk if repacking | No (container only) | https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/afs.md (verified live) |
| **Noesis** | **No NGB (Xbox) plugin found.** The XeNTaX "List of games supported by Noesis" lists only *Ninja Gaiden 2 (Xbox 360) `.gmd`* import for the series, plus generic AFS container unpacking | NG2-360 only | https://wiki.xentax.spektr.name:443/index.php?title=List_of_games_supported_by_Noesis&oldid=46446 (index) |
| **Greed Xplorer (GreedXplorer)** | DOA3/DOA2U tool: opens their AFS, previews `.xpr` models, extracts/injects textures, exports DDS. **DOA-only — not an NGB tool** (different model container, §3) | DOA preview only | FreeStepDodge tutorial (above, index) |
| **Game Extractor (Watto)** | Reads DOA `.xpr` (MDL) archives per its spec; not documented for NGB KMD | No | https://www.watto.org/specs.html?specs=Archive_XPR_MDL (index) |
| **XeNTaX Blender script for "Ninja Gaiden Black/Sigma (PS3) .afs"** (2021, WIP) | A Blender script thread for the **PS3 Sigma** version's AFS — archived in the XeNTaX backup; **not** an Xbox NGB KMD importer, and Sigma PS3 assets differ. Listed so it isn't mistaken for an Xbox solution | Unknown/WIP | https://github.com/XeNTaXBackup/XeNTaXBackup.github.io/tree/main/markdown (index — file `(20210821 Updated)(WIP) Ninja Gaiden BlackSigma(ps3) .afs script for Blender_24020.md`) |
| **gamboozino/ngbrecomp** | Static-recompilation PC port (playable game, mods folder replaces whole game files, `NV2A_TEX_DUMP` texture dumping) — a way to *run/dump*, not a model converter | No | https://github.com/gamboozino/ngbrecomp (index) |
| **mehmetalinya/DECOMP__Ninja** | 2022 "decompilation of Ninja Gaiden Black + NG2", C++/DirectX 12 viewer per project indexes; stalled (0% per decomp trackers) — not a documented model extractor | Unknown | https://unbaked.games/games/ninja-gaiden-black/ (index) |

**Practical pipeline (from the docs):** `extract-xiso` → `ngb_tools.afs extract chr_ryu.afs` → `ngb_tools.kmd export ryu.kmd --format glb --motions ryu.mtn:1,3,90` (ryu.mtn extracted from `cmn.afs`) → open GLB in Blender / any glTF viewer. OBJ export gives world positions without the rig.

### 5. Character model files

All from the port project's docs (verified live, 2026-12-06) unless noted. Container = `chr_*.afs` on disc; entry = the `.kmd` inside.

| Character | Container / model file | Status |
|---|---|---|
| **Ryu Hayabusa** | **`chr_ryu.afs`** (2 entries): **`ryu.kmd`** (gameplay; 59 objects, 19 textures) and **`r_ryu.kmd`** (63 objects, 26 textures; INFERRED cutscene variant). Motions: `ryu.mtn` in `cmn.afs#22`; weapon motions `cmn.afs#6–21`. Sword is *not* in ryu.kmd — it's `katana.kmd` in `cmn.afs` | **Confirmed** |
| **Ryu alternate costumes** | **7 extra containers `chr_ryua.afs` … `chr_ryug.afs`** (8 total incl. `chr_ryu.afs`; all 8 opened at startup, chosen one copied to cache as `z:\chr_ryu.afs`; listed in `load_img.bin`'s file table). Public guides name only 5 unlockable outfits (Comic, normal, Red Muffler, DOA, Ryuken), so there are spares. Candidates for the "futuristic/Ninja of the Future" outfit: **`ryue` (red & black armour)** and **`ryub` (white with armour)** — **UNVERIFIED** in the source | Confirmed containers; outfit-to-file mapping unverified |
| **Ayane** | **`chr_ayane.afs`**, main KMD entry named **`aya_a`** (`chr_ayane#0` in the KMD doc; exports complete, minor ignored rotation issue on obj24/25). Note the characters doc lists Ayane among the recognised gallery exports | **Confirmed** |
| **Rachel** | **`chr_rei.afs`**, codename **`rei`** — the characters doc explicitly glosses "Rachel (`rei`)"; the KMD doc notes Rachel (with Daina) gained triangles under multipart export. (Consistent with later Team Ninja games using REI for Rachel.) No separate hair file documented | **Confirmed** |
| **Gamov** | Recognised in the gallery contact sheet as **"Gamof with a trench coat"** — i.e. a `chr_*` main KMD *does* export — **but the docs I could read do not give its container/entry name** (plausibly `chr_gam*`/`gamof`, **speculation — do not cite as fact**). Spelling in-game files appears to be "Gamof" | Partially confirmed (existence), name unverified |
| **Kureha** | **No file found.** No `chr_*` container or KMD name for Kureha appears in any source read. She appears only in the opening village sequence; if a model exists it is likely inside a scene/cutscene resource (`chr_s_*` / `rtm_*` / stage-common AFS) rather than a standalone `chr_kureha.afs`, but that is **speculation** | **Could not verify** |
| **Muramasa** | **No `chr_*` file found, and there may not be one:** in-game Muramasa is encountered as the **Muramasa statue** (an old man carrying a large bag) that opens the shop menu — per the walkthrough/guide source, "you will find a statue with an old man carrying a large bag. This is called the Muramasa Statue" (https://www.gamerstemple.com/vg/games32/003466/003466g107.asp, index). A statue would be stage geometry (zone KMD / `.sob` placement), not a character archive. Treat "no dedicated Muramasa model file" as plausible but unproven | **Could not verify; likely stage prop** |
| **Joseph (the monk)** | **No file found under that name.** The only monk-type character archive documented is **`chr_sohei.afs`** (sohei = Japanese warrior-monk enemy type; listed among the multipart-export characters in the KMD doc). Whether "Joseph" corresponds to sohei, to a named monastery NPC, or to a cutscene-only figure is **not documented in any source read — identity itself is ambiguous** | **Could not verify** |
| **Hayate** | **No file found.** No `chr_hayate` (or similar) is mentioned in the NGB docs; Hayate is a DOA character and, unlike Ayane/Ryu, has no documented model in NGB. In DOA3 he *does* have models (costume files in `loadfile.afs`, e.g. the `hay`-style costume naming in the DOA system) — if the parent actually needs Hayate, DOA3/DOA2U is the place to look, via Greed Xplorer | **Could not verify for NGB; likely absent** |

Other documented NGB character codenames (useful when browsing the 62 `chr_*`): Murai = `chr_murai.afs` (`murai`, cutscene `r_mur`); Doku = `chr_doku.afs` (body + separate `do_face.kmd` face and `do_sw.kmd` katana — **face/parts as separate KMDs is the closest NGB analogue to "hair parts"**); `chr_kotei` (emperor), `chr_dino`, `chr_dragn` (its `dragn.kmd` is actually inside `chr_s_mur.afs`), `chr_tank`, `chr_army` (`army.chr` params), plus gallery names: cat, daina, genin, hanin, jonin, kage, yonin, swat, rider/horse, s_kag, taike, m_arm, aruma, sohei, unagi (eel — the one unexportable model), heli, truck, ufo, whip. Prefixes seen: `r_` = real-time-cutscene variants (`r_ryu`, `r_mur`), `s_` = a second variant family (`chr_s_mur`, `chr_s_aru`, …; exact meaning not stated in the docs), `e_ryu` = an archive carrying only motions, no KMD.

**Hair parts:** No separate hair-part files are documented for any NGB character (contrast DOA2U's separate alternate-hairstyle models in `datahdd.afs`, §3). Heads/faces are KMD objects — sometimes separate KMDs (Doku's `do_face`) — with MORPH targets for expressions (Ryu's head).

---

## Confirmed vs Speculation

**Confirmed / documented (project-tagged VERIFIED or corroborated by 2+ sources):** disc layout & counts (PAL); AFS structure and inventory; KMD slot layout and ryu.kmd geometry/FVF/HIERARC details; XPR0 structure, DXT-not-swizzled, format codes; MTN/MOT 44-track IK structure and ryu.mtn location/counts; weapon `.kmd`+`.itm` pairs in cmn.afs; Ryu/Ayane/Rachel/Murai/Doku file names; Ryu's 7 outfit containers; DOA3/DOA2U AFS + `.xpr`/`.cat` + `.bin`/`.mot` system and Greed Xplorer workflow; XPR0 = standard XDK format (xboxdevwiki + port project agree).

**INFERRED by the source project (labelled as such there):** AFS group meanings; chunk-header generality; KMD slot *hypotheses* for TEXANM/MORPH/etc.; `r_ryu` = cutscene variant; bounding-box field; Hermite interpolation, Euler order Rz·Ry·Rx, 60 fps assumption; weapon-name↔file mapping.

**Speculation in this report (labelled in place):** Gamov's container name; Kureha living in a scene archive; sohei ↔ "Joseph".

**Unverified in source:** which of `chr_ryua`–`g` is which named costume (incl. the futuristic outfit: candidates ryue/ryub).

## Could not verify

- Exact file names for **Gamov, Kureha, Muramasa, Joseph, Hayate** — the port project's published docs name only a subset of the 62 `chr_*` containers; a full 62-name roster with character glosses is not published in the sources found. Running `ngb_tools.afs list` / `ngb_tools.gallery` on a real disc image would settle all five in minutes.
- Whether DOA3's `.mot` internals match NGB's `.mtn`/`.mot` byte-for-byte (no source asserts it).
- Skin-weight semantics in KMD export (project lists it as pending); non-humanoid rigs (horse, cat, etc.) — the 44-track rig only covers humanoids.
- NTSC-U disc: docs are from the PAL disc; structure is expected identical (the recomp port requires NTSC-U, title 5443000D) but per-file counts above are PAL-verified only.
- "Joseph (the monk)" — the identity itself is ambiguous in the mission; no character by that English name is documented in NGB sources found.

## Sources

Verified live in research browser, 2026-12-06:
- https://github.com/angeldev07/ninja-gaiden-black-port — repo/README (ngb_tools = AFS, XPR, KMD tools; docs vault)
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/reverse-engineering/ngb-disc.md — disc layout, 249 files, AFS groups
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/afs.md — AFS structure, 3,766-entry inventory, magics, entropy
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/kmd.md — KMD model format, ryu.kmd, exports
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/xpr0.md — XPR0 structure and texture formats
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/mtn.md — MTN/MOT animation format
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/chunk-teamninja.md — common chunk header
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/formats/weapons.md — weapon KMD/ITM pairs and attachment table
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/reverse-engineering/characters.md — 62 chr_* gallery results
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/reverse-engineering/mods.md — Ryu outfit containers chr_ryua–g
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/tools/tools.md — ngb_tools usage (afs/xpr/kmd/stage/gallery)
- https://github.com/angeldev07/ninja-gaiden-black-port/blob/main/docs/index.md — vault index, "Kunai" engine

Index only (search results, 2026-12-06):
- https://www.freestepdodge.com/threads/dead-or-alive-3-custom-skins-costumes-thread.4698/page-2 — DOA3/DOA2U AFS, .xpr/.cat, Greed Xplorer tutorial
- https://www.freestepdodge.com/threads/dead-or-alive-3-custom-skins-costumes-thread.4698/page-3 — DOA2U costumes in datahdd2.afs, hairstyles in datahdd.afs
- https://www.FreeStepDodge.com/threads/doa3-modding.8912/page-2 — DOA3 .bin/.mot character files, skeletons in XBE, DOA3 vs DOAX/DOA2U skeleton formats
- https://wiki.xentax.spektr.name:443/index.php?title=Dead_Or_Alive&diff=41684&oldid=41683 — DOA XPR (MDL) archive spec
- https://www.watto.org/specs.html?specs=Archive_XPR_MDL — same spec: compression none, encryption none
- https://xboxdevwiki.net/XPR — XPR = Xbox Packed Resource, XPR0 magic, XDK format
- https://wiki.xentax.spektr.name:443/index.php?title=List_of_games_supported_by_Noesis&oldid=46446 — Noesis: NG2-360 .gmd only
- https://github.com/gamboozino/ngbrecomp — NGB recomp port, mods/texture dump
- https://github.com/XeNTaXBackup/XeNTaXBackup.github.io/tree/main/markdown — archived XeNTaX thread list incl. PS3 Sigma .afs Blender script
- https://unbaked.games/games/ninja-gaiden-black/ — NGB project index incl. DECOMP__Ninja
- https://www.gamerstemple.com/vg/games32/003466/003466g107.asp — Muramasa statue/shop description
- https://exigentduality.com/SAReviewWharf/display.php?game=Ninja Gaiden&platform=Xbox — contemporary "same engine as DOA3" claim
