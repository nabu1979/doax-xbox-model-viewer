# DOAX Viewer for Android

An Android app that displays the 8 playable characters from an ISO of the original Xbox game *Dead or Alive Xtreme Beach Volleyball* (North American version), entirely on the device. Pick an outfit, play back motions stored in the ISO, and save the pose at any moment as a still, textured GLB.

This repository contains no game data whatsoever. Every asset shown is read on the device from an ISO that you provide yourself.

**DOA2 Ultimate Disc 2** and **DOA3 (Japanese version 3.1)** are also supported. Use "Title / Data" in the bottom panel to register or change each ISO and to switch titles.


The extent to which hair, cloth, body secondary motion, blinking, and similar effects are reproduced differs by title. Details are collected in the research notes.

**0.4.24-preview (arm64, 29.7 MB)**

"Title / Data" and the outfit/hairstyle selection are now grouped in the bottom menu, which opens and closes from the translucent tab at the top edge. "GLB" and "Screenshot" share the same size and colors. Signed with the same key as the previous version; versionCode 30. [Source used for this build](https://github.com/nabu1979/doax-xbox-model-viewer/commit/73c0fd8ffe87212c564565e8984ca36cf1b2d26f)

The APK's SHA-256 is `dbddf9c60cf9869d0f035f249b94977442b86824ae60db68082b1d49cb1f2a07`.

Known issue: in this Android preview, DOA3 motion playback does not match the original game. The cause was later identified and fixed in the space port, with device confirmation; porting that fix back to Android was closed by the owner on 2026-12-07 without being implemented. See the [space port status record](docs/research/2026-12-07-space-status.md).

For earlier versions, see the [changelog](CHANGELOG.md).


## Usage

1. Install the APK on a 64-bit ARM device running Android 7.0 or later, and store an ISO you own as a file on the device. OpenGL ES 3.0 is required for display.
2. On first launch, tap **Select** for the title you want under **Title / Data** and open its ISO. The same ISO is opened automatically on later launches. Pick a character from the character field.
3. Tap **Outfit** next to the character and choose an outfit. For outfits with hairstyles, choose under the **Outfit / Hairstyle** tab.
4. Choose a motion in the motion field and press **Play** to play it; **Pause** stops it at that moment. The slider selects a frame directly. Drag to rotate, pinch with two fingers to zoom.
5. Under **Display**, choose the background, the render mode (normal, wireframe, clay), and auto-rotation. **Reset View** returns to a framing that fits the whole body.
6. **Screenshot** in the lower row saves the current viewport, including the model, background, and floor, as a PNG.
7. **GLB** saves the pose of the frame on screen as a textured GLB. In Blender, open it via "File → Import → glTF 2.0".

File picking and saving use Android's standard document picker. The ISO is opened read-only, and only the assets needed are read.

### Playing DOA2 Ultimate and DOA3

Register each title's ISO once from the title name at the left of the bottom panel. After that, switch titles from the title field on the main screen. On the next launch, the last ISO used is opened.

Selecting a character shows the outfits that character can use. Outfits with hairstyles are switched under "Hairstyle". Choose a motion to play it, and use "Save GLB" to export the displayed pose. [DOA3 outfit and hairstyle correspondence](docs/research/2026-12-03-fighting-wardrobes.md#doa3日本版31の衣装と髪型) · [Outfit numbers by title](docs/research/2026-12-03-fighting-costume-extension.md#対応範囲と残作業)

## Supported versions and scope

The SHA-256 of `default.xbe` in the North American version of DOAX is `053d44e885fa33c1d15d909a533f39dfbd976e97eeaf67e4fdef8438ea7e5c54`. The XBE and the contents of the selected assets are verified before conversion. The Japanese version of DOAX is unverified. For outfits that use reflections, an average reflection color computed from the original textures is baked in. Specular highlights that change with the viewpoint are approximated.

## The space port and the interface plan

There is a web port of this app (the Muse space "DOAX"). It references the ISO file on the device directly and performs the same conversion and display in the browser. In addition to the three DOA titles, the space port also supports *NINJA GAIDEN Black* (USA version) for Ryu Hayabusa, Rachel, Murai, and Ayane; that title has not been ported to the Android app.

The porting record is in [`space/PORT.md`](space/PORT.md). The space source itself is not in this repository, because there is currently no extraction path from the space runtime; that item was closed by the owner on 2026-12-07 without being implemented. Research findings are recorded under `docs/research/`.

The interface redesigned for the space port (always-fullscreen display with a rail on the right edge) is documented as a planned implementation for the Android app in the [interface plan](docs/space-interface-plan.md).

The space port does not follow the original app where the original is wrong; it fixes things toward the correct side. The current state, including device-confirmed items, numeric-only checks, and items closed by the owner, is recorded in the [space port status record](docs/research/2026-12-07-space-status.md).

## Building and verification

Building uses JDK 17, Android SDK Platform 35, and Build Tools 35.0.0. The Gradle Wrapper fetches the specified Gradle and dependency libraries. No network connection is needed to run the app on a phone.

```sh
./gradlew :app:assembleArm64Debug
./gradlew :app:assembleEmulatorDebug
```

The phone build is output to `app/build/outputs/apk/arm64/debug/app-arm64-debug.apk`, and the x86_64 emulator build to `app/build/outputs/apk/emulator/debug/app-emulator-debug.apk`. Display is done in Kotlin with Filament, and the bundled Python conversion code runs under Chaquopy. Game assets are read from the user's ISO. [Sources and licenses](NOTICE.md)

The Filament materials used for the floor and DOA2U cloth are precompiled. If you edit a material, regenerate it with `matc` from Filament 1.56.0.

```sh
matc -p mobile -a opengl -o app/src/main/assets/stage.filamat app/src/main/materials/stage.mat
matc -p mobile -a opengl -o app/src/main/assets/grid.filamat app/src/main/materials/grid.mat
matc -p mobile -a opengl -a vulkan -o app/src/main/assets/cloth_corner.filamat app/src/main/materials/cloth_corner.mat
```

When updating the cloth material, check with the same version of `matinfo app/src/main/assets/cloth_corner.filamat` that both the GLSL and Vulkan outputs contain `SKN|DEP|VSM` (0x58). This is the vertex shader used when displaying moving cloth with shadows on.

Conversion results can also be verified on a PC. With Python 3.11 or later, run the following. The second command takes a supported ISO and the reference ZIP of all 8 characters generated during research. It cross-checks mesh structure, triangles, UVs, and images, and prints the maximum vertex and normal errors.

```sh
python -m unittest discover -s tests
python tools/check_reference.py /path/to/game.iso /path/to/DOAX-all-8-standing.zip
python tools/check_motion.py /path/to/game.iso
python tools/check_wardrobe.py /path/to/game.iso
```

`check_motion.py` evaluates the matrices at the start, middle, and end of every motion, and for three poses per character cross-checks the vertices and normals computed from the display skin against a still GLB.

## Research notes

The complete dated list is in the [research notes index](docs/research/README.md). The entries below are a selection.

- [Per-wearer ties in DOAX and Android verification](docs/research/2026-12-02-doax-wardrobe-ties.md)
- [Comparing Kasumi's hair and face vertices between DOA2 Ultimate and DOA3](docs/research/2026-12-02-fighting-head-strands.md)
- [Sirius ties and secondary motion in 12 outfits](docs/research/2026-12-02-sirius-attachments.md)
- [Spica's 14 chains, and view/menu verification when changing outfits](docs/research/2026-12-02-spica-and-wardrobe-view.md)

- [Android camera controls and conversion values](docs/research/2026-12-02-orbit-camera.md)
- [Helena's hair and ribbon, and secondary updates to outfit parts](docs/research/2026-12-02-doax-strands.md)

- [Comparing blinking, mouth shapes, and chest deformation across the three titles](docs/research/2026-12-02-face-and-chest.md)
- [Cross-checking DOAX chest and swimsuit secondary motion against the original XBE](docs/research/2026-12-02-doax-chest.md)
- [Comparing skin tone, lighting, and color conversion on Android](docs/research/2026-12-02-display-color.md)
- [In-game action units and MOT slots](docs/research/2026-12-02-action-banks.md)
- [Kasumi's bust in DOA2 Ultimate and a 35-frame verification of the neck seam](docs/research/2026-12-02-doa2u-kasumi-bust.md)
- [Verifying Kasumi's head, hair, and eyes in DOA2 Ultimate](docs/research/2026-12-02-doa2u-kasumi-head.md)
- [Turning Kasumi's action 0 in DOA3 from the ISO into a posed GLB](docs/research/2026-12-02-doa3-kasumi-motion.md)
- [Verifying Kasumi's full body and 12 joints in DOA3](docs/research/2026-12-02-doa3-kasumi-body.md)
- [Verifying Kasumi's pupils, neck, and bust GLB in DOA3](docs/research/2026-12-02-doa3-kasumi-bust.md)
- [Disc survey of DOA2 Ultimate and DOA3](docs/research/2026-12-02-title-inventory.md)

- [Display, grounding, and saving verification in Android 0.4.0](docs/research/2026-12-02-viewer-ui.md)
- [Registry of all 328 outfits, wear conditions, and verification](docs/research/2026-12-02-wardrobe.md)
- [Motion selection and stopped-pose verification for all 8 characters](docs/research/2026-12-02-motion-viewer.md)

- [2026-12-02 Standing GLBs of all 8 playable characters](docs/research/2026-12-02-standing-roster.md) — Verified the default outfits, motions, and joints of 5 more characters. Also records the strip structure of Helena's head mesh.
- [2026-12-01 Standing GLBs of Hitomi, Ayane, and Kasumi](docs/research/2026-12-01-standing-trio.md) — Outfit and motion item numbers, cross-checks of 32 bone matrices and joints, and Blender verification results.
- [2026-12-01 Hitomi + Aries still full-body GLB and joint verification](docs/research/2026-12-01-hitomi-bind.md) — The reference pose derived from the XBE, 8 joint meshes in section 4 of the CAT, and a cross-check of 298 boundary vertices.
- [2026-12-01 Hitomi's body selection, the Aries outfit, and face and hair GLBs](docs/research/2026-12-01-hitomi-aries.md) — Outfit ID to AFS entry correspondence, per-object materials, loading into Blender, and three-direction renders.
- [2026-12-01 Verification of Hitomi's candidate model and rendering data](docs/research/2026-12-01-hitomi.md) — Identifying the supported XBE, AFS entry numbers, measured triangles and textures, matrix palette decoding, and the pass criteria for a still GLB.
