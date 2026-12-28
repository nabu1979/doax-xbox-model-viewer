    "use strict";
    var P = window.DOAXP;
    function $(id) { return document.getElementById(id); }
    function pad(n, w) { n = String(n); while (n.length < w) n = "0" + n; return n; }
    function errMsg(e) { return e && e.message ? e.message : String(e); }
    function isoErrorText(e) {
      if (e && e.name === "NotFoundError") return "ISOファイルが見つかりませんでした。ファイルが移動・削除されたか、読み取り許可が失われています。「タイトル」からISOを選び直してください。";
      return errMsg(e);
    }

    /* ================= settings (localStorage) ================= */
    var LS_KEY = "doax-viewer-settings-v1";
    var settings = {
      title: "doax",
      display: { bg: "dark", mode: "normal", shadow: true, grid: true, rotate: false },
      dockOpen: true,
      favCostume: {},   /* "title:char" -> {id:true} */
      favMotion: {},    /* "title:char" -> {key:true} */
      favFilter: {},    /* "costume|motion:title:char" -> true while that picker's ★ filter is on (persisted; see favFilterOn) */
      lastChar: {},     /* title -> charKey/index */
      lastOutfit: {},   /* "title:char" -> outfitId */
      poseDefaults: {}, /* "title:char" -> {slot, tick, center?} registered initial-display pose + its rotation centre (see saveDefaultPose) */
      titleState: {},   /* title -> last view state for that title (see captureTitleState) */
      lighting: {},     /* title -> {intensity, temp, shadow, pos} user lighting (see the lighting block) */
      lightFollow: false /* camera-follow light on/off; global, held until the toggle is turned off */
    };
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        Object.keys(settings).forEach(function (k) {
          if (parsed[k] !== undefined) settings[k] = parsed[k];
        });
      }
    } catch (e) { /* fresh settings */ }
    function saveSettings() {
      try { localStorage.setItem(LS_KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ }
    }

    /* ================= static title data ================= */
    var DOAX_CHARS = [
      { key: "hitomi", name: "ヒトミ" }, { key: "ayane", name: "あやね" },
      { key: "kasumi", name: "かすみ" }, { key: "tina", name: "ティナ" },
      { key: "helena", name: "エレナ" }, { key: "leifang", name: "レイファン" },
      { key: "lisa", name: "リサ" }, { key: "christie", name: "クリスティ" }
    ];
    /* Fighting character order follows the app definition order
       (viewer_session.py's supported dict), not disc scan order. */
    var DOA2U_CHARS = ["かすみ", "あやね", "リュウ・ハヤブサ", "ザック", "ジャン・リー", "ゲン・フー", "バース", "レイファン", "アイン", "レオン", "ティナ", "エレナ", "バイマン", "ヒトミ"];
    var DOA3_CHARS = DOA2U_CHARS.concat(["ハヤテ", "ブラッド・ウォン", "クリスティ"]);
    var NGB_CHARS = ["リュウ・ハヤブサ", "レイチェル", "ムライ", "あやね"];
    var TITLES = {
      doax: { id: "doax", label: "DOAX", chars: DOAX_CHARS.map(function (c) { return c.name; }) },
      doa2u: { id: "doa2u", label: "DOA2 Ultimate", chars: DOA2U_CHARS },
      doa3: { id: "doa3", label: "DOA3 日本版3.1", chars: DOA3_CHARS },
      ngb: { id: "ngb", label: "NINJA GAIDEN Black", chars: NGB_CHARS }
    };
    var EDITION_TO_TITLE = { "DOAX US": "doax", "DOA2 Ultimate Disc 2": "doa2u", "DOA3 Japan 3.1": "doa3", "NINJA GAIDEN Black": "ngb" };
    var TITLE_SHORT = { doax: "DOAX", doa2u: "DOA2U", doa3: "DOA3", ngb: "NGB" };
    var FIGHT_MOTIONS = {
      doa2u: { personal: 3979, common: 428, tag: 388 },
      doa3: { personal: 5322, common: 446, tag: 450 }
    };
    function doa2uHairKasumi(model) {
      if (model === 18) return "三つ編み";
      if (model === 38) return "低いひとつ結び";
      return ["髪を下ろす", "ポニーテール", "低いひとつ結び", "三つ編み", "髪を下ろす", "ポニーテール", "低いひとつ結び", "三つ編み", "髪を下ろす"][Math.floor(model / 20)] || "髪を下ろす";
    }
    function doa2uHairLeifang(model) {
      if ([5, 6, 10].indexOf(model) >= 0) return "お団子・髪飾り";
      if ([3, 44, 45, 46].indexOf(model) >= 0) return "お団子";
      if ([23, 25, 26, 30].indexOf(model) >= 0 || model < 20) return "左右の編み込み";
      return "髪を下ろす";
    }
    var FIGHTER_KEYS = {
      "かすみ": "kasumi", "あやね": "ayane", "リュウ・ハヤブサ": "ryu", "ザック": "zack",
      "ジャン・リー": "janlee", "ゲン・フー": "genfu", "バース": "bass", "レイファン": "leifan",
      "アイン": "ein", "レオン": "leon", "ティナ": "tina", "エレナ": "hika", "バイマン": "bayman",
      "ヒトミ": "hitomi", "ハヤテ": "hayate", "ブラッド・ウォン": "brad", "クリスティ": "christie"
    };
    /* NINJA GAIDEN Black has its own fighter keys: リュウ・ハヤブサ
       and あやね exist in FIGHTER_KEYS too, but they name DOA models
       there; the NGB loader takes these keys instead. */
    var NGB_FIGHTER_KEYS = {
      "リュウ・ハヤブサ": "ryu", "レイチェル": "rei", "ムライ": "murai", "あやね": "ayane"
    };
    function fighterKeyOf(name) {
      return S.title === "ngb" ? NGB_FIGHTER_KEYS[name] : FIGHTER_KEYS[name];
    }
    var DOA3_KASUMI_HAIR = ["ポニーテール", "三つ編み", "髪を下ろす"];
    function fightingHair(titleId, charName) {
      if (titleId === "doa2u" && charName === "かすみ") return { kind: "perCostume", fn: doa2uHairKasumi };
      if (titleId === "doa2u" && charName === "レイファン") return { kind: "perCostume", fn: doa2uHairLeifang };
      if (titleId === "doa3" && charName === "かすみ") return { kind: "tabs", list: DOA3_KASUMI_HAIR };
      return null;
    }
    function outfitLabelText(i) { return i === 0 ? "初期衣装" : "衣装" + pad(i, 2); }
    /* Hair groups carried on a fighting char record (the pipeline's
       disc2/disc3 hairstyle grouping, as in the original app):
       [[base, [[modelId, hairLabel], ...]], ...] — one group per
       costume, its styles the same costume in different hair. A
       (costume, hair) pick resolves to the style's model id, which
       is the combined outfit id the loader already uses. */
    function hairGroupOf(charRecord, outfitId) {
      var groups = charRecord && charRecord.hairGroups;
      if (!groups) return null;
      for (var i = 0; i < groups.length; i++) {
        var styles = groups[i][1];
        for (var j = 0; j < styles.length; j++) if (styles[j][0] === outfitId) return groups[i];
      }
      return null;
    }
    function hairStyleOf(charRecord, outfitId) {
      var g = hairGroupOf(charRecord, outfitId);
      if (!g) return null;
      for (var j = 0; j < g[1].length; j++) if (g[1][j][0] === outfitId) return g[1][j];
      return null;
    }
    /* Keep settings.lastHair ("title:char" -> hair label) in step
       with the outfit actually loaded, so the hair selection is
       remembered alongside the outfit (and in the title state). */
    function recordHairSelection() {
      if (S.title === "doax" || !S.sessionChar) return;
      if (!settings.lastHair) settings.lastHair = {};
      var key = S.title + ":" + S.charKey;
      var style = hairStyleOf(S.sessionChar, S.sessionChar.outfit_id);
      if (style) settings.lastHair[key] = style[1];
      else delete settings.lastHair[key];
    }

    /* ================= app state ================= */
    var S = {
      title: TITLES[settings.title] ? settings.title : "doax",
      titleChosen: false,   /* title picked in the dialog, or identified from an opened ISO */
      charKey: null,        /* doax: roster key; others: char name */
      discs: {},            /* titleId -> {disc, name, persistent, rootCount, editionLabel} */
      isoPending: {},       /* titleId -> {handle} awaiting permission */
      session: null,        /* P.DoaxSession */
      sessionChar: null,    /* char record returned by readCharacter */
      catalog: [],          /* [{slot, frames}] sorted */
      playlist: [], clipPos: 0, tick: 0, playing: false,
      loop: true, cont: false, half: false,
      frameStep: false, frameStepAcc: 0,  /* コマ送り toggle + its
                                step-timing accumulator (see
                                advancePlayback) */
      group: null, patchTargets: [], frameTargets: [], clayCache: new Map(),
      displaySession: null,  /* the session the displayed GLB belongs to;
                                frame patching runs only while it === S.session */
      blink: null, lastBlink: -1, lastFrame: -1,
      modelMinY: 0, busy: false,
      pendingRestore: null,  /* cached view shown; builds the session lazily */
      bakedPose: null,       /* {slot, tick} baked into the cached GLB currently
                                on screen while its session is still unrestored;
                                null whenever a live session owns the display */
      pendingState: null,    /* saved per-title view state being restored */
      openOutfitAfterLoad: false,  /* outfit dialog asked before a session
                                existed: reopen it on the loaded session,
                                whose classified lists are the only valid
                                costume / hair selections */
      cacheWrite: null       /* fresh load whose converted GLB buildView stores */
    };
    function curClip() { return S.catalog[S.playlist[S.clipPos]] || null; }
    function charLabel() {
      if (!S.charKey) return "";
      if (S.title === "doax") {
        var c = DOAX_CHARS.filter(function (x) { return x.key === S.charKey; })[0];
        return c ? c.name : S.charKey;
      }
      return S.charKey;
    }

    /* ================= per-title view state =================
       Each title remembers its own last view: character, outfit,
       motion, frame position, camera, playback chips and the display
       settings (background / render mode / shadow / grid / rotation),
       keyed by title and tagged with the ISO identity it belongs to.
       Switching titles — or restarting the app — reopens the title at
       that state, with one exception: the camera is still recorded,
       but an automatically reopened character starts from the reset
       viewpoint (the load's standard framing), not the saved camera.
       A title never opened before starts fresh. Stored on-device
       only, inside the settings blob in localStorage. */
    function captureTitleState() {
      if (!S.charKey) return null;
      var clip = curClip();
      var outfit = S.sessionChar ? S.sessionChar.outfit_id : settings.lastOutfit[S.title + ":" + S.charKey];
      var hairStyle = (S.title !== "doax" && S.sessionChar && outfit !== undefined) ? hairStyleOf(S.sessionChar, outfit) : null;
      var st = {
        charKey: S.charKey,
        outfitId: outfit === undefined ? null : outfit,
        /* The hair selection, kept beside the outfit: the outfit id
           already resolves to the same combined (costume, hair)
           entry on restore, and the label names the chosen style. */
        hair: hairStyle ? hairStyle[1] : ((settings.lastHair && settings.lastHair[S.title + ":" + S.charKey]) || null),
        motionSlot: clip ? clip.slot : null,
        tick: Math.floor(S.tick) || 0,
        loop: S.loop, cont: S.cont, half: S.half, frameStep: S.frameStep,
        /* The favorite-filter flags for this title's character, so
           the per-title state carries them as part of the view;
           settings.favFilter remains the live store the pickers,
           playback cycle and steppers read. */
        favFilter: { costume: favFilterOn("costume"), motion: favFilterOn("motion") },
        display: { bg: settings.display.bg, mode: settings.display.mode, shadow: settings.display.shadow, grid: settings.display.grid, rotate: settings.display.rotate },
        isoKey: isoKeyOf(S.title),
        camera: null
      };
      if (typeof camera !== "undefined" && camera && typeof controls !== "undefined" && controls) {
        st.camera = {
          pos: [camera.position.x, camera.position.y, camera.position.z],
          target: [controls.target.x, controls.target.y, controls.target.z]
        };
      }
      return st;
    }
    function saveTitleState(titleId) {
      if (titleId !== S.title) return;
      var st = captureTitleState();
      if (!st) return;
      settings.titleState[titleId] = st;
      /* The key light's position belongs to the same per-title
         autosave: wherever the light currently sits (framing
         default, frozen follow position) is recorded for this
         title alongside the view state. */
      captureLightPosition();
      saveSettings();
    }
    /* Reopen a title at its saved state, when its ISO is registered
       and nothing is loaded for it yet. A state recorded for a
       different ISO file (identity mismatch) is not applied. */
    function maybeRestoreTitle(titleId) {
      if (titleId !== S.title || S.busy || S.session || S.pendingRestore || S.group) return;
      var disc = S.discs[titleId];
      if (!disc) return;
      var st = settings.titleState[titleId];
      if (!st || !st.charKey) return;
      if (st.isoKey && disc.isoKey && st.isoKey !== disc.isoKey) return;
      if (titleId === "doax") {
        if (!DOAX_CHARS.some(function (c) { return c.key === st.charKey; })) return;
      } else if (TITLES[titleId].chars.indexOf(st.charKey) < 0) return;
      S.charKey = st.charKey;
      settings.lastChar[titleId] = st.charKey; saveSettings();
      S.pendingState = st;
      if (titleId === "doax") loadDoaxCharacter(st.charKey, st.outfitId);
      else loadFightingCharacter(st.charKey, st.outfitId);
    }
    /* Apply the parts of a saved state that need a loaded character:
       motion, frame position and the playback chips. Called at the
       end of a successful character load while S.pendingState is set.
       The saved camera is deliberately NOT applied here: this restore
       only runs when a character was opened automatically (startup
       restore or a title switch), and an auto-opened character always
       starts from the reset viewpoint — the standard whole-model
       framing the load's own camera fit just produced — which takes
       priority over the title's saved camera state. */
    function finishStateRestore() {
      var st = S.pendingState;
      S.pendingState = null;
      if (!st) return;
      S.loop = st.loop !== false;
      S.cont = !!st.cont;
      S.half = !!st.half;
      S.frameStep = !!st.frameStep;
      /* 0.5x and コマ送り are mutually exclusive (see the chip
         handlers): if a saved state somehow carries both, コマ送り
         wins and 0.5x drops. */
      if (S.frameStep) S.half = false;
      S.frameStepAcc = 0;
      if (st.favFilter) {
        if (!settings.favFilter) settings.favFilter = {};
        var favScope = S.title + ":" + st.charKey;
        if (st.favFilter.costume) settings.favFilter["costume:" + favScope] = true;
        else delete settings.favFilter["costume:" + favScope];
        if (st.favFilter.motion) settings.favFilter["motion:" + favScope] = true;
        else delete settings.favFilter["motion:" + favScope];
        saveSettings();
      }
      $("chipLoop").setAttribute("aria-pressed", S.loop ? "true" : "false");
      $("chipCont").setAttribute("aria-pressed", S.cont ? "true" : "false");
      $("chipHalf").setAttribute("aria-pressed", S.half ? "true" : "false");
      $("btnFrameStep").setAttribute("aria-pressed", S.frameStep ? "true" : "false");
      /* A registered initial pose (poseDefaults) wins over the
         saved last-view motion/position: the restore reopens the
         character at her registered default, not wherever the
         last session left her. Without a registration the saved
         motion/position apply, exactly as before. */
      var rp = registeredPose();
      if (!rp && S.pendingRestore && poseDefaultFor(S.title, S.charKey)) {
        /* The registration exists but its slot does not resolve
           against the catalog currently in force. On a cached
           open that catalog is the one STORED with the cache
           entry, which is a snapshot from when the entry was
           written and can lack the registered slot even though
           the character's real catalog has it: the restore then
           gave up on the registration and the saved tick landed
           on the entry's baked motion instead (the main viewer
           showing e.g. Kasumi's roster motion 061 at the
           registered tick 380 while the closet — which resolves
           the same registration against a session rebuilt from
           the stored bytes, never the stored catalog — showed
           the registered 207 pose). Rebuild the session, and
           with it the real catalog, from the stored bytes and
           resolve the registration again before giving up. */
        ensureSession();
        rp = registeredPose();
      }
      if (rp) {
        S.playlist = playlistFrom(rp.index);
        S.clipPos = 0;
        S.tick = rp.tick;
        S.lastFrame = -1;
        /* Speedup (2026-12-08): a restored pose that is exactly
           the pose baked into the cached GLB on screen needs no
           session restore and no frame patch — see
           applyRegisteredPoseToView. */
        if (!bakedPoseMatches(rp.slot, rp.tick)) {
          ensureSession();
          renderFrame();
        }
      } else {
        var slotResolved = st.motionSlot == null;
        if (st.motionSlot != null) {
          var idx = catalogIndexOf(st.motionSlot);
          if (idx < 0 && S.pendingRestore) {
            /* Same stored-catalog hazard as the registered
               branch above: resolve the saved motion against
               the rebuilt catalog before deciding it is gone. */
            ensureSession();
            idx = catalogIndexOf(st.motionSlot);
          }
          if (idx >= 0) { S.playlist = playlistFrom(idx); S.clipPos = 0; slotResolved = true; }
        }
        var clip = curClip();
        /* The saved tick is applied only to the motion it was
           saved on (or, for legacy states that carry no slot,
           to the loaded motion as before): a tick whose slot
           cannot be resolved is never transplanted onto a
           different motion. */
        if (clip && st.tick && slotResolved) {
          S.tick = Math.max(0, Math.min(st.tick, clip.frames - 1));
          S.lastFrame = -1;
          if (!bakedPoseMatches(clip.slot, S.tick)) {
            ensureSession();
            renderFrame();
          }
        }
      }
      /* No camera restore: the load's camera fit (reset viewpoint)
         stands. See the note above. */
      updateSeekUI();
      updateControlStates();
      saveTitleState(S.title);
    }

    /* ================= status / loading ================= */
    function setStatus(text) {
      var el = $("statusLine");
      el.textContent = text || "";
      el.style.display = text ? "" : "none";
    }
    /* ================= registered initial pose =================
       The register button above the motion button (railSaveDefault,
       bottom-right stack) saves the pose currently on screen —
       motion slot + frame position (the same 0-based tick the
       per-title view state stores and bakeFrame consumes) — as
       the initial-display default for the current title +
       character: settings.poseDefaults["title:char"] = {slot,
       tick, center}, on-device in the settings blob. The centre
       is the rotation (orbit) centre recomputed from the pose
       being registered, at registration time (see
       saveDefaultPose): the framing centre depends on the pose
       the model happens to be in when a load frames it, so a
       centre recomputed at the next launch — from a cached
       view's baked pose, or in the closet's differently sized
       stage — could differ from the one at registration. The
       saved centre is therefore the one the initial display
       uses, in the main viewer and the closet alike. The costume is NOT
       part of the registration (user's instruction, 2026-12-08):
       a character always reopens in the last displayed costume,
       exactly as before; only the pose comes from here. A
       registered default wins over both the built-in initial
       pose (DOAX: the roster slot/tick; fighting / NGB: the
       first motion at frame 0) and the per-title last-view state
       (titleState), and it applies to the closet stage as well
       as the main viewer (closetStagePose). Characters without a
       registration keep the previous behaviour exactly. This
       replaces the copy button that briefly sat under the
       closet button on the left edge: that button only copied
       the same numbers as text, and its position overlapped /
       hid the closet button (user's report, 2026-12-08), so it
       moved to the bottom-right stack as this register button. */
    function poseDefaultFor(titleId, charKey) {
      if (!charKey || !settings.poseDefaults) return null;
      var d = settings.poseDefaults[titleId + ":" + charKey];
      if (!d || typeof d.slot !== "number") return null;
      return d;
    }
    /* The rotation centre saved with a registration, as a
       Vector3 in the main viewer's model space (its group
       carries no rotation), or null when the registration has
       none (registered before centres were saved). */
    function savedPoseCenter(titleId, charKey) {
      var d = poseDefaultFor(titleId, charKey);
      if (!d || !Array.isArray(d.center) || d.center.length !== 3) return null;
      var x = Number(d.center[0]), y = Number(d.center[1]), z = Number(d.center[2]);
      if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return null;
      return new THREE.Vector3(x, y, z);
    }
    /* The stage size a framing solve should use. While a
       keyboard hold is active (see the resize handler in
       initViewer) the stage reports the keyboard-shrunken
       height; substitute the held size, which is the size the
       model is actually displayed at once the keyboard closes,
       so a solve that runs mid-search still frames for the
       full stage. */
    function framingStageSize() {
      var stageEl = $("stage");
      var w = stageEl ? stageEl.clientWidth : 0;
      var h = stageEl ? stageEl.clientHeight : 0;
      if (viewerHeldH && w === viewerHeldW && h < viewerHeldH) h = viewerHeldH;
      return { w: w, h: h };
    }
    /* The framing centre of the model currently on the main
       stage, in its current pose — the same solve frameCamera
       runs (same direction, same margin, same stage size), so
       the value saved at registration is exactly the centre
       the initial display would have used for that pose. */
    function currentFramingCenter() {
      if (!S.group || !camera) return null;
      var fs = framingStageSize();
      var dir = new THREE.Vector3(-1, 0.08, -0.55).normalize();
      var fit = fitBoxDistance(camera, S.group, modelBox(S.group), dir, 20, fs.w, fs.h);
      if (!fit || !isFinite(fit.center.x) || !isFinite(fit.center.y) || !isFinite(fit.center.z)) return null;
      return fit.center;
    }
    /* The current character's registered default resolved
       against the CURRENT catalog: {index, slot, tick} with the
       tick clamped to the clip's frame count, or null when there
       is no registration or its slot is not in this catalog. */
    function registeredPose() {
      var d = poseDefaultFor(S.title, S.charKey);
      if (!d) return null;
      var idx = catalogIndexOf(d.slot);
      if (idx < 0) return null;
      var tick = Math.floor(d.tick) || 0;
      return {
        index: idx, slot: d.slot,
        tick: Math.max(0, Math.min(tick, Math.max(0, S.catalog[idx].frames - 1)))
      };
    }
    var saveDefaultTimer = null;
    function saveDefaultPose() {
      var clip = curClip();
      if (!S.charKey || !S.sessionChar || !clip) { setStatus("キャラクターを選んでください。"); return; }
      if (!settings.poseDefaults) settings.poseDefaults = {};
      var tick = Math.floor(S.tick) || 0;
      /* Save the rotation centre with the pose, recomputed
         from the pose on screen right now (the pose being
         registered): the next initial display and the closet
         stage use this saved centre instead of recomputing
         one from whatever pose that load happens to frame
         (user's instruction, 2026-12-08). The costume is not
         saved — the centre belongs to the pose, and reopening
         in the last displayed costume keeps it. */
      var entry = { slot: clip.slot, tick: tick };
      var center = currentFramingCenter();
      if (center) entry.center = [center.x, center.y, center.z];
      settings.poseDefaults[S.title + ":" + S.charKey] = entry;
      saveSettings();
      var btn = $("railSaveDefault");
      var icoSave = $("icoSaveDefault"), icoDone = $("icoSaveDone");
      if (icoSave) icoSave.hidden = true;
      if (icoDone) icoDone.hidden = false;
      if (btn) btn.classList.add("default-done");
      if (saveDefaultTimer) clearTimeout(saveDefaultTimer);
      saveDefaultTimer = setTimeout(function () {
        if (icoSave) icoSave.hidden = false;
        if (icoDone) icoDone.hidden = true;
        if (btn) btn.classList.remove("default-done");
        saveDefaultTimer = null;
      }, 1500);
      setStatus(charLabel() + "の初期表示デフォルトを登録しました（モーション " + pad(clip.slot, 3) + "-" + pad(tick, 3) + "）。");
    }
    /* ================= current-view info copy =================
       The copy button at the bottom-left, directly above the
       settings gear (railCopyInfo, copy-fab) copies a plain-text
       identification of exactly
       what is on screen — title, character, the displayed
       costume number, the costume's real data id (the model id
       the loader resolved, which on the hair-grouped fighting
       titles differs from the displayed costume number), the
       costume's title, the model stem, the hair style and the
       motion slot + frame position in the same 000-000 form
       the register button's status line uses — so the user can
       paste it into a bug report (a costume that went missing,
       one whose colours differ) and the implementation side
       can find the exact data from the text alone (user's
       request, 2026-12-08). This is a new button, not the copy
       button retired earlier the same day: that one copied
       only the pose numbers and sat under the closet button,
       where it hid it, so it became the register button in the
       bottom-right stack. This one sits at the bottom-left
       above the settings gear, clear of the closet button
       (top-left), and the register button keeps its place and
       its job. */
    function currentHairLabel() {
      if (!S.sessionChar) return null;
      var style = hairStyleOf(S.sessionChar, S.sessionChar.outfit_id);
      if (style) return style[1];
      var fh = fightingHair(S.title, S.charKey || "");
      if (fh && fh.kind === "perCostume") return fh.fn(S.sessionChar.outfit_id);
      if (fh && fh.kind === "tabs") {
        return (settings.lastHair && settings.lastHair[S.title + ":" + S.charKey]) || null;
      }
      return null;
    }
    function currentInfoText() {
      var lines = [];
      var t = TITLES[S.title];
      var titleLine = (t ? t.label : S.title) + "（" + S.title + "）";
      var disc = S.discs[S.title];
      if (disc && disc.editionLabel) titleLine += " / " + disc.editionLabel;
      lines.push("タイトル: " + titleLine);
      var charKeyShown = S.title === "doax" ? S.charKey : fighterKeyOf(S.charKey || "");
      lines.push("キャラクター: " + charLabel() + "（" + (charKeyShown || S.charKey || "") + "）");
      var rec = S.sessionChar;
      if (rec) {
        var group = S.title !== "doax" ? hairGroupOf(rec, rec.outfit_id) : null;
        lines.push("衣装番号: " + (group ? group[0] : rec.outfit_id));
        lines.push("衣装ID（実データ）: " + rec.outfit_id);
        if (rec.title) lines.push("衣装名: " + rec.title);
        var stem = rec.stem || (S.session && S.session.stem) || "";
        lines.push("モデルstem: " + (stem || "なし"));
        lines.push("髪型: " + (currentHairLabel() || "なし"));
      }
      var clip = curClip();
      if (clip) {
        var tick = Math.floor(S.tick) || 0;
        lines.push("モーション: " + pad(clip.slot, 3) + "-" + pad(tick, 3) + "（フレーム " + (tick + 1) + " / " + clip.frames + "）");
      } else {
        lines.push("モーション: なし");
      }
      return lines.join("\n");
    }
    var copyInfoTimer = null;
    function copyCurrentInfo() {
      if (!S.charKey || !S.sessionChar) { setStatus("キャラクターを選んでください。"); return; }
      var text = currentInfoText();
      function done() {
        var btn = $("railCopyInfo");
        var icoCopy = $("icoCopyInfo"), icoDone = $("icoCopyDone");
        if (icoCopy) icoCopy.hidden = true;
        if (icoDone) icoDone.hidden = false;
        if (btn) btn.classList.add("copy-done");
        if (copyInfoTimer) clearTimeout(copyInfoTimer);
        copyInfoTimer = setTimeout(function () {
          if (icoCopy) icoCopy.hidden = false;
          if (icoDone) icoDone.hidden = true;
          if (btn) btn.classList.remove("copy-done");
          copyInfoTimer = null;
        }, 1500);
        setStatus("現在の表示情報をコピーしました。");
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { copyTextFallback(text); done(); });
      } else { copyTextFallback(text); done(); }
    }
    /* Re-pose an already-shown view at the registered default —
       the cached-display path, whose stored GLB was baked at the
       pose current when the entry was written. Same mechanism a
       seek uses: restore the session lazily, then patch the new
       frame into the displayed model. No-op without a
       registration. */
    function applyRegisteredPoseToView() {
      var rp = registeredPose();
      if (!rp && S.pendingRestore && poseDefaultFor(S.title, S.charKey)) {
        /* Same stored-catalog hazard as finishStateRestore: a
           registration that does not resolve against the cache
           entry's stored catalog is retried against the real
           catalog of the session rebuilt from the stored bytes. */
        ensureSession();
        rp = registeredPose();
      }
      if (!rp) return;
      S.playlist = playlistFrom(rp.index);
      S.clipPos = 0;
      S.tick = rp.tick;
      S.lastFrame = -1;
      /* Speedup (2026-12-08): when the registered pose is exactly
         the pose baked into the cached GLB on screen, the view
         already shows it — skip the session restore and the frame
         patch entirely; the session stays lazily unrestored until
         an interaction actually needs it. */
      if (!bakedPoseMatches(rp.slot, rp.tick)) {
        ensureSession();
        renderFrame();
      }
      updateSeekUI();
      updateControlStates();
    }
    function setLoading(label, pct) {
      var ov = $("loadingOverlay");
      if (label == null) { ov.hidden = true; return; }
      ov.hidden = false;
      $("loadingLabel").textContent = label;
      $("loadingFill").style.width = (pct == null ? 0 : pct) + "%";
      $("loadingPct").textContent = pct == null ? "…" : Math.round(pct) + "%";
    }

    /* ================= error log (server-side history) =================
       Every failure is appended (never overwritten) to this space's
       server-side storage with its time, the title/character in use, the
       processing stage (the pipeline tags errors with e.stage), the
       message and the full stack trace, so the full log can be read back
       through the space's actions. An in-memory mirror backs the
       synchronous reads below; sending is fire-and-forget, so a failed
       send never breaks the app. Viewed/copied/exported/cleared from the
       表示 dialog; nothing is shown on the main screen. */
    var ERRLOG_MAX = 200;
    var serverLogCache = [];
    function serverLogBridge() { return window.__DOAX_SERVER_LOG__ || null; }
    function refreshErrorLog() {
      var bridge = serverLogBridge();
      if (!bridge) return Promise.resolve(serverLogCache);
      return bridge.list().then(function (entries) {
        if (Array.isArray(entries)) serverLogCache = entries;
        return serverLogCache;
      }).catch(function () { return serverLogCache; });
    }
    function readErrorLog() { return serverLogCache; }
    function logError(stage, e) {
      try {
        var entry = {
          time: new Date().toISOString(),
          title: (TITLES[S.title] && TITLES[S.title].label) || S.title,
          char: S.charKey ? charLabel() : "（未選択）",
          stage: (e && e.stage) || stage || "不明",
          message: errMsg(e),
          stack: e && e.stack ? String(e.stack) : ""
        };
        serverLogCache.push(entry);
        while (serverLogCache.length > ERRLOG_MAX) serverLogCache.shift();
        var bridge = serverLogBridge();
        if (bridge) {
          try {
            var sent = bridge.append(entry);
            if (sent && sent.catch) sent.catch(function () { /* ignore */ });
          } catch (ignore2) { /* ignore */ }
        }
      } catch (ignore) { /* logging must never break the app */ }
    }
    function clearErrorLog() {
      serverLogCache = [];
      var bridge = serverLogBridge();
      if (bridge) {
        try {
          var cleared = bridge.clear();
          if (cleared && cleared.catch) cleared.catch(function () { /* ignore */ });
        } catch (ignore) { /* ignore */ }
      }
    }
    function errorLogText() {
      var list = readErrorLog();
      if (!list.length) return "エラーログはありません。";
      return list.map(function (en, i) {
        return "----- " + (i + 1) + "件目 -----\n"
          + "時刻: " + en.time + "\n"
          + "タイトル: " + en.title + "\n"
          + "キャラクター: " + en.char + "\n"
          + "処理段階: " + en.stage + "\n"
          + "エラー: " + en.message + "\n"
          + "スタックトレース:\n" + (en.stack || "（なし）");
      }).join("\n\n");
    }

    /* ================= mesh diagnostics (server-side history) =================
       The runtime lined-pair census's reports of what it
       measured on this device's ISO (pipeline.js sends one per
       DOA2U costume session with no table entry: per object /
       subset / texture — pair tallies, normal-vs-facing
       statistics, marked repairs, and whether they fired at
       bake). Stored server-side like the error log, read back
       here and through the space's listMeshDiagnostics action,
       so the next fix for a defect like bas05's belly band is
       chosen from measurements, not from another guess. */
    var meshDiagCache = [];
    function refreshMeshDiag() {
      var bridge = serverLogBridge();
      if (!bridge || !bridge.listMeshDiagnostics) return Promise.resolve(meshDiagCache);
      return bridge.listMeshDiagnostics().then(function (entries) {
        if (Array.isArray(entries)) meshDiagCache = entries;
        return meshDiagCache;
      }).catch(function () { return meshDiagCache; });
    }
    function readMeshDiag() { return meshDiagCache; }
    function clearMeshDiag() {
      meshDiagCache = [];
      var bridge = serverLogBridge();
      if (bridge && bridge.clearMeshDiagnostics) {
        try {
          var cleared = bridge.clearMeshDiagnostics();
          if (cleared && cleared.catch) cleared.catch(function () { /* ignore */ });
        } catch (ignore) { /* ignore */ }
      }
    }
    function meshDiagText() {
      var list = readMeshDiag();
      if (!list.length) return "メッシュ診断レポートはまだ記録されていません。";
      return list.map(function (en, i) {
        return "----- " + (i + 1) + "件目 -----\n"
          + "時刻: " + en.time + "\n"
          + "タイトル: " + en.title + "\n"
          + "キャラクター: " + en.char + "\n"
          + "stem: " + en.stem + "\n\n"
          + en.report;
      }).join("\n\n");
    }
    function openMeshDiagDialog() {
      renderMeshDiagDialog();
      refreshMeshDiag().then(function () {
        if (!$("backdrop").hidden && $("dlgTitle").textContent === "メッシュ診断") renderMeshDiagDialog();
      });
    }
    function renderMeshDiagDialog() {
      var list = readMeshDiag();
      openDialog("メッシュ診断");
      var body = $("dlgBody");
      var actions = document.createElement("div");
      actions.className = "log-actions";
      var btnCopy = document.createElement("button");
      btnCopy.type = "button"; btnCopy.className = "btn"; btnCopy.textContent = "全文をコピー";
      btnCopy.disabled = !list.length;
      btnCopy.addEventListener("click", function () {
        var text = meshDiagText();
        function done() { btnCopy.textContent = "コピーしました"; }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () { copyTextFallback(text); done(); });
        } else { copyTextFallback(text); done(); }
      });
      var btnSave = document.createElement("button");
      btnSave.type = "button"; btnSave.className = "btn"; btnSave.textContent = "ファイルに保存";
      btnSave.disabled = !list.length;
      btnSave.addEventListener("click", function () {
        downloadBlob(new Blob([meshDiagText()], { type: "text/plain;charset=utf-8" }), "doax-mesh-diagnostics.txt");
      });
      var btnClear = document.createElement("button");
      btnClear.type = "button"; btnClear.className = "btn"; btnClear.textContent = "レポートを消去";
      btnClear.disabled = !list.length;
      var armed = false;
      btnClear.addEventListener("click", function () {
        if (!armed) { armed = true; btnClear.textContent = "本当に消去する"; return; }
        clearMeshDiag();
        openMeshDiagDialog();
      });
      actions.appendChild(btnCopy); actions.appendChild(btnSave); actions.appendChild(btnClear);
      body.appendChild(actions);
      if (!list.length) {
        var empty = document.createElement("div");
        empty.className = "dialog-empty";
        empty.textContent = "記録はまだありません（テーブル未収載のDOA2U衣装を開くと、その衣装のcensus実測が1件記録されます）";
        body.appendChild(empty);
        return;
      }
      list.slice().reverse().forEach(function (en) {
        var entry = document.createElement("div");
        entry.className = "log-entry";
        var head = document.createElement("div");
        head.className = "log-head";
        var when = en.time;
        try { when = new Date(en.time).toLocaleString("ja-JP"); } catch (e) { /* keep ISO */ }
        head.textContent = when + "／" + en.title + "／" + en.char + "／" + en.stem;
        var pre = document.createElement("pre");
        pre.className = "log-pre";
        pre.textContent = en.report;
        entry.appendChild(head); entry.appendChild(pre);
        body.appendChild(entry);
      });
    }

    /* ================= IndexedDB (FileSystemFileHandle persistence) ================= */
    /* One shared connection for every store access: opening a
       fresh connection per get/put made bulk readers (the
       closet's rack-image pass walks hundreds of keys) pay an
       open handshake per item. A failed open clears the memo so
       the next caller retries. */
    var idbConn = null;
    function idbOpen() {
      if (!idbConn) {
        idbConn = new Promise(function (res, rej) {
          var req = indexedDB.open("doax-viewer", 3);
          req.onupgradeneeded = function () {
            var db = req.result;
            if (!db.objectStoreNames.contains("handles")) db.createObjectStore("handles");
            if (!db.objectStoreNames.contains("cache")) db.createObjectStore("cache");
            /* v3: rack thumbnails get their own store. They used
               to share "cache" with the converted-result cache,
               so they were invisible to its stats / LRU eviction
               yet were wiped by its clear. Existing cthumb*
               entries are MOVED (not copied-then-dropped blindly:
               each key is put into "thumbs" and deleted from
               "cache" inside this same upgrade transaction), so
               an upgrade loses no kept image. */
            if (!db.objectStoreNames.contains("thumbs")) db.createObjectStore("thumbs");
            if (req.transaction && db.objectStoreNames.contains("cache")) {
              var upCache = req.transaction.objectStore("cache");
              var upThumbs = req.transaction.objectStore("thumbs");
              var curReq = upCache.openCursor();
              curReq.onsuccess = function () {
                var cur = curReq.result;
                if (!cur) return;
                if (typeof cur.key === "string" && cur.key.indexOf("cthumb") === 0) {
                  upThumbs.put(cur.value, cur.key);
                  upCache.delete(cur.key);
                }
                cur.continue();
              };
            }
          };
          req.onsuccess = function () { res(req.result); };
          req.onerror = function () { rej(req.error); };
        });
        idbConn.catch(function () { idbConn = null; });
      }
      return idbConn;
    }
    function idbSet(key, value) {
      return idbOpen().then(function (db) {
        return new Promise(function (res, rej) {
          var tx = db.transaction("handles", "readwrite");
          tx.objectStore("handles").put(value, key);
          tx.oncomplete = res; tx.onerror = function () { rej(tx.error); };
        });
      });
    }
    function idbGet(key) {
      return idbOpen().then(function (db) {
        return new Promise(function (res, rej) {
          var req = db.transaction("handles").objectStore("handles").get(key);
          req.onsuccess = function () { res(req.result || null); };
          req.onerror = function () { rej(req.error); };
        });
      });
    }
    function idbCacheGet(key) {
      return idbOpen().then(function (db) {
        return new Promise(function (res, rej) {
          var req = db.transaction("cache").objectStore("cache").get(key);
          req.onsuccess = function () { res(req.result || null); };
          req.onerror = function () { rej(req.error); };
        });
      });
    }
    function idbCachePut(key, value) {
      return idbOpen().then(function (db) {
        return new Promise(function (res, rej) {
          var tx = db.transaction("cache", "readwrite");
          tx.objectStore("cache").put(value, key);
          tx.oncomplete = res; tx.onerror = function () { rej(tx.error); };
        });
      });
    }
    function idbCacheDelete(key) {
      return idbOpen().then(function (db) {
        return new Promise(function (res, rej) {
          var tx = db.transaction("cache", "readwrite");
          tx.objectStore("cache").delete(key);
          tx.oncomplete = res; tx.onerror = function () { rej(tx.error); };
        });
      });
    }
    function idbThumbGet(key) {
      return idbOpen().then(function (db) {
        return new Promise(function (res, rej) {
          var req = db.transaction("thumbs").objectStore("thumbs").get(key);
          req.onsuccess = function () { res(req.result || null); };
          req.onerror = function () { rej(req.error); };
        });
      });
    }
    function idbThumbPut(key, value) {
      return idbOpen().then(function (db) {
        return new Promise(function (res, rej) {
          var tx = db.transaction("thumbs", "readwrite");
          tx.objectStore("thumbs").put(value, key);
          tx.oncomplete = res; tx.onerror = function () { rej(tx.error); };
        });
      });
    }
    function idbCacheClear() {
      return idbOpen().then(function (db) {
        return new Promise(function (res, rej) {
          var tx = db.transaction("cache", "readwrite");
          tx.objectStore("cache").clear();
          tx.oncomplete = res; tx.onerror = function () { rej(tx.error); };
        });
      });
    }

    /* ================= converted-data cache (on-device only) =================
       One entry per (ISO identity, character, outfit): the converted
       result itself — the display GLB of the frame the entry was opened
       at, the character record and the parsed motion catalog — plus the
       finished conversion inputs (for DOAX the executable + the five
       extracted assets; for the fighting titles the executable, the
       restored model/CAT bytes and the personal/common motion-bank
       bytes). A hit shows the stored GLB directly: no session is built
       and no conversion pipeline runs at all. The session is restored
       lazily from the stored finished bytes only when the user starts
       playback or seeks (never from the ISO). Nothing derived from an
       ISO ever leaves the device. The ISO identity is the edition
       label + the XBE SHA-256 used for title identification + the ISO
       file size, so a different or changed ISO file can never be served
       another file's cache. Entries are also held in memory for instant
       re-selection within a session. Bounded: oldest entries are
       evicted past the caps below, and the 表示 dialog can clear the
       whole cache. */
    var CACHE_INDEX_KEY = "doax-viewer-cache-index-v2";
    var CACHE_MAX_BYTES = 300 * 1024 * 1024;
    var CACHE_MAX_ENTRIES = 40;
    var memCache = {};
    var cacheClearArmed = false;
    function cacheIndexLoad() {
      try {
        var raw = localStorage.getItem(CACHE_INDEX_KEY);
        var list = raw ? JSON.parse(raw) : [];
        return Array.isArray(list) ? list : [];
      } catch (e) { return []; }
    }
    function cacheIndexSave(list) {
      try { localStorage.setItem(CACHE_INDEX_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ }
    }
    function cacheStats() {
      var list = cacheIndexLoad();
      var bytes = list.reduce(function (s, e) { return s + (e.size || 0); }, 0);
      return { count: list.length, bytes: bytes };
    }
    function cacheEntrySize(entry) {
      var total = 0;
      function add(v) {
        if (!v) return;
        if (v.byteLength != null) { total += v.byteLength; return; }
        if (Array.isArray(v)) { v.forEach(add); return; }
        if (typeof v === "object") Object.keys(v).forEach(function (k) { add(v[k]); });
      }
      add(entry);
      return total;
    }
    function cacheTouch(key, size) {
      var list = cacheIndexLoad().filter(function (e) { return e.key !== key; });
      list.push({ key: key, size: size || 0, at: Date.now() });
      /* Evict oldest-first until within caps (the just-written entry,
         now last, is kept unless it alone exceeds the byte cap). */
      var evict = [];
      var total = list.reduce(function (s, e) { return s + (e.size || 0); }, 0);
      while (list.length > 1 && (list.length > CACHE_MAX_ENTRIES || total > CACHE_MAX_BYTES)) {
        var old = list.shift();
        total -= old.size || 0;
        evict.push(old.key);
      }
      cacheIndexSave(list);
      evict.forEach(function (k) {
        delete memCache[k];
        idbCacheDelete(k).catch(function () { /* ignore */ });
      });
    }
    function cacheGet(key) {
      if (memCache[key]) {
        cacheTouch(key, cacheEntrySize(memCache[key]));
        return Promise.resolve(memCache[key]);
      }
      return idbCacheGet(key).then(function (entry) {
        if (entry) { memCache[key] = entry; cacheTouch(key, cacheEntrySize(entry)); }
        return entry || null;
      }).catch(function () { return null; });
    }
    function cachePut(key, entry) {
      memCache[key] = entry;
      var size = cacheEntrySize(entry);
      cacheTouch(key, size);
      idbCachePut(key, entry).catch(function () { /* quota etc.: cache is best-effort */ });
    }
    function clearConvertedCache() {
      /* Only the "cache" store (converted results) is cleared.
         Rack thumbnails live in their own "thumbs" store since
         IDB v3 and survive this clear; they are also kept as
         space assets server-side, so nothing is lost either way. */
      memCache = {};
      cacheIndexSave([]);
      return idbCacheClear().catch(function () { /* ignore */ });
    }
    function isoKeyOf(titleId) {
      var d = S.discs[titleId];
      return d && d.isoKey ? d.isoKey : null;
    }
    /* Key version v4: v3 entries were baked while unbound-`this`
       callbacks in the cloth constructors threw under strict mode and
       the failures were swallowed, so DOA3 kas06-16/kor09 skirt
       clearance (SkirtContact) never ran and any cloth whose contacts
       use the extended frame bones was dropped entirely; their GLBs
       show the unexpanded skirt / un-simulated cloth. Never serve
       them again. (v3 itself replaced v2, whose DOA3 hair/cloth
       values were written into the mirrored mesh unreflected.) */
    function doaxCacheKey(isoKey, charKey, outfitId) {
      return "v4|doax|" + isoKey + "|" + charKey + "|" + outfitId;
    }
    /* Fighting key v48: v47 GLBs cull DOA2U バース衣装05
       (bas05)'s belly-band pair on its measured subsets, but
       the band stays inverted on device — bright white from
       the front, grey from the back, the far side's lining
       showing through the culled near side. The band's pair
       is wound inside-out against its authored normals, so
       culling alone shows the wrong sheet. The census now
       audits each pair sheet's geometric facing against its
       authored vertex normals and bakeFrame writes the
       subsets it flags un-reversed at emit time, turning
       their front faces back onto the authored normals
       before the same culling runs; pairs whose facings
       agree with their normals (aya09's skirt included)
       bake exactly as v47. Never serve v47 again. (v47:
       v46 GLBs take the runtime lined-pair
       census's word at object-wide texture granularity for
       DOA2U バース衣装05 (bas05): every subset drawn with a
       paired texture is one-sided, and a pair is qualified
       against the textures' object-wide totals. On device the
       jacket then read right except around the belly, where
       the colors stayed inverted (the user's re-report: only
       the belly area, possibly its upper and lower parts
       swapped). The census now qualifies pairs per subset pair
       — the granularity the offline censuses always tallied —
       and carries the measured subsets into the culling, so a
       regional sub-pair outvoted by the object-wide totals is
       culled on its own subsets and a single-sheet subset that
       merely shares a paired texture keeps its double-sided
       material; a pair that qualifies only object-wide keeps
       the v46 treatment. Entered stems keep the table exactly.
       Never serve v46 again. (v46: v45 GLBs bake DOA2U バース
       衣装05 (bas05) — a costume with no ULTIMATE_LINED_SKIRTS
       entry — with its jacket's coincident exterior/lining
       sheets both double-sided, so the lining's color showed
       on the outside (reported as the upper-garment problem
       at motion 000 tick 0). The runtime census behind v45
       read only the session's cloth objects, and a jacket is
       an ordinary skinned object (the table's own jacket
       entries are objs 0 / 2 / 4 / 9), so it could never see
       one; the census now reads every object of the rest
       mesh. Entered stems keep the table exactly and
       pair-less costumes are unchanged. Never serve v45
       again. (v45: v44 GLBs bake DOA2U あやね衣装09
       (aya09) — a Disc2Skirt costume with no
       ULTIMATE_LINED_SKIRTS entry — with its skirt's coincident
       exterior/lining sheets both double-sided, so the lining's
       color showed on the outside (reported at motion 041
       tick 34). The bake now runs the coincident-pair census
       on the rest mesh of any DOA2U cloth costume the table
       does not list and one-sides a substantial pair's
       materials on its own object, exactly as a table entry
       does; entered stems and pair-less skirts are unchanged.
       Never serve v44 again.
       (v44: v43 GLBs run the strand depenetration
       solver on Helena's hel05 / hel07 chest cords, which made
       those two outfits bake several times slower than every
       other outfit on device (the playback slowdown the user
       reported). Per the user's decision the cords no longer
       run any penetration solve at all: a plain gravity drape
       keeps the sewn root end at its skinned position and
       hangs each cross-section ring straight down at its
       entry spacing, keeping the ring's cross-section offsets
       — root fixed, lengths kept, no body readings, cost
       linear in the cord's size. Full non-penetration is
       explicitly not promised for these cords any more; the
       measured bake time is back at the level of outfits the
       pass does not touch (see DATA-PLAN). The solver itself
       still runs for the other gate-admitted costumes
       (DOA3 Kasumi's skirt panels, DOA3 Tina outfit 3).
       Never serve v43 again.
       (v43: v42 GLBs carry the first real-surface
       pass, whose crossing cycles scan the whole candidate
       surface every round (the device slowdown reported for
       hel05 / hel07 only) and whose pointwise stages cannot move
       a cord section threaded through the torso or sandwiched
       under the dress shells. The pass now serves its crossing
       tests from a spatial grid and adds a budgeted particle
       resolve stage (rigid cluster moves along the crossed
       walls and along their tangents, parity ray exits, verified
       escapes, best-checkpoint arbitration against the
       stage-entry state), cutting the named worst frames' deep
       crossings by 60-100% and the two outfits' bake times by
       roughly 2-4x in the build VM (see DATA-PLAN). Never serve
       v42 again.
       (v42: v41 GLBs bake Helena's hel05 / hel07
       chest cords against a phantom body surface — the strand
       depenetration built its triangles from consecutive position
       triples, but fighting parts are indexed meshes whose real
       triangles live in their subsets' index lists, so the pass
       projected the cords out of a surface that is not the
       rendered one and the cords kept crossing the real surface
       (measured against the real triangles at motion 605 frame
       116: 107 of obj 9's 312 triangles crossing, 64 vertices
       inside — reported on device as still penetrating, in 605
       and in motions beyond 603 / 605). The pass now builds the
       real indexed surface, adds a triangle-crossing elimination
       stage (push rounds and settles in cycles, landings verified
       against the surface, per-vertex travel in the stage capped
       at 6 cm, and a do-no-harm check that discards a cycle
       result measuring worse than the state it started from),
       and re-shades over the real faces. Measured with
       the real triangles at the reported frames (603 frame 102,
       605 frame 116, both outfits): zero cord triangles cross the
       body and no vertex sits inside the body volume (generalized
       winding = 0); four obj-9 vertices at 605 frame 116 still
       read 2.3 mm inside against the nearest surface, the
       curved-landing residue class. Other motions improve but
       are not all penetration-free yet — deep-fold and
       through-torso frames keep residual crossings (see
       DATA-PLAN). Never serve v41 again.)
       (v41: v40 GLBs bake Helena's hel05 / hel07
       chest cords unprojected whenever the session's first baked
       frame was not a hanging-straight pose — the strand
       depenetration gate read world-axis spans off that one frame
       and locked its verdict in, so a swung cord's thickened axis
       box failed the gate and no frame of the session was ever
       projected (motion 605 frame 116 reported still penetrating
       on device). The gate now reads oriented (PCA) spans and is
       re-evaluated while it has admitted nothing, and a verified
       escape stage frees the vertices the pointwise projection
       leaves wedged between two walls (motion 603 ticks 345 /
       445). Never serve v40 again.
       (v39: v38 char records predate DOA3 かすみ's
       kas10 costume (outfit 10) and DOA3 ヒトミ's kor07 costume
       (outfit 7) — menu-external pairs the executable's costume-ID
       table registers but its menu tables never list, appended at
       the end of each list by fightingWardrobe: a v38 entry's
       stored outfits / hairGroups have no place for them, so the
       costumes would stay missing from the picker on every cached
       open — the same failure the v35 bump fixed for hks00. The
       baked GLBs are unchanged; only the stored records must be
       rebuilt. Never serve v38 again.
       (v38: v37 GLBs bake DOA2U かすみ衣装80
       (hks00) with a rigid chest and a rigid ponytail — the
       costume carries no chest record of its own and three of
       its head strands carry a spine (bone 23) contact the
       fighting hair whitelist never admitted. The chest now
       runs on the DOAX body vks00's authored shapes transferred
       by measured vertex correspondence (Hks00Chest in
       pipeline.js) under DOA2U's own spring coefficients, and
       the hair simulation admits bone 23 for this stem only, so
       both secondaries move in the bake. Never serve v37 again.
       (v37: v36 GLBs bake DOA2U かすみ衣装80
       (hks00) with its upper-body skin pieces (obj 39 / 21 / 6 /
       24, and the chest / pelvis / head they sew to) centimetres
       apart — hks00's CAT carries its own skeleton offsets table
       (a kind-8 main-section descriptor; the only one in the
       catalog) and its skin is authored against that chained rig,
       but the bake used the XBE's folded fighting table, whose
       zeroed spine / neck / shoulder steps tore every upper-body
       seam. The session now evaluates hks00 on its CAT table, so
       the baked geometry changes. Never serve v36 again.
       (v36: v35 GLBs bake DOA2U かすみ衣装80
       (hks00) with its shoulder palette patches (obj 6 / 24)
       stretched to the floor, its obj 18 / 36 arm ornaments left
       at the origin, its toe joint strips (obj 13 / 31) stretched
       across the scene, and the ankle joint objects (obj 5 / 23)
       squashed into the ankle — the fighting pose bank never
       placed bones 18 / 19 / 22 / 23 / 30 / 31, which only
       hks00's data reads, and its two flags-0x09 joint records
       are the class the game's own static bend skips. The pose
       bank now derives those bones and the parser skips those
       records, so the baked geometry changes. Never serve v35
       again.
       (v35: v34 char records predate DOA2U かすみ's
       hks00 costume (outfit 80, appended at the end of her costume
       list by fightingWardrobe): a v34 entry's stored hairGroups
       has no group for it, so the costume would stay missing from
       the picker on every cached open — the same failure the
       v4 -> v5 bump fixed for hairGroups themselves. The baked
       GLBs are unchanged; only the stored records must be rebuilt.
       Never serve v34 again. (v34: v33 GLBs bake DOA3 クリスティ
       衣装3・4 (gok03/gok04) with the obj-3 skirt's coincident
       exterior / lining pair (tex40/41 — one sheet tessellated
       along opposite quad diagonals, so the exact-triangle
       census missed it) and DOA3 エレナ衣装0 (hik00) with the
       obj-4 skirt's pair (tex49/50) and the obj-10 / 23 side
       panels' pairs (tex54/19) all double-sided — those stems
       were missing from LINED_SKIRTS, so the coincident lining
       showed through on the outside and the skirts read as
       their lining. The measured pairs are in the table now;
       their authored normals already read exterior-out /
       lining-in and the conditional re-wind is a no-op on
       them, so only the one-sided materials take effect.
       Never serve v33 again. (v33: v32 GLBs bake DOA3 エレナ
       衣装2 (hik02) with the dress's coincident exterior /
       lining pairs (obj 3: 47/48; obj 9 / 22: 52/19),
       DOA3 ヒトミ衣装10 (kor10) with the obj-1 jacket's
       pairs (32・33・21/22) and DOA3 クリスティ衣装1・2
       (gok01/gok02) with the obj-0 jacket's pairs
       (24・25・26/46) all double-sided — those stems were
       missing from LINED_SKIRTS, so the coincident lining
       showed through on the outside. The measured pairs
       are in the table now; their authored normals already
       read exterior-out / lining-in, and in the bake the
       conditional re-wind flips only the few lining
       triangles aligned with the exterior, so the final
       GLBs read exterior-out / lining-in under the
       one-sided materials. (gok03 / gok04 were
       measured the same way: no coincident pair, exact or
       offset, exists in their models, so they take no
       entry.) Never serve v32 again. (v32: v31 GLBs bake DOA2U ヒトミ
       衣装4 (kor04) with the obj-2 jacket's exterior
       (tex17・18・19) and lining (tex20) both
       double-sided — that stem was missing from
       ULTIMATE_LINED_SKIRTS, so the coincident lining
       showed through on the outside and the jacket read
       as its lining. The measured pair is in the table
       now (kor04 obj 2: 17・18・19/20; one panel swaps
       the roles, which the texture-set culling handles
       because each subset renders from its own wound
       side); its retail winding already agrees with the
       authored normals, so only the one-sided materials
       take effect. Never serve v31 again. (v31: v30 GLBs bake DOA2U エレナ
       衣装0・3・8 (hel00/hel03/hel08) with the obj-1
       skirt's exterior and lining both double-sided —
       those stems were missing from
       ULTIMATE_LINED_SKIRTS, so the coincident lining
       showed through on the outside and the skirt read
       as its lining. The measured pairs are in the table
       now (hel00 obj 1: 25/26; hel03 obj 1: 26・27/28;
       hel08 obj 1: 12・13/18); their retail winding
       already agrees with the authored normals, so only
       the one-sided materials take effect. Never serve
       v30 again. (v30: v29 GLBs bake DOA2U ティナ
       衣装6 (tin06) with the obj-9 jacket's exterior
       (tex31・32・34) and lining (tex35) both
       double-sided — that stem was missing from
       ULTIMATE_LINED_SKIRTS, so the coincident lining
       showed through on the outside and the jacket read
       as its lining. The measured pair is in the table
       now (tin06 obj 9: 31・32・34/35); its retail
       winding already agrees with the authored normals,
       so only the one-sided materials take effect. Never
       serve v29 again.) (v29: v28 GLBs bake DOA2U あやね
       衣装1 (aya01) with the obj-1 skirt sheet's exterior
       (tex24, white) and lining (tex26, dark purple) both
       double-sided, and 衣装4 (aya04) with the obj-0
       jacket's two exterior/lining pairs (22/25, 24/26)
       both double-sided — those stems were missing from
       ULTIMATE_LINED_SKIRTS, so the coincident lining
       showed through on the outside: aya01's skirt read
       purple instead of white, and aya04's jacket read as
       its lining. The measured pairs are in the table now
       (aya01 obj 1: 24/26; aya04 obj 0: 22/25 and 24/26
       in the multi-pair form); their retail winding
       already agrees with the authored normals, so only
       the one-sided materials take effect. Never serve
       v28 again. (v28: v27 sessions bind idle-blink eyelids
       only for DOA2U かすみ; v28 binds them for every DOA2U and
       DOA3 costume whose CAT carries eyelid shapes (all but
       ザック, whose data has none), so a v27 entry's restored
       session would keep the character blink-less. Never serve
       v27 again. (v27: v26 GLBs bake DOA2U レオン
       衣装2 (leo02) with the obj-0 long coat's exterior and
       lining both double-sided — that stem was missing from
       ULTIMATE_LINED_SKIRTS, so the coincident lining showed
       through on the outside. The measured pair is in the table
       now (leo02 obj 0: 9・10・11/18); its retail winding
       already agrees with the authored normals, so only the
       one-sided materials take effect. Never serve v26 again.
       (v26: v25 GLBs bake DOA2U アイン
       衣装4・5・6 (ein04/ein05/ein06) with the obj-4
       jacket's exterior and lining both double-sided — those
       stems were missing from ULTIMATE_LINED_SKIRTS, so the
       coincident lining showed through on the outside. The
       measured pairs are in the table now (ein04: 23・25/26,
       ein05: 26・28・29/35, ein06: 21・22・23/26 and 38/40
       in the multi-pair form); their retail winding already
       agrees with the authored normals, so only the one-sided
       materials take effect. Never serve v25 again.
       (v25: v24 GLBs bake DOA3 ブラッド・ウォン
       衣装1・2・3・4 (sui01/sui02/sui03/sui04) with the apron's
       exterior and lining both double-sided — those stems were
       missing from LINED_SKIRTS, so the coincident lining showed
       through on the outside and the apron read in the lining's
       color (the dark red of tex42/43 on sui03/sui04). The
       measured pairs are in the table now (sui03 obj 2:
       38・39/42, sui04 obj 2: 39・40/43, sui01・sui02 obj 9:
       39/40); the pairs are coincident opposite-wound pairs,
       so only the one-sided materials take effect (the
       conditional re-wind leaves sui03/sui04 untouched and
       flips one near-degenerate lining triangle of 185 on
       sui01/sui02, which reads inward after the flip). sui00
       stays out: its two panels swap the
       exterior/lining roles between tex34 and tex35, which the
       texture-keyed form cannot express. Never serve v24 again.
       (v24: v23 GLBs bake the frame shown right
       after a cloth reset (motion pick, seek, loop rewind) in the
       solver's cold-start state — the first step after a reset
       skips the column-limit constraint and the particle history
       is unsettled, so on DOA3 ブラッド・ウォン衣装3・4
       (sui03/sui04, motion 000 frame 0) the sleeves sat up to
       0.153 m and the apron up to 0.291 m away from their settled
       drape and the cuff hung below the wrist in the still view.
       The solver is unchanged (it matches the original); the
       reset branch in advanceSecondary now steps every cloth 45
       extra times on the displayed frame's worlds before the
       normal sequential stepping — the measured convergence
       point (sleeves 0.000 m, apron at most 0.002 m from the
       settled reference) — for every stem sharing that branch.
       Sequential playback is untouched. Never serve v23 again.
       (v23: v22 GLBs bake DOA2U ジャン・リー
       衣装0・1・4・7 (jan00/jan01/jan04/jan07) with the obj-0
       jacket's exterior and lining both double-sided — those
       stems were missing from ULTIMATE_LINED_SKIRTS, so the
       coincident lining showed through on the outside. The
       measured pairs are in the table now (jan04: 6・7・8/11,
       jan07: 10・11・12/15, jan00・jan01: 6/10, 7/11, 8/12 in
       the multi-pair form); their retail winding already agrees
       with the authored normals, so only the one-sided
       materials take effect. Never serve v22 again.
       (v22: v21 GLBs bake DOA3 あやね衣装3
       (aya03) with its obj-3 skirt's lined pair inverted —
       end-to-end reproduction on the real ISO bytes with the
       shipped code showed the absolute orientation pass in
       linedSkirtMesh flips every pair triangle, and in this
       bake chain that flip lands as a straight inside/out
       reversal (lining outward, exterior inward). aya04 read
       correctly only because the v20 pass extension and the
       v21 blanket re-wind cancelled each other; kas06, which
       never took the pass, was correct. The pass no longer
       applies to obj 3 for either stem and the v21 re-wind
       block is removed with it, so both skirts keep the
       relative-pass result; the LINED_SKIRTS values, the
       one-sided culling, and the obj-1 blazer handling are
       unchanged. Never serve v21 again.
       (v21: v20 GLBs bake DOA3 あやね衣装4
       (aya04) with its obj-3 skirt still reading inside out on
       device even after the v20 absolute orientation pass. On
       the user's instruction, linedSkirtMesh now simply reverses
       that pair's winding relative to the v20 output — every
       triangle of the tex11/13 exterior and tex12 lining
       subsets is re-wound the other way — scoped to aya04
       obj 3 only; aya03 and every other costume bake
       byte-identically, and the LINED_SKIRTS values and the
       one-sided culling are unchanged. Never serve v20 again.
       (v20: v19 GLBs bake DOA3 あやね衣装4
       (aya04) with its obj-3 skirt's lined pair unflipped — the
       absolute orientation pass in linedSkirtMesh was gated to
       aya03 only, so under cullSkirtBackfaces' one-sided
       materials the lining rendered outside and the skirt read
       inside out. aya04 is the same uniform as aya03 in another
       colorway and its obj-3 data measures identically oriented,
       so it takes the same branch now; the cull itself already
       reached tex11/12/13 (plain-number subset keys, verified on
       the real model bytes with the shipped code). Never serve
       v19 again.
       (v19: the DOA3 ayane blazer on/off trial is
       removed (on-device check showed the under-layer is only
       partly modelled, so the feature was cancelled). v18 char
       records carry outfitStems, the per-costume stem map that
       existed only for that trial's row identification; records
       no longer carry it. The GLB bakes are unchanged. Never
       serve v18 again.
       (v18: v17 char records carry no outfitStems,
       so the outfit picker cannot tell which rows are aya03 /
       aya04 and the blazer on/off trial could never offer its
       toggle on a cached view. The GLB bakes themselves are
       unchanged — the blazer exclusion is display-side — but
       the records must be rebuilt with the stems. Never serve
       v17 again.
       (v17: v16 GLBs bake DOA3 あやね衣装3・4
       (aya03/aya04) with the obj-1 blazer's exterior and lining both
       double-sided — the blazer carries two exterior/lining pairs on
       one object, which LINED_SKIRTS' single-pair form could not
       express, so those pairs were missing from the table, and
       aya04's obj-3 skirt pair was missing as well; the linings'
       color covered the exteriors. The measured pairs are in the
       table now (aya03 blazer: 32/33 and 35/36; aya04 blazer: 33/34
       and 36/37; aya04 skirt: 11・13/12); their retail winding
       already agrees with the authored normals, so linedSkirtMesh's
       conditional re-wind is a no-op on them and only the one-sided
       materials take effect. Never serve v16 again.
       (v16: v15 GLBs bake DOA3 かすみ衣装2・3・4
       (kas06/07/08, kas11-16) with the obj-6 skirt's exterior and
       lining both double-sided — those stems were missing from
       LINED_SKIRTS, so the coincident exterior/lining pair had no
       per-surface culling and the lining's color covered the
       exterior's pattern. The measured exterior/lining texture
       pairs are in the table now (kas06: 35/36, kas07: 37/38,
       kas08: 36/37, kas11・14: 29/30, kas12・13・15・16: 30/31);
       their retail winding already agrees with the authored
       normals, so linedSkirtMesh's conditional re-wind is a no-op
       on them and only the one-sided materials take effect. Never
       serve v15 again.
       (v15: v14 GLBs bake DOA3 かすみ衣装2 (kas06/07/08)
       with linedSkirtMesh's dedicated obj-6 branch applied — the
       per-panel absolute orientation pass that flipped every skirt
       triangle facing its panel centroid. Measurement on the real
       ISO showed the premise was wrong: in the native frame all 832
       of kas06's obj-6 triangles already agree with their vertex
       normals (zero winding anomalies), the exterior (tex35) and
       lining (tex36) exist as coincident opposite-wound pairs, and
       the branch flipped 80.8% of the triangles, breaking that
       exterior/lining relationship on the exterior side only. The
       branch is removed; kas06-08 obj 6 now keeps its retail
       winding like 衣装3・4 (kas11-16). Never serve v14 again.
       (v14: v13 GLBs bake DOA3 かすみ衣装2 (kas06/07/08)
       without the chest secondary deformation — those stems were
       missing from DOA3_CHEST_MODELS even though the original's
       Disc3Chest constructs them (verified on the real ISO: 46 of
       88 DOA3 models). They are in the list now, so kas06-08 bake
       with the chest applied. Never serve v13 again. (v13: v12 GLBs bake DOA3 frames with the actor's
       horizontal root travel left in, so on traveling motions the
       model walks across the scene. DOA3 now plays in place like
       DOA2U / DOAX: doa3PoseMatrices solves on a copy of the pose
       whose root horizontal channels are zeroed, so the pelvis is
       placed at (0, pose[1], 0) and the limb-target restoration
       adds zero — the recorded targets stand as authored. The
       pelvis-relative pose is unchanged; only the travel is gone. Never
       serve v12 again. (v12: v11 GLBs bake DOA3 frames whose limb targets
       were solved as absolute positions in the pelvis frame, so on
       motions with forward/backward root travel every target sits
       off by the root's horizontal displacement and the limbs read
       as pulled toward the start point. doa3PoseMatrices now adds
       the root's horizontal components back into each limb target
       channel before solving, exactly as the real game (and the
       original's tools/doa3_motion.py pose_matrices) does. Never
       serve v11 again.) (v11: v10 GLBs bake DOA3 かすみ衣装2 (kas06/07/08)
       with the SkirtContact radial expansion — the skirt frozen into
       its inflated bind-pose cone — and with the skirt object's
       retail winding, which puts the fabric's back face on the
       outside. That costume now runs through the DOA3 cloth solver
       (Disc3Skirt) on its own CAT record, exactly as 衣装3・4 do,
       and linedSkirtMesh orients its skirt panels absolutely so the
       exterior faces out. Never serve v10 again. (v10: v9 GLBs bake DOA3 かすみ衣装3 (kas11/12/13)
       with the SkirtContact radial expansion — the skirt frozen into
       its inflated bind-pose cone. That costume (the same costume as
       衣装4 in a different top color) now runs through the DOA3 cloth
       solver (Disc3Skirt) on its own CAT record, exactly as 衣装4
       does since v9. Never serve v9 again. (v9: v8 GLBs bake DOA3 かすみ衣装4 (kas14/15/16)
       with the SkirtContact radial expansion — the skirt frozen into
       its inflated bind-pose cone. That costume's skirt now runs
       through the DOA3 cloth solver (Disc3Skirt) on its own CAT
       record, as DOA2U runs the same costume, so it drapes and moves
       like fabric. Never serve v8 again. (v8: v7 GLBs bake DOA3 aya03 with the vest still
       inside out — the absolute-orientation pass judged every
       triangle against the whole object's centroid, which the
       skirt and the object's other subsets dominate, so the vest
       panel (a separate sheet in the same object) was flipped the
       wrong way and its lining kept rendering outside. The pass
       now judges each connected panel against its own centroid.
       Never serve v7 again. (v6: v5 GLBs were baked without the
       original's lined-garment treatment — the lining subset of a
       lined object (e.g. DOA3 aya03's pelvis object) kept the
       exterior's winding and both surfaces stayed double-sided, so
       the lining's color showed on the outside. v5 itself replaced
       v4, whose char records carry no hairGroups, so a v4 entry
       would keep presenting the combined (costume × hair) entries
       as separate outfits instead of one costume with a separate
       hair selection.)))))))))))))))))))))))))))))) */
    /* v51: the census gained a REGION audit (pipeline.js):
       connected areas inside one subset whose facings and
       authored normals disagree — bas05's belly area, which
       the user corrected is a region of the jacket itself,
       not a separate band part, and which every subset-level
       fix (v46–v49) was structurally unable to reach — now
       take region repairs (per-triangle normal recompute or
       winding reversal) at bake time, so v50 GLBs, which bake
       those regions unrepaired, must not be served. The bump
       also forces the fresh bake that produces the diagnostic
       report (detectLinedSkirtSpecs.lastReport) on device. */
    /* v53: DOA2U アイン衣装01 (ein01) joins
       ULTIMATE_LINED_SKIRTS (obj 4: exterior 27・28・29 /
       lining 35, the legacy form, from the on-device mesh
       diagnostic on the real ISO — see pipeline.js), so v51
       GLBs, which bake ein01's jacket lining double-sided and
       show the white band around its waist, must not be
       served. The key skips v52: that was the rolled-back
       build whose widened detection broke unrelated costumes,
       and its cached GLBs must never be served either. ein06
       is unchanged in this bump: its table entry was already
       complete, and the v51 region audit cannot fire on it —
       the census (detectLinedSkirtSpecs, the region audit's
       only caller path) runs only for stems with NO table
       entry; a listed stem's _linedAuto is [] and
       regionFixByObj stays empty (pipeline.js bakeFrame).
       bas05, which has no table entry, keeps the region audit
       exactly as in v51. */
    /* v54: ein06 (DOA2U アイン衣装06) — obj 4 alone now also
       takes the v51 region audit, on top of its unchanged
       table entry ([4, [[21, 22, 23], 26], [[38], 40]]) and
       its one-siding (see detectEin06Obj4RegionSpecs in
       pipeline.js): the flat rectangular faces on the jacket
       torso in the user's on-device screenshot are left to
       the region audit's own measured classification (winding
       reversal / normal recompute per connected region), with
       no texture or subset guessed. v53 GLBs bake ein06's
       obj 4 without any region repair, so they must not be
       served. No other stem's bake changes in this bump:
       ein01 / ein04 / ein05 keep _linedAuto = [] and bas05
       keeps the full census exactly as in v51. */
    /* v55: ein06 (DOA2U アイン衣装06) — when ein06 is opened,
       the real images of obj 4's textures (tex21–tex40) are
       now reported to the server store (pipeline.js
       extractEin06Obj4Textures / sendEin06Obj4Textures, the
       user-approved diagnostic for identifying the texture
       behind the jacket front's flat white rectangular faces
       from the actual images). The report normally rides the
       first bake, so v54 GLBs — a cache hit on one would skip
       the bake and no report would ever be sent — must not be
       served. No rendering changes in this bump: ein06's
       display, its table one-siding and the region audit are
       exactly as in v54, and no other stem changes at all.
       (A cached open under v55 also sends the same set from
       the cache entry's stored model bytes — see
       sendEin06TexturesForCachedEntry below — so later cache
       hits report too; the server upserts per texture.) */
    /* v56: ein06 (DOA2U アイン衣装06) — its obj-4 diagnostic
       report gains the per-subset bind-pose position ranges
       and the subset 27 vs 8/25 XY-overlap Z tallies (see
       formatEin06Obj4PositionSection in pipeline.js), the
       user-approved measurement for deciding the vest sheet's
       front/back relation to the jacket front panels from
       real data. The report rides the first bake (the mesh
       diagnostic has no cached-open path), so v55 GLBs — a
       cache hit on one would skip the bake and the new report
       would never be sent — must not be served. No rendering
       changes in this bump: ein06's display, its table
       one-siding, the region audit and the texture report
       are exactly as in v55, and no other stem changes. */
    /* v57: ein06 (DOA2U アイン衣装06) — obj 4 subset 27 (the
       vest, tex34) now takes a ~5 mm inward offset at bind
       pose toward the torso's vertical axis in the XZ plane
       (see applyEin06Obj4VestInset in pipeline.js), because
       the on-device diagnostic (id 33) measured the vest
       sheet and the jacket front panels (subsets 8 / 25) at
       nearly the same depth where they overlap (Z mean
       difference 0.3–3 mm), so locally forward vest
       triangles showed as white plates over the jacket.
       Skinning applies to the inset positions as before.
       v56 GLBs bake the vest at its retail depth, so they
       must not be served. No other subset, no other stem
       (ein01 / ein04 / ein05 / bas05 included), the table
       one-siding, the region audit, the texture report and
       the diagnostics are unchanged in this bump. */
    /* v58: ein06 (DOA2U アイン衣装06) — the obj 4 subset 27
       vest inset (v57) is reordered on the joints path of
       posedParts: it now applies to bendJoint's return value
       (local space, before the rigid transform) instead of
       to the freshly read mesh, because bendJoint overwrites
       its targeted vertices with the CAT-authored positions
       and erased a pre-bend inset on exactly those vertices
       (see applyEin06Obj4VestInset in pipeline.js). The
       primary and accessory paths keep their v57 order. The
       bake diagnostic's "bake時の適用" section also gains
       one line recording the inset's moved-vertex counts per
       path (expected 70 on the path that draws obj 4), so
       the firing is verifiable on device. v57 GLBs may bake
       the vest at its retail depth on the joints path, so
       they must not be served. No other subset, no other
       stem, the table one-siding, the region audit, the
       regionFixes order/conditions and the texture report
       are unchanged in this bump. */
    /* v59: ein06 (DOA2U アイン衣装06) — DIAGNOSTIC TEST,
       not a fix: obj 4 subset 27 (the vest, tex34) is hidden
       from the bake's draw entirely (see the emit loop in
       FightingSession.bakeFrame in pipeline.js), to settle
       whether the white plates on the jacket front are
       subset 27 at all. The v58 diagnostic proved the
       v57/v58 inward offset fires on all 70 vest vertices
       (primary=70) yet the display did not change. If the
       plates vanish with the vest hidden, they were subset
       27; if they remain, they are another subset and every
       operation on 27 stops. The v57/v58 inset is frozen in
       place (not removed) but cannot affect the display
       while the subset is hidden. The bake diagnostic's
       "bake時の適用" section records the hiding in one
       line. v58 GLBs bake the vest visible, so they must
       not be served. No other subset, no other stem, the
       table one-siding, the region audit, the regionFixes
       order/conditions and the texture report are unchanged
       in this bump. */
    /* v60: ein06 (DOA2U アイン衣装06) — the v59 diagnostic
       test is over: subset 27 (the vest) is restored to the
       draw (the hide is removed from bakeFrame's emit loop),
       so the display is back to the v58 state, with the
       v57/v58 inward inset still in place and untouched.
       The test settled its question on device: the white
       plates vanished with the vest hidden, so they ARE
       subset 27. ein06's obj-4 diagnostic report also gains
       a skin-weight section (see formatEin06Obj4WeightSection
       in pipeline.js): subset 27's and subsets 8/25's
       dominant-bone distributions and compositions, and the
       nearest-vertex dominant-bone match / mismatch counts,
       measured from the retail bind pose. v59 GLBs bake the
       vest hidden, so they must not be served; the bump also
       forces the fresh bake that sends the new report. No
       other subset, no other stem, the table one-siding, the
       region audit, the regionFixes order/conditions and the
       texture report are unchanged in this bump. */
    /* v61: ein06 (DOA2U アイン衣装06) — NO display change:
       the display is exactly the v60 (v58-state) display,
       the v57/v58 inward inset and every other rendering
       path untouched. ein06's obj-4 diagnostic report gains
       a depth (protrusion) section (see
       formatEin06Obj4DepthSection in pipeline.js): for each
       subset 27 (vest) triangle, the barycentric-Z
       difference against the subset 8/25 (jacket front
       panel) surface at the triangle centroid's (x, y),
       measured on the retail bind pose — compared count,
       diff > 0 count, max diff, positive-diff mean and the
       0–2 / 2–5 / 5–10 / over-10 mm distribution, plus the
       no-counterpart count. The weight section closed the
       skinning candidate (both sheets single-bone), so this
       measured protrusion is what decides any further
       adjustment. v60 GLBs are display-identical, but the
       diagnostic rides the first bake and has no cached-open
       path, so the bump forces the fresh bake that sends
       the new report. No other subset, no other stem, the
       table one-siding, the region audit, the regionFixes
       order/conditions and the texture report are unchanged
       in this bump. */
    /* v62: ein06 (DOA2U アイン衣装06) — NO display change:
       the display is exactly the v61 (v58-state) display,
       the v57/v58 inward inset and every other rendering
       path untouched. ein06's obj-4 diagnostic report gains
       an all-subset ray measurement section (see
       formatEin06Obj4RaySection in pipeline.js): for each
       subset 27 (vest) triangle, a ray from its centroid
       along its geometric normal (outward) and the reverse
       (inward) against every other subset of obj 4, first
       hit distance and subset — outward coverage count with
       max/mean distance, the protruding-triangle count
       with maximum protrusion, and the pierced-subset
       breakdown. The v61 depth section measured the vest
       behind the front panels (8/25) everywhere they
       overlap in XY, with most vest triangles outside the
       panels' range entirely, so the counterpart subset is
       now measured instead of assumed. v61 GLBs are
       display-identical, but the diagnostic rides the
       first bake and has no cached-open path, so the bump
       forces the fresh bake that sends the new report. No
       other subset, no other stem, the table one-siding,
       the region audit, the regionFixes order/conditions
       and the texture report are unchanged in this bump. */
    /* v63: ein00 + ein06 — NO display change for either
       stem: both displays are exactly the v62 displays and
       every rendering path is untouched. Two diagnostic
       additions only. (1) ein00's mesh diagnostic report
       gains a texture colour census section (see
       formatEin00TextureColorSection in pipeline.js): for
       every texture of the model, the mean R / G / B over
       all its pixels and the R・G・B ordering (the purple
       test: R and B both above G), decoded through the
       texture report's own real data path (texturePayloads
       + texDecode) — so the purple sheet's texture number
       can be read off the numbers as well as the reported
       images. (2) ein06's obj-4 ray section gains the
       positions it lacked (see formatEin06Obj4RaySection
       in pipeline.js): the centroid list (x, y, z, model
       units, 3 decimals) of the subset-27 triangles whose
       outward ray found nothing outside them, and their
       distribution against subset 27's full width / height
       (the centroids' X / Y ranges, each also as the
       percentage span of the full range) — what decides
       whether those exposed triangles are the jacket's
       legitimate front opening or a sheet poking past the
       shell. v62 GLBs are display-identical, but both
       diagnostics ride the first bake and have no
       cached-open path, so the bump forces the fresh bake
       that sends the new reports. readMesh, the census,
       the one-siding, the inward inset, the table, and
       every other stem are unchanged in this bump. */
    /* v64: generic inward lining-shell rule in the runtime
       census (pipeline.js, inwardShellSubsetsForMesh): on
       the census path (stems with no ULTIMATE_LINED_SKIRTS
       entry), a subset the census's radial audit measured
       at 15 % radial-outward or less over at least 20
       triangles is an inward lining shell and is drawn
       single-sided (front) through cullSkirtBackfaces'
       existing one-sided material mechanism — ein00's
       obj 1 subset 21 (tex27, 486 triangles, radial-
       outward 9/486 = 2 %, diagnostic id 68) is the
       measured case: a torso-wide purple lining shell
       whose double-sided drawing showed on the jacket's
       outside and below the hem, while the original's
       front-only rendering never shows an inward sheet
       from outside. Subsets the pair detection already
       one-sides are never re-marked, and the bake's
       diagnostic report records each shell subset (obj,
       subset, texture, triangles, radial-outward ratio)
       in its "bake時の適用" section. Display changes
       ONLY for census-path costumes carrying such a
       shell; readMesh, the tables, the pair detection,
       the region audit, ein06's inward inset and every
       other stem are unchanged. The bump forces fresh
       bakes so cached v63 GLBs (double-sided shells) are
       not reused. */
    /* v65: ein06 (DOA2U アイン衣装06) — NO display change:
       the display is exactly the v64 display and every
       rendering path is untouched. ein06's diagnostic
       report gains one section only (see
       formatEin06CrossObjectRaySection in pipeline.js):
       the cross-object ray measurement — the subset 27
       (vest) triangles whose bind-pose outward ray found
       no covering face inside obj 4 (26 on device,
       centroids across the vest's lower band to the belly)
       are ray-cast again on the POSED geometry of the
       bake that sends the report (all objects, display
       space), from each triangle's posed centroid along
       its posed outward normal, against every triangle
       except obj 4 subset 27 itself; each reports its
       first hit's object / subset / texture / distance or
       「全オブジェクトでも覆いなし」, with the per-object
       tally and the uncovered count, and the section names
       the bake frame it measured. v64 GLBs are
       display-identical, but the diagnostic rides the
       first bake and has no cached-open path, so the bump
       forces the fresh bake that sends the new report.
       readMesh, the census, the one-siding (table / pair
       detection / inward-shell rule), the inward inset,
       the region audit and every other stem are unchanged
       in this bump. */
    /* v66: ein06 (DOA2U アイン衣装06) — NO display change:
       the display is exactly the v65 display and every
       rendering path is untouched. ein06's diagnostic
       report gains one section only (see
       formatEin06Obj4TextureSampleSection in
       pipeline.js): the texture-sample measurement —
       for every triangle of obj 4 subset 27 (the vest),
       its UV barycentre and the actual tex34 colour
       sampled there at the nearest texel, decoded
       through the texture report's own real data path
       (texturePayloads + texDecode); subset 27's overall
       UV range and its sampled colours' luminance
       quartiles; and, as controls, the same UV range
       and aggregates for subset 8 (tex27, jacket front)
       and subset 29 (tex36, white shirt). This follows
       the v65 cross-object ray result (no other object
       covers the vest's band) and the user's reading of
       the screenshot: the vest sheet itself renders
       mostly pale with a few dark squares in the vest's
       real colour, so the vest's own texture lookup is
       what these samples decide. v65 GLBs are
       display-identical, but the diagnostic rides the
       first bake and has no cached-open path, so the
       bump forces the fresh bake that sends the new
       report. readMesh, the census, the one-siding
       (table / pair detection / inward-shell rule), the
       inward inset, the region audit, the existing ray
       sections and every other stem are unchanged in
       this bump. */
    /* v67: ein06 (DOA2U アイン衣装06) — NO display change:
       the display is exactly the v66 display and every
       rendering path is untouched. ein06's diagnostic
       report gains one section only (see
       formatEin06GlbTextureSection in pipeline.js): the
       GLB-side texture measurement — the bake's OWN packed
       GLB is parsed back, and for obj 4 subset 27 (the
       vest) it reports the image index its GLB material
       references, that embedded image sampled at every
       triangle's UV barycentre computed from the UV values
       written into the GLB (same triangle numbering as the
       v66 texture-sample section), the GLB-side UV range
       and sample-luminance aggregate, the embedded image's
       dimensions, and whether it is identical to tex34
       (exact pixel comparison against the model's own
       tex34, FNV-1a hashes printed); the same measurement
       for subset 29 (tex36) rides along as the control.
       This follows the v66 result: tex34 itself holds no
       pale colour and every subset-27 triangle samples
       dark on the source side, so the pale colour enters
       between the written GLB and the screen — whether
       the GLB's embedded image is already pale (or is not
       tex34 at all) is what these numbers decide. v66 GLBs
       are display-identical, but the diagnostic rides the
       first bake and has no cached-open path, so the bump
       forces the fresh bake that sends the new report.
       readMesh, the census, the one-siding (table / pair
       detection / inward-shell rule), the inward inset,
       the region audit, the existing diagnostic sections,
       the GLB's written content itself and every other
       stem are unchanged in this bump. */
    /* v68: ein06 (DOA2U アイン衣装06) — the v57/v58 inward
       inset is REMOVED entirely: applyEin06Obj4VestInset,
       its three posedParts call sites (primary / accessory /
       joints), its _vestInsetMoved recording variable and
       the "bake時の適用" moved-vertex-count line are all
       deleted from pipeline.js, so obj 4 subset 27 (the
       vest, tex34) is posed at its retail positions exactly
       as readMesh returns them. Basis, measured on device:
       the cross-object ray section found the white shirt
       (subset 29, tex36) 0.7–1.7 mm OUTSIDE the vest's band
       triangles with the inset in effect, while without it
       the shirt sits ~4 mm inside the vest — the 5 mm inset
       pushed the vest behind the shirt, whose coarse faces
       then covered it (the pale plate with a few dark vest
       squares showing through gaps in the user's
       screenshot), while the GLB-side measurement proved
       subset 27's material, embedded image (tex34-identical),
       UVs and sampled colours are all correct. Removing the
       inset restores at least the pre-v57 relation (vest in
       front of the shirt); any symptom remaining after that
       is the original problem, to be re-taken separately.
       v67 GLBs bake the vest 5 mm inward, so they must not
       be served. readMesh, the census, the one-siding
       (table / pair detection / inward-shell rule — ein06's
       table entry unchanged), the region audit, every
       diagnostic section (ray / cross-object ray /
       texture-sample / GLB-side included) and every other
       stem are unchanged in this bump. */
    /* v69: ein06 (DOA2U アイン衣装06) — NO display change:
       the display is exactly the v68 display and every
       rendering path is untouched. ein06's diagnostic
       report gains one section only (see
       formatEin06GlbNormalSection in pipeline.js): the
       GLB-side NORMAL measurement — the bake's OWN packed
       GLB is parsed back, and for obj 4 subset 27 (the
       vest) it reports the distribution of the primitive's
       written NORMAL accessor (per-component min / max /
       mean, non-unit-length count, direction concentration
       as the most common quantised direction's share and
       the mean resultant length), the per-vertex dot
       products against readMesh's normals for the same
       vertices (min / mean, counts below 0.9 / 0.5 / 0),
       and the GLB material's actual property values
       (baseColorFactor, metallicFactor, roughnessFactor,
       alphaMode, doubleSided); subset 8 (tex27, jacket
       front) is measured identically as the control. This
       follows the v68 result: removing the inward inset
       changed nothing on screen, and every earlier
       measurement (source data, UVs, texture, the GLB's
       embedded image and material assignment, covering
       layers) is proven correct — the one stage never
       measured is the normals written into the GLB, and a
       normal field collapsed toward one direction matches
       the symptom (most of the vest washed pale and flat
       under the key light, a few differently-pointing
       triangles staying dark). v68 GLBs are
       display-identical, but the diagnostic rides the
       first bake and has no cached-open path, so the bump
       forces the fresh bake that sends the new report.
       readMesh, the census, the one-siding (table / pair
       detection / inward-shell rule), the region audit,
       the existing diagnostic sections, the GLB's written
       content itself and every other stem are unchanged
       in this bump. */
    /* v70: ein06 (DOA2U アイン衣装06) — TEMPORARY isolation
       test, NOT a fix: in pipeline.js addMaterials, the one
       material named "ein06_34" (stem ein06's tex34 material,
       the one obj 4 subset 27 — the vest — uses) is written
       into the GLB without its baseColorTexture and with
       emissiveFactor [1, 0, 0], so subset 27 renders as one
       uniform unlit red. Every measurement so far (source
       data, UVs, the GLB's embedded image, material values,
       written normals, covering layers) is proven correct,
       yet most of subset 27's range draws pale and flat on
       screen; this bump decides the one remaining split —
       whether the pale plate is subset 27's own drawing
       (it turns red) or something else (it does not). The
       name is stem + "_" + texture index, so the change can
       only ever land on ein06's tex34 material. No other
       material, primitive, geometry, UV or normal changes,
       and readMesh, the census, the one-siding (table / pair
       detection / inward-shell rule), the region audit and
       every diagnostic section are unchanged in this bump.
       v69 GLBs carry the unmodified material, so they must
       not be served. How the test looks on the real ISO
       awaits the device check. */
    /* v71: the v70 red test is REMOVED (2026-12-25,
       user-asked): addMaterials writes ein06_34 exactly
       like every other textured material again
       (baseColorTexture restored, no emissiveFactor). The
       test's result stood: the vest's range lost its
       texture on screen, so the pale plate is subset 27's
       own drawing and the bake's material does reach the
       screen. The device-side scene measurement also showed
       two other objects' primitives (mesh_2_4, mesh_21_5)
       using ein06_34, which looked like a bake-side
       material mix-up; the bake-side investigation closed
       it as NOT a bug — the texture index in a subset
       record indexes the model's single global texture
       table (readMesh validates it against the model
       header's count; texturePayloads decodes that table),
       and the full-model census from the device's real ISO
       (2026-12-24) records tex34 in the subset records of
       obj 5 (subset 4 — the scene's mesh_2_4), obj 33
       (subset 5 — mesh_21_5), obj 34 and obj 36 as well as
       obj 4. Those primitives really reference tex34 and
       sample their own UV regions of the shared image, so
       the shared material is by design; the emitMesh /
       addMaterials key (the subset's material value) is
       unchanged. The bump exists because v70 GLBs carry
       the texture-less red test material and must not be
       served. No other material, primitive, geometry, UV
       or normal changes, and readMesh, the census, the
       one-siding (table / pair detection / inward-shell
       rule), the region audit and every diagnostic section
       are unchanged in this bump. How ein06 looks on the
       real ISO after this removal awaits the device
       check. */
    /* v72: ein06 (DOA2U アイン衣装06) — user-approved
       APPEARANCE correction for the vest, NOT a fix for the
       cause (2026-12-25): in pipeline.js, after
       cullSkirtBackfaces, applyEin06VestDarkening re-points
       obj 4 subset 27's primitive alone at a dedicated clone
       of its material whose baseColorFactor is
       [0.45, 0.45, 0.45, 1]. Why a correction: every measured
       stage (source data, UVs, embedded image, material
       values, written normals, the loader's material, the
       draw-time scene) is correct, yet subset 27 renders
       pale — tex34's sampled mean luminance is about 87
       (99-triangle census) while the plate on screen renders
       roughly twice as bright, and 0.45 is that measured
       ratio. The shared material ein06_34 itself is NOT
       modified: obj 5 / obj 33 / obj 34 / obj 36 subsets
       reference tex34 too and keep the original material;
       only subset 27's primitive gets the clone. No conflict
       with the one-siding: tex34 is not among ein06's obj-4
       lined-pair textures (21・22・23 / 26, 38 / 40) and
       subset 27 is not an inward-shell subset, so
       cullSkirtBackfaces never re-points this primitive, and
       the darkening clones its current material exactly once
       (name-marker guard against stacking). No other stem,
       subset, material, geometry, UV or texture image
       changes, and readMesh, the census, the one-siding
       (table / pair detection / inward-shell rule), the
       region audit and every diagnostic section are
       unchanged in this bump. The bump exists because v71
       GLBs carry subset 27 without the correction and must
       not be served. How ein06 looks on the real ISO with
       the correction awaits the device check. */
    /* v73: ein06 (DOA2U アイン衣装06) — the ein06 work is
       CLOSED, unresolved: the cause of obj 4 subset 27 (the
       vest, tex34) rendering pale was never identified, and
       the investigation ends here. REMOVED in this bump:
       (1) the v72 appearance correction — applyEin06VestDarkening
       in pipeline.js (obj 4 subset 27 re-pointed at a clone
       with baseColorFactor [0.45, 0.45, 0.45, 1]) is deleted
       together with its bake call site: on the real device
       the user confirmed the display did not change at all,
       so an ineffective correction is not kept, and ein06
       renders exactly as it did before v72; (2) the two
       ein06-only probes in this file — the load-side material
       measurement (ein06LoadProbe / snapshots in showGlb) and
       the render-side scene measurement (ein06SceneProbe,
       armed in showGlb and fired from the render loop) — are
       deleted with all their call sites, so ein06 loads no
       longer send a diagnostic report every time. KEPT
       unchanged: ein06's ULTIMATE_LINED_SKIRTS table entry,
       the generic inward-shell rule (the ein00 fix), every
       bake-side diagnostic section in pipeline.js (including
       ein06's obj-4 sections), and the mesh-diagnostic /
       model-texture reporting mechanisms themselves. No
       other stem, subset, material, geometry, UV or texture
       image changes. The bump exists because v72 GLBs carry
       the darkening clone and must not be served. */
    /* v74: ein06 (DOA2U アイン衣装06) — the plate on the
       torso is CLOSED, identified: the candidate individual
       hide test on the real device (2026-12-25) showed the
       plate disappears and the costume renders correctly
       exactly when mesh_21_3 — obj 33 subset 3, tex26 — is
       hidden. Obj 33 draws with the same tex21–40 group as
       obj 4, and its tex26 is the system-A lining texture,
       but the lined one-siding reached obj 4 only, so obj
       33's subset 3 sheet stayed double-sided and stood in
       front as the plate. FIX (pipeline.js): ein06's bake
       now also runs the shipped pair detection
       (linedPairSpecsForMesh) on obj 33 and, when the
       system-A pair (exterior 21・22・23 / lining 26)
       qualifies there, passes it to cullSkirtBackfaces as
       a subset-restricted spec — only the tex26 subsets
       the pair detection actually measured as the lining
       are one-sided (obj 33 carries tex26 on subsets 3 /
       4 / 12 / 14; the unmeasured ones keep their
       double-sided materials), and no system-B pair is
       added (obj 33 has no tex38 / tex40 subset). A plain
       extra table entry for obj 33 was NOT used: table
       specs one-side texture-wide within their object,
       which would have one-sided all four tex26 subsets
       unconditionally. Obj 4's table entry and its result
       are unchanged, and no other stem is touched.
       REMOVED in this bump (this file): the whole ein06
       pre-render dump block — the index-based UV
       measurement, the attribute-structure dump, the
       ein06_34 full census, the all-mesh index table, the
       candidate details, the candidate individual hide
       test and the bisect hide test's remains, and the
       one report they sent on every ein06 load — with its
       render-loop call site. The generic mesh-diagnostic
       (census) and model-texture reporting mechanisms stay.
       The bump exists because v73 GLBs bake obj 33's tex26
       sheets double-sided and must not be served. How ein06
       looks on the real ISO with the fix — the plate gone
       and nothing else changed — awaits the user's next
       load on device. */
    /* v75: ein06 (DOA2U アイン衣装06) — obj 33's lining fix
       switches from the pair detection to the inward
       lining-shell rule. The v74 pair detection was settled
       by the real data: the bake report from the device
       (id 161) showed detectEin06Obj33PairSpecs counting 0
       coincident pairs across all 12 combinations of obj
       33's exterior subsets (0: tex21, 1: tex22, 2: tex23)
       and lining subsets (3 / 4 / 12 / 14: tex26) — obj
       33's lining is not a coincident sheet over the
       exterior but a separate shell at an offset position,
       so no pair can ever qualify there (the coincident
       pairs exist only on obj 4's side). The same census
       measured obj 33's subsets 3 (tex26, 120 triangles)
       and 4 (tex26, 102 triangles) at radial-outward 0 %
       — completely inward shells — while subsets 12 / 14
       are 2-triangle pieces. FIX (pipeline.js):
       detectEin06Obj33PairSpecs is retired and replaced by
       detectEin06Obj33ShellSpecs, which applies the
       generic inward lining-shell rule (the rule added for
       ein00 in v64: a subset at 15 % radial-outward or
       less over at least 20 triangles is an inward lining
       shell) to obj 33's census and one-sides only the
       qualifying subsets — on the measured data subsets 3
       and 4; subsets 12 / 14 stay double-sided under the
       20-triangle floor, as the rule dictates. The bake
       report's obj-33 record section now carries the
       rule's per-subset judgements (radial-outward rate,
       triangle count, 該当／不該当) and the list of
       subsets the one-siding fired on, in place of the
       pair decision trace. Obj 4's table entry and its
       result are unchanged, and no other stem is touched.
       The bump exists because v74 GLBs bake obj 33's tex26
       shells double-sided (the pair spec never fired) and
       must not be served. How ein06 looks on the real ISO
       with the fix — the front and back plates gone and
       nothing else changed — awaits the user's next load
       on device. */
    /* v77: tin09 (DOA2U ティナ衣装09) — the v76 cape-frame
       exclusion (obj 2 subset 6, tex38, display-side) did
       NOT clear the frame on device: the user's screenshot
       (2026-12-28) still shows the white frame band running
       down BOTH sides of the cape to the floor (the first
       report showed the right side; the user confirms the
       left side has it too). The bind-pose census cannot
       separate the remaining candidates — the long tex11
       sheet exists in two drawn objects, obj 2 subsets 7/8
       and obj 16 subsets 0/1, with identical aggregate
       stats but different position sets — and whether the
       v76 exclusion even fired is recorded nowhere (the
       census measures pre-emit). FIX (pipeline.js,
       measurement only): tin09's bake report gains two
       sections — the POSED centroid / ranges of objs 2 /
       16 / 31's tex11 / 37 / 38 subsets at the sending
       frame, and a GLB-side primitive inventory for the
       same objects read back from the packed bytes — so
       the band's subset is re-identified from the real
       data before any further exclusion is chosen. No
       rendering decision changes: the GLB bytes a v77
       bake writes are the v76 bytes. The bump exists
       because a device holding a v76 GLB serves it from
       cache without baking, and the new report is only
       sent by a fresh bake. */
    /* v78: tin09 (DOA2U ティナ衣装09) — the v77 report
       (mesh diagnostic id 220, 2026-12-28) settled both
       questions. GLB-side inventory: obj 2's GLB mesh has
       16 primitives and no tex38, so the v76 exclusion
       fired and the visible frame is NOT tex38. Posed
       section (slot 602 / tick 0), against the cape body
       (obj 2 subsets 5 / 10, tex37, Y [0.283, 1.425]):
       obj 2's own tex11 sheet (subset 7, Y [0.239, 1.456])
       and bottom band (subset 8, Y [0.218, 0.313]) sit at
       the cape's hem and stay; obj 16's duplicate tex11
       sheet (subset 0, 442 triangles) hangs off the cape
       down to Y 0.033 with X out to -0.415, and its bottom
       band (subset 1, 84 triangles) lies at floor level
       (Y [0.004, 0.110]) — the frame on both sides of the
       cape, the band reaching the floor, that the user
       reported. FIX (pipeline.js): obj 16 subsets 0 / 1
       are now hidden for tin09 by the same display-side
       hideSubsets mechanism as obj 2 subset 6 (which stays
       hidden); obj 16's tex12 subsets (2–7) were not in
       the posed measurement and are NOT excluded on a
       guess, and obj 31 is not drawn. The bump exists
       because a device holding a v77 GLB serves it from
       cache without baking, and only a fresh bake applies
       the new exclusion (and re-sends the report, whose
       GLB inventory will then show obj 16 with 6
       primitives and no tex11). */
    /* v80: tin09 (DOA2U ティナ衣装09) — the v79
       posed-distance triangle split only added material:
       the user reported spike-like protrusions at the hem
       where the distance cut tore the tex11 sheet
       (「余計なものが増えただけだね」), and identified what
       is actually missing: the BLACK part between the
       white frame and the flag cloth
       (「白い枠と星条旗の布の間の黒い部分だよ、抜けてるのは」).
       FIX (pipeline.js): the distance split is removed;
       tin09Obj16TexSplit now separates obj 16's tex11
       sheet by tex11's own colour, decoded from the
       bake's model through texturePayloads + texDecode
       and sampled at each triangle's UV barycentre —
       triangles sampling dark (luminance <= 85) are the
       black part and stay, brighter triangles are the
       white frame and are dropped. Obj 16 subset 1,
       whose bind-pose position set the split verifies
       identical to obj 2 subset 8's (the offline scan's
       shared hash 159cb1479e3e), stays hidden whole as a
       pure duplicate. The split, its measured luminance
       groups and the position-identity verdict are
       recorded per bake in the diagnostic report's new
       colour-split section, with the v78 subset-level
       hide kept as the fallback when the split cannot be
       computed. Obj 2 subset 6 (tex38) stays hidden;
       obj 16's tex12 subsets (2–7) and obj 31 are
       untouched. The bump exists because a device holding
       a v79 GLB serves it from cache without baking, and
       only a fresh bake applies the split (and re-sends
       the report, whose GLB inventory will then show
       obj 16's tex11 primitive back with its kept —
       black-part — triangle count). */
    /* v81: tin09 (DOA2U ティナ衣装09) — v80 changed
       nothing on screen (「変わらないね」), and its own
       bake report (mesh diagnostic ids 224 / 226) shows
       why: the colour split fired, but tex11 contains
       no black at all. Obj 16 subset 0's 442 sampled
       triangles span luminance 156.3–221.7 with zero
       kept as black, and the controls (obj 2 subsets
       7 / 8, the cape's own tex11) show the identical
       distribution — tex11 is an all-white fur texture,
       so v80 dropped every obj 16 tex11 triangle and
       reproduced the v78 result exactly. The black
       part between the white frame and the flag cloth
       is therefore not in tex11. Of the parts ever
       excluded only two sets exist — obj 2 subset 6
       (tex38, v76) and obj 16 subsets 0 / 1 (tex11,
       v78); the tex12 subsets still draw — so the
       remaining candidate is tex38. It was excluded in
       v76 from census statistics alone (630 triangles
       over exactly 315 unique positions) with its
       colour never measured, and its posed extent is
       a shell one step larger than the flag cloth
       (obj 2 subsets 5 / 10) in every direction — the
       lining shell between the cloth and the frame.
       FIX (pipeline.js): obj 2 subset 6 is no longer
       hidden and renders again exactly as authored;
       the obj 16 subsets 0 / 1 exclusion is unchanged.
       The same bake now also measures tex38 itself:
       tin09Tex38Colour samples subset 6's triangles
       against the decoded tex38, and the report's new
       tex38 section records the sampled colour /
       luminance distribution, so whether tex38 is
       actually dark stands as a measurement, not an
       inference. The bump exists because a device
       holding a v80 GLB serves it from cache without
       baking, and only a fresh bake restores subset 6
       (and re-sends the report, whose GLB inventory
       will then show obj 2 with 17 primitives including
       tex38's 630 triangles). */
    function fightCacheKey(isoKey, titleId, fighter, outfitId) {
      return "v81|" + titleId + "|" + isoKey + "|" + fighter + "|" + outfitId;
    }
    /* DOAX: readCharacter result, from cache when possible. Resolves
       {res, fromCache} on a miss and {cached, fromCache:true} on a hit:
       the hit carries the converted entry (display GLB + catalog) and
       the caller shows it without building a session. On a miss the
       finished bytes are stashed in S.cacheWrite; buildView completes
       the entry with the converted GLB it produces. */
    function fetchDoaxCharacter(charKey, outfitId) {
      var isoKey = isoKeyOf("doax");
      var requested = outfitId === undefined || outfitId === null ? -1 : outfitId;
      if (!isoKey) {
        return P.readCharacter(S.discs.doax.disc, charKey, requested)
          .then(function (res) { return { res: res, fromCache: false }; });
      }
      var key = doaxCacheKey(isoKey, charKey, requested);
      return cacheGet(key).then(function (entry) {
        if (entry && entry.kind === "doax2" && entry.glb && entry.char && entry.assets) {
          return { cached: entry, fromCache: true };
        }
        if (entry && entry.kind === "doax2" && entry.exe && entry.char && entry.assets) {
          /* The shared converted cache (see closetShareConverted):
             the entry already holds the finished conversion —
             stored by whichever side converted the costume
             first — and only its display GLB was never baked.
             Adopt the session from the stored bytes and let
             buildView complete that SAME entry through
             S.cacheWrite, instead of re-reading and
             re-converting the costume from the ISO just
             because the closet reached it first. */
          S.cacheWrite = { key: key, resolvedKey: doaxCacheKey(isoKey, charKey, entry.char.outfit_id), entry: entry };
          return { res: [entry.exe, entry.char, entry.assets], fromCache: true };
        }
        return P.readCharacter(S.discs.doax.disc, charKey, requested).then(function (res) {
          var fresh = { kind: "doax2", exe: res[0], char: res[1], assets: res[2], glb: null, catalog: null, slot: 0, tick: 0 };
          S.cacheWrite = { key: key, resolvedKey: doaxCacheKey(isoKey, charKey, res[1].outfit_id), entry: fresh };
          return { res: res, fromCache: false };
        });
      });
    }
    /* Fighting titles: a built session, from cache when possible.
       Resolves {session, fromCache}. */
    function fetchFightingSession(titleId, fighter, outfitId) {
      var entry0 = S.discs[titleId];
      var isoKey = isoKeyOf(titleId);
      var requested = outfitId === undefined || outfitId === null ? -1 : outfitId;
      function loadFresh() {
        return P.FightingSession.load(entry0.disc, titleId, fighter, requested).then(function (session) {
          if (isoKey && session._exe && session._personalBank && session.model && session.cat) {
            var fresh = {
              kind: "fight2", exe: session._exe, model: session.model, cat: session.cat,
              personalBank: session._personalBank, commonBank: session._commonBank || null,
              ultimate: session.ultimate, stem: session.stem, select: session.select,
              fighter: fighter, charRecord: session.charRecord,
              glb: null, catalog: null, slot: 0, tick: 0
            };
            S.cacheWrite = { key: fightCacheKey(isoKey, titleId, fighter, requested),
              resolvedKey: fightCacheKey(isoKey, titleId, fighter, session.charRecord.outfit_id), entry: fresh };
          }
          return { session: session, fromCache: false };
        });
      }
      if (!isoKey || !entry0) return loadFresh();
      var key = fightCacheKey(isoKey, titleId, fighter, requested);
      return cacheGet(key).then(function (entry) {
        if (entry && entry.kind === "fight2" && entry.glb && entry.charRecord) {
          return { cached: entry, fromCache: true };
        }
        return loadFresh();
      });
    }
    /* NINJA GAIDEN Black: a built NgbSession, from cache when
       possible. The entry (kind "ngb1") carries the KMD and motion
       bank bytes themselves — plus, for Murai, his nunchaku's KMD /
       .itm / bank bytes (session._weaponBytes) — so a hit rebuilds
       the session from them without touching the ISO. The key
       namespace is new for this title; the fighting titles' keys
       are untouched.
       Resolves {session, fromCache} or {cached, fromCache:true}. */
    function ngbCacheKey(isoKey, fighter, outfitId) {
      /* v25 (2026-12-12): v24 GLBs bake Rachel's ponytail with up
         to 12 of its 128 non-anchor vertices still inside the body
         by ray parity (the projection cannot leave the armpit
         fold's pocket; a parity-verified escape stage now runs
         after it), and Ayane's hood shell on the chest's arc
         instead of the head's world transform, so her crown pokes
         through it whenever the neck pitches (the hood node is now
         detected as a head follower and posed with the head node's
         world). Never serve v24 again.
         (v24: v23 (2026-12-12): Ryu's and Murai's 2026-12-06 motion
         exclusions are reinstated (the same-day restore was
         confirmed on device to draw correctly, but the poses are
         not wanted after all), so v22 entries carry the full
         restored catalogs (Ryu 1890 / Murai 801 instead of
         257 / 47) and must not be reused.
         (v22: the exclusions were lifted, so v21 entries carried
         pre-restore catalogs.)) */
      return "ngb-v25|ngb|" + isoKey + "|" + fighter + "|" + outfitId;
    }
    function fetchNgbSession(titleId, fighter, outfitId) {
      var entry0 = S.discs[titleId];
      var isoKey = isoKeyOf(titleId);
      var requested = outfitId === undefined || outfitId === null ? -1 : outfitId;
      function loadFresh() {
        return P.NgbSession.load(entry0.disc, fighter, requested).then(function (session) {
          if (isoKey) {
            var fresh = {
              kind: "ngb1", fighter: fighter, kmd: session._kmdBytes, banks: session._bankBytes,
              weapon: session._weaponBytes || null,
              charRecord: session.charRecord,
              glb: null, catalog: null, slot: 0, tick: 0
            };
            S.cacheWrite = { key: ngbCacheKey(isoKey, fighter, requested),
              resolvedKey: ngbCacheKey(isoKey, fighter, session.charRecord.outfit_id), entry: fresh };
          }
          return { session: session, fromCache: false };
        });
      }
      if (!isoKey || !entry0) return loadFresh();
      var key = ngbCacheKey(isoKey, fighter, requested);
      return cacheGet(key).then(function (entry) {
        if (entry && entry.kind === "ngb1" && entry.glb && entry.charRecord) {
          return { cached: entry, fromCache: true };
        }
        return loadFresh();
      });
    }
    function fetchSessionForTitle(titleId, fighter, outfitId) {
      return titleId === "ngb" ? fetchNgbSession(titleId, fighter, outfitId)
        : fetchFightingSession(titleId, fighter, outfitId);
    }

    /* ================= ISO open / identify ================= */
    function identifyEdition(disc) {
      var names = ["default.xbe", "doa2.xbe"].filter(function (n) { return disc.root[n]; });
      var chain = Promise.resolve(null);
      names.forEach(function (name) {
        chain = chain.then(function (found) {
          if (found) return found;
          return disc.identity(name).then(function (info) {
            var label = P.EDITIONS[info.sha256];
            return label ? { label: label, titleId: EDITION_TO_TITLE[label], info: info } : null;
          }).catch(function () { return null; });
        });
      });
      return chain;
    }
    function registerDisc(titleId, disc, fileName, persistent, rootCount, editionLabel, isoKey) {
      S.discs[titleId] = { disc: disc, name: fileName, persistent: persistent, rootCount: rootCount, editionLabel: editionLabel, isoKey: isoKey || null };
      delete S.isoPending[titleId];
    }
    function openIsoFile(file, persistent, fileName, handle, opts) {
      /* opts.restore: startup handle restore. It only registers the
         disc — it must never move the selected title (each stored
         ISO finishing identification in turn used to drag the
         selection, and the persisted "last title", along with it).
         If the restored disc belongs to the title already selected,
         that title's saved view state is reopened instead. */
      var restoring = !!(opts && opts.restore);
      if (!restoring) setStatus("ISOを開いています…");
      var refetch = handle ? function () { return handle.getFile(); } : null;
      var disc = new P.Disc(file, refetch);
      return disc.init().then(function () {
        return disc.files().then(function (files) {
          return identifyEdition(disc).then(function (ident) {
            if (!ident) {
              if (!restoring) setStatus("対応するタイトルを識別できませんでした。DOAX（北米版）/ DOA2 Ultimate / DOA3 日本版3.1 / NINJA GAIDEN Black のISOを選んでください。");
              return null;
            }
            /* ISO identity for the converted-data cache: edition label +
               the XBE SHA-256 that identified the title + the file size.
               A replaced or different ISO file yields a different key,
               so stale cache entries are simply never hit. */
            var isoKey = ident.label + "|" + (ident.info && ident.info.sha256 ? ident.info.sha256 : "") + "|" + disc.length;
            registerDisc(ident.titleId, disc, fileName || file.name, persistent, files.length, ident.label, isoKey);
            if (restoring) {
              updateControlStates();
              if (ident.titleId === S.title) maybeRestoreTitle(ident.titleId);
              return ident;
            }
            if (S.title !== ident.titleId) {
              clearModel(); S.session = null; S.sessionChar = null; S.catalog = []; S.playlist = [];
              S.charKey = settings.lastChar[ident.titleId] || null;
              $("btnMotion").textContent = "モーション";
            }
            S.title = ident.titleId;
            S.titleChosen = true;
            settings.title = ident.titleId; saveSettings();
            var note = persistent ? "" : "\nこの環境ではファイル参照を保持できないため、次回開くときは選び直しが必要です。";
            setStatus(ident.label + " を識別しました（ルート " + files.length + " ファイル）。キャラクターを選んでください。" + note);
            updateControlStates();
            maybeRestoreTitle(ident.titleId);
            return ident;
          });
        });
      }).catch(function (e) {
        logError("ISOを開く", e);
        if (!restoring) setStatus("ISOを開けませんでした: " + isoErrorText(e));
        return null;
      });
    }
    var pendingPickTitle = null;
    function pickIso(titleId) {
      if (typeof window.showOpenFilePicker === "function") {
        window.showOpenFilePicker({ multiple: false }).then(function (handles) {
          var handle = handles[0];
          idbSet("iso:" + titleId, handle).catch(function () { /* persistence is best-effort */ });
          return handle.getFile().then(function (file) { return openIsoFile(file, true, file.name, handle); });
        }).catch(function (e) {
          if (e && e.name !== "AbortError") { logError("ISOの選択", e); setStatus("ISOの選択に失敗しました: " + errMsg(e)); }
        });
      } else {
        pendingPickTitle = titleId;
        $("fileInput").click();
      }
    }
    $("fileInput").addEventListener("change", function () {
      var file = $("fileInput").files && $("fileInput").files[0];
      $("fileInput").value = "";
      if (file) openIsoFile(file, false, file.name);
      pendingPickTitle = null;
    });
    function restoreHandles() {
      if (typeof window.showOpenFilePicker !== "function" || !window.indexedDB) return;
      ["doax", "doa2u", "doa3", "ngb"].forEach(function (titleId) {
        idbGet("iso:" + titleId).then(function (handle) {
          if (!handle) return;
          handle.queryPermission({ mode: "read" }).then(function (perm) {
            if (perm === "granted") {
              handle.getFile().then(function (file) { openIsoFile(file, true, file.name, handle, { restore: true }); }).catch(function () { /* ignore */ });
            } else {
              S.isoPending[titleId] = { handle: handle, name: handle.name || "" };
              updateControlStates();
            }
          }).catch(function () { /* ignore */ });
        }).catch(function () { /* ignore */ });
      });
    }
    function reopenPending(titleId) {
      var pending = S.isoPending[titleId];
      if (!pending) return;
      pending.handle.requestPermission({ mode: "read" }).then(function (perm) {
        if (perm !== "granted") { setStatus("ファイルの読み取りが許可されませんでした。"); return; }
        pending.handle.getFile().then(function (file) { openIsoFile(file, true, file.name, pending.handle); });
      }).catch(function (e) { logError("ISOを開く", e); setStatus("ISOを開けませんでした: " + errMsg(e)); });
    }
    "use strict";
    /* ================= dialogs framework ================= */
    var dlgCleanup = null;
    function openDialog(title) {
      closeDialog();
      $("dlg").classList.remove("dialog-tall");
      $("dlgTitle").textContent = title;
      $("dlgBody").innerHTML = "";
      $("dlgTools").hidden = true;
      $("dlgTabs").hidden = true;
      $("dlgTabs").innerHTML = "";
      $("dlgChips").innerHTML = "";
      $("backdrop").hidden = false;
    }
    function closeDialog() {
      $("backdrop").hidden = true;
      if (dlgCleanup) { var c = dlgCleanup; dlgCleanup = null; c(); }
    }
    $("dlgClose").addEventListener("click", closeDialog);
    $("backdrop").addEventListener("click", function (e) { if (e.target === $("backdrop")) closeDialog(); });

    function favSet(store, key) {
      if (!store[key]) store[key] = {};
      return store[key];
    }
    /* Favorite-filter state (the ★ chip in the costume / motion
       pickers), persisted per kind + title + character in
       settings.favFilter, so the filter stays exactly as it was
       left — across dialog reopens and app restarts — instead of
       resetting every time a picker opens. It is also carried in
       the per-title view state (captureTitleState /
       finishStateRestore). The one rule for scope, everywhere:
       filter ON -> favorites only; filter OFF -> everything. The
       picker list, continuous playback's cycle, the manual
       motion prev / next steppers and the outfit prev / next
       steppers all read this same flag. */
    function favFilterKey(kind) { return kind + ":" + S.title + ":" + S.charKey; }
    function favFilterOn(kind) {
      if (!S.charKey) return false;
      return !!(settings.favFilter && settings.favFilter[favFilterKey(kind)]);
    }
    function setFavFilter(kind, on) {
      if (!S.charKey) return;
      if (!settings.favFilter) settings.favFilter = {};
      if (on) settings.favFilter[favFilterKey(kind)] = true;
      else delete settings.favFilter[favFilterKey(kind)];
      saveSettings();
    }
    function starButton(isFav, onToggle) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "star-btn";
      b.textContent = isFav ? "★" : "☆";
      b.setAttribute("aria-pressed", isFav ? "true" : "false");
      b.setAttribute("aria-label", "お気に入り");
      b.addEventListener("click", function (e) {
        e.stopPropagation();
        onToggle();
        var now = b.getAttribute("aria-pressed") !== "true";
        b.setAttribute("aria-pressed", now ? "true" : "false");
        b.textContent = now ? "★" : "☆";
      });
      return b;
    }
    function makePickRow(item, selected, favs, onSelect, onFav) {
      var row = document.createElement("button");
      row.type = "button";
      row.className = "pick-row";
      row.setAttribute("role", "radio");
      row.setAttribute("aria-checked", selected ? "true" : "false");
      var radio = document.createElement("span"); radio.className = "radio";
      var label = document.createElement("span"); label.className = "pick-label"; label.textContent = item.label;
      row.appendChild(radio); row.appendChild(label);
      if (item.sub) { var sub = document.createElement("span"); sub.className = "pick-sub"; sub.textContent = item.sub; row.appendChild(sub); }
      if (favs) row.appendChild(starButton(!!favs[item.key], function () { onFav(item); }));
      row.addEventListener("click", function () { onSelect(item); });
      return row;
    }
    /* Search normalization for the picker: fold every difference that
       used to make a visible row unfindable — full/half width (NFKC:
       full-width digits and letters, half-width katakana), letter
       case, hiragana vs katakana, and spacing — on BOTH the query and
       the searched text, so typing a label exactly as displayed (in
       any of those variants) always matches it. */
    function normalizeSearchText(value) {
      var s = String(value == null ? "" : value);
      try { s = s.normalize("NFKC"); } catch (e) { /* older engines */ }
      s = s.replace(/[ぁ-ゖ]/g, function (ch) {
        return String.fromCharCode(ch.charCodeAt(0) + 0x60);
      });
      return s.toLowerCase();
    }
    function compactSearchText(s) {
      return s.replace(/[\s・･\-‐ー―_/]/g, "");
    }
    /* Picker with search + favorite filter. items: [{key,id,label,sub,tag}] */
    function buildPicker(items, opts) {
      var body = $("dlgBody");
      var tools = $("dlgTools"), search = $("dlgSearch"), chips = $("dlgChips");
      var favs = opts.favStore ? favSet(opts.favStore, opts.favKey) : null;
      /* The ★ filter starts from its persisted state for this
         title + character, not from off: reopening the dialog must
         show the filter as it was left. */
      var state = { query: "", favOnly: !!(favs && opts.favFilterKind && favFilterOn(opts.favFilterKind)), tagOnly: false };
      var didInitialScroll = false;
      tools.hidden = false;
      search.hidden = false;
      /* The search field starts read-only on every picker open and
         becomes editable only when the user actually taps it (the
         onpointerdown hook near the end of this function clears
         readOnly before that tap's own focus lands). The 2026-12-24
         fix for "the keyboard pops up every time a picker opens"
         only moved focus to a list row after render (kept — see the
         end of this function), but on the user's device the cursor
         still ended up in the search field on open (reported again
         2026-12-27), so focus movement alone does not hold there.
         A read-only input cannot take the cursor or raise the
         on-screen keyboard no matter which focus path the browser
         takes, so the closed state now holds by construction;
         tapping the field still searches exactly as before. */
      search.readOnly = true;
      search.value = "";
      search.placeholder = opts.searchHint || "検索";
      chips.innerHTML = "";
      function addChip(label, key) {
        var c = document.createElement("button");
        c.type = "button"; c.className = "chip"; c.textContent = label;
        c.setAttribute("aria-pressed", state[key] ? "true" : "false");
        c.addEventListener("click", function () {
          state[key] = !state[key];
          c.setAttribute("aria-pressed", state[key] ? "true" : "false");
          if (key === "favOnly" && opts.favFilterKind) {
            setFavFilter(opts.favFilterKind, state.favOnly);
            if (opts.onFavFilterChange) opts.onFavFilterChange(state.favOnly);
          }
          render();
        });
        chips.appendChild(c);
      }
      if (favs) addChip("★", "favOnly");
      if (opts.hasTags) addChip("ペア単体", "tagOnly");
      /* One search record per item, built once from the FULL item
         list (never from the rows currently drawn — the virtual list
         only renders a window). The haystack carries everything a
         row displays or is identified by: the label and sub exactly
         as shown, the id / num, every number that appears in the
         displayed notation, and each of those numbers in plain and
         zero-padded (2/3/4 digit) forms, so "16", "016" and the
         full-width "１６" all find the same costume, and a number
         shown in the label (e.g. the 017 in "017  衣装16") finds it
         too even when it differs from the item's own id. */
      var searchCache = items.map(function (it) {
        var parts = [];
        if (it.label) parts.push(String(it.label));
        if (it.sub) parts.push(String(it.sub));
        if (it.label && String(it.label).indexOf("衣装") >= 0) parts.push("イショウ");
        if (it.label && String(it.label).indexOf("初期") >= 0) parts.push("ショキ");
        var nums = [], seenNum = {};
        function addNum(n) {
          if (typeof n !== "number" || !isFinite(n)) return;
          n = Math.floor(n);
          if (seenNum[n]) return;
          seenNum[n] = true; nums.push(n);
        }
        addNum(it.num); addNum(it.id);
        var shown = ((it.label || "") + " " + (it.sub || "")).match(/\d+/g) || [];
        shown.forEach(function (t) { addNum(parseInt(t, 10)); });
        nums.forEach(function (n) {
          parts.push(String(n)); parts.push(pad(n, 2)); parts.push(pad(n, 3)); parts.push(pad(n, 4));
        });
        var normalized = normalizeSearchText(parts.join(" "));
        return { normalized: normalized, compact: compactSearchText(normalized), nums: nums };
      });
      function itemMatchesQuery(idx, tokens) {
        var cache = searchCache[idx];
        for (var t = 0; t < tokens.length; t++) {
          var tok = tokens[t];
          if (cache.normalized.indexOf(tok) >= 0) continue;
          if (cache.compact.indexOf(compactSearchText(tok)) >= 0) continue;
          if (/^\d+$/.test(tok) && cache.nums.indexOf(parseInt(tok, 10)) >= 0) continue;
          return false;
        }
        return true;
      }
      function filtered() {
        /* Always filter the full item list, not the rendered rows. */
        var tokens = state.query
          ? normalizeSearchText(state.query).split(/\s+/).filter(Boolean)
          : [];
        return items.filter(function (it, idx) {
          if (state.favOnly && !(favs && favs[it.key])) return false;
          if (state.tagOnly && !it.tag) return false;
          if (tokens.length && !itemMatchesQuery(idx, tokens)) return false;
          return true;
        });
      }
      function render() {
        var list = filtered();
        body.innerHTML = "";
        if (!list.length) {
          var empty = document.createElement("div");
          empty.className = "dialog-empty";
          empty.textContent = state.favOnly ? "お気に入りはまだありません" : "該当する項目がありません";
          body.appendChild(empty);
          return;
        }
        if (opts.virtual) {
          var vl = document.createElement("div");
          vl.className = "vlist";
          /* Use most of the screen height (the dialog itself is capped
             at 94dvh): reserve ~190px for the dialog head, the search /
             chip tools and body padding, and give the rest to the list
             so long pickers (motions, costumes) show many more rows. */
          var vh = window.innerHeight || document.documentElement.clientHeight || 640;
          var listH = Math.max(180, Math.floor(vh * 0.94) - 190);
          vl.style.height = listH + "px";
          var inner = document.createElement("div");
          inner.className = "vlist-inner";
          inner.style.height = list.length * 44 + "px";
          vl.appendChild(inner);
          body.appendChild(vl);
          function drawWindow() {
            var st = vl.scrollTop, h = vl.clientHeight || listH;
            var start = Math.max(0, Math.floor(st / 44) - 3);
            var end = Math.min(list.length, Math.ceil((st + h) / 44) + 3);
            inner.innerHTML = "";
            for (var i = start; i < end; i++) {
              var wrap = document.createElement("div");
              wrap.className = "vrow";
              wrap.style.top = i * 44 + "px";
              wrap.appendChild(makePickRow(list[i], opts.selectedKey === list[i].key, favs, opts.onSelect, opts.onFav));
              inner.appendChild(wrap);
            }
          }
          vl.addEventListener("scroll", drawWindow);
          /* Open at the selected item, not at the top: on the first
             render only, position the window so the selected row is
             visible with some of its predecessors above it. Later
             renders (typing in search, toggling chips) keep the
             natural top-of-results position. */
          if (!didInitialScroll) {
            didInitialScroll = true;
            var selIdx = -1;
            for (var si = 0; si < list.length; si++) {
              if (list[si].key === opts.selectedKey) { selIdx = si; break; }
            }
            if (selIdx > 0) {
              var maxTop = Math.max(0, list.length * 44 - listH);
              vl.scrollTop = Math.min(maxTop, Math.max(0, selIdx * 44 - Math.floor(listH / 3)));
            }
          }
          drawWindow();
        } else {
          var selectedRow = null;
          list.forEach(function (it) {
            var row = makePickRow(it, opts.selectedKey === it.key, favs, opts.onSelect, opts.onFav);
            if (opts.selectedKey === it.key) selectedRow = row;
            body.appendChild(row);
          });
          /* Same open-at-selection behaviour for non-virtual lists:
             scroll the dialog body so the selected row is visible. */
          if (!didInitialScroll) {
            didInitialScroll = true;
            if (selectedRow) {
              var scrollToSelected = function () {
                var bodyRect = body.getBoundingClientRect();
                var rowRect = selectedRow.getBoundingClientRect();
                if (!bodyRect.height || !rowRect.height) return;
                body.scrollTop = Math.max(0, body.scrollTop + (rowRect.top - bodyRect.top) - Math.floor(bodyRect.height / 3));
              };
              if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(scrollToSelected);
              else scrollToSelected();
            }
          }
        }
      }
      /* A tap on the search field is the deliberate search act:
         clear the read-only guard in pointerdown, which fires
         before the tap's focus, so the field turns editable and
         the keyboard rises for that tap only. A property handler,
         like oninput below, so reopening pickers never stacks
         duplicate listeners. */
      search.onpointerdown = function () { search.readOnly = false; };
      search.oninput = function () { state.query = search.value.trim(); render(); };
      render();
      /* Open with the cursor on the list, not in the search box:
         with the search field focused, the on-screen keyboard pops
         up every time the costume / motion picker opens (user's
         report, 2026-12-25). Focus the selected row instead (or
         the first row when nothing is selected) so the list side
         holds the cursor; preventScroll because render() already
         positioned the list at the selection. */
      var initialRow =
        body.querySelector('.pick-row[aria-checked="true"]') ||
        body.querySelector(".pick-row");
      if (initialRow && typeof initialRow.focus === "function") {
        try { initialRow.focus({ preventScroll: true }); }
        catch (e) { initialRow.focus(); }
      }
    }

    /* ================= title switching ================= */
    function setTitle(titleId, silent) {
      var changed = S.title !== titleId;
      /* The closet is DOAX-only: leaving DOAX while it is open
         force-closes it without applying the selected costume
         (that outfit belongs to the outgoing title). */
      if (changed && titleId !== "doax" && typeof closet !== "undefined" && closet && closet.open) closeCloset(true);
      /* Preserve the outgoing title's view state, and adopt the
         incoming title's own display settings (background, render
         mode, shadow, grid, rotation are per-title state). */
      if (changed) saveTitleState(S.title);
      S.title = titleId;
      if (!silent) S.titleChosen = true;
      settings.title = titleId; saveSettings();
      var stIn = settings.titleState[titleId];
      if (stIn && stIn.display) {
        settings.display = { bg: stIn.display.bg, mode: stIn.display.mode, shadow: stIn.display.shadow, grid: stIn.display.grid, rotate: stIn.display.rotate };
        saveSettings();
        applyDisplaySettings();
      }
      S.charKey = settings.lastChar[titleId] || null;
      $("btnMotion").textContent = "モーション";
      if (changed) {
        clearModel();
        S.session = null; S.sessionChar = null; S.catalog = []; S.playlist = [];
        S.pendingState = null;
        /* The outgoing title's lazy session restore belongs to that
           title's cached view: leaving it in place makes
           updateControlStates read a session as present (play / seek
           enabled) for a title with nothing loaded, and a play tap
           would build the previous title's session — or nothing —
           instead of responding. Drop it with the rest of the
           outgoing title's session state. */
        S.pendingRestore = null;
        S.bakedPose = null;   /* the outgoing title's cached bake is gone with its model */
      }
      if (!silent) {
        var d = S.discs[titleId];
        if (d) setStatus(d.editionLabel + " のISOを開いています。キャラクターを選んでください。");
        else if (titleId === "doax") setStatus("端末内のDOAX・DOA2 Ultimate・DOA3・NINJA GAIDEN BlackのISOを選んでください。");
        else setStatus(TITLES[titleId].label + " のISOが未設定です。「タイトル」から選んでください。");
      }
      updateControlStates();
      if (changed) maybeRestoreTitle(titleId);
    }
    /* The title picker is a panel like the other menus (user's
       request, 2026-12-07): it opens from the 選択 panel's
       タイトル button with the same top anchor, look and
       open / close behaviour — no modal dialog. Its rows are
       rebuilt on every open so the ISO states are current, and
       picking a row or its ISO button closes the panel first,
       exactly as the other panels close before what they open. */
    function openTitlePanel() {
      closePanels();
      var body = $("titleBody");
      body.innerHTML = "";
      Object.keys(TITLES).forEach(function (titleId) {
        var t = TITLES[titleId];
        var row = document.createElement("div");
        row.className = "title-row";
        if (titleId === S.title) row.setAttribute("aria-current", "true");
        var name = document.createElement("span"); name.className = "t-name"; name.textContent = t.label;
        var state = document.createElement("span"); state.className = "t-state";
        var d = S.discs[titleId], pending = S.isoPending[titleId];
        if (d) state.textContent = d.name + (d.persistent ? "（参照を保持中）" : "（このセッションのみ）");
        else if (pending) state.textContent = (pending.name || "登録済み") + "（許可が必要）";
        else state.textContent = "未設定";
        var btn = document.createElement("button");
        btn.type = "button"; btn.className = "btn";
        btn.textContent = d ? "変更" : (pending ? "開く" : "選択");
        btn.addEventListener("click", function (e) {
          e.stopPropagation();
          closePanels();
          if (!d && pending) reopenPending(titleId);
          else pickIso(titleId);
        });
        row.appendChild(name); row.appendChild(state); row.appendChild(btn);
        row.addEventListener("click", function () { closePanels(); setTitle(titleId); });
        body.appendChild(row);
      });
      $("panelTitle").hidden = false;
      $("panelScrim").hidden = false;
    }

    /* ================= character ================= */
    function openCharDialog() {
      openDialog("キャラクター");
      $("dlg").classList.add("dialog-tall");
      var body = $("dlgBody");
      var grid = document.createElement("div");
      grid.className = "char-grid";
      TITLES[S.title].chars.forEach(function (name) {
        var b = document.createElement("button");
        b.type = "button"; b.className = "char-cell";
        b.textContent = name;
        var selected = S.title === "doax"
          ? (DOAX_CHARS.filter(function (c) { return c.key === S.charKey; })[0] || {}).name === name
          : S.charKey === name;
        b.setAttribute("aria-pressed", selected ? "true" : "false");
        b.addEventListener("click", function () { closeDialog(); selectChar(name); });
        grid.appendChild(b);
      });
      body.appendChild(grid);
    }
    function selectChar(name) {
      S.pendingState = null;   /* a manual pick supersedes any pending state restore */
      if (S.title === "doax") {
        var entry = DOAX_CHARS.filter(function (c) { return c.name === name; })[0];
        if (!entry) return;
        S.charKey = entry.key;
        settings.lastChar.doax = entry.key; saveSettings();
        if (!S.discs.doax) {
          setStatus("ISOが未登録です。「タイトル」からDOAXのISOを選んでください。");
          updateControlStates();
          return;
        }
        loadDoaxCharacter(entry.key, settings.lastOutfit["doax:" + entry.key]);
      } else {
        S.charKey = name;
        settings.lastChar[S.title] = name; saveSettings();
        if (!S.discs[S.title]) {
          setStatus("ISOが未登録です。「タイトル」から" + TITLES[S.title].label + "のISOを選んでください。");
          updateControlStates();
          return;
        }
        loadFightingCharacter(name, settings.lastOutfit[S.title + ":" + name]);
      }
    }

    /* ================= costume ================= */
    /* Fighting titles with hair groups (DOA2U かすみ・レイファン,
       DOA3 かすみ): the picker counts each costume once and offers
       its hair styles as a separate selection, as in the original
       app. Picking a costume keeps the current hair style when the
       costume offers it (the original's preferred style), else its
       first style; picking a hair style loads that style's model id
       — in both cases the loader receives the combined entry id it
       already uses. */
    function openGroupedOutfitDialog(groups) {
      var titleId = S.title, charName = S.charKey;
      var currentId = S.sessionChar.outfit_id;
      var currentGroup = hairGroupOf(S.sessionChar, currentId);
      var currentStyle = hairStyleOf(S.sessionChar, currentId);
      openDialog("衣装・髪型（" + groups.length + "着）");
      function preferred(group) {
        if (currentStyle) {
          for (var j = 0; j < group[1].length; j++) if (group[1][j][1] === currentStyle[1]) return group[1][j][0];
        }
        return group[1][0][0];
      }
      function showCostumes() {
        var items = groups.map(function (g) {
          return { key: "g" + g[0], id: preferred(g), num: g[0], label: pad(g[0], 3) + "  " + outfitLabelText(g[0]) };
        });
        buildPicker(items, {
          virtual: true,
          selectedKey: currentGroup ? "g" + currentGroup[0] : null,
          favStore: settings.favCostume, favKey: titleId + ":" + charName,
          favFilterKind: "costume",
          onFavFilterChange: function () { updateControlStates(); },
          searchHint: "衣装名・番号で検索",
          onSelect: function (it) { closeDialog(); changeOutfit(it.id); },
          onFav: function (it) {
            var f = favSet(settings.favCostume, titleId + ":" + charName);
            if (f[it.key]) delete f[it.key]; else f[it.key] = true;
            saveSettings();
            updateControlStates();
          }
        });
      }
      function showHair() {
        $("dlgTools").hidden = true;
        var body = $("dlgBody");
        body.innerHTML = "";
        if (!currentGroup) return;
        currentGroup[1].forEach(function (style) {
          var it = { key: "h" + style[0], id: style[0], num: style[0], label: style[1], sub: pad(style[0], 3) };
          body.appendChild(makePickRow(it, style[0] === currentId, null, function () {
            closeDialog(); changeOutfit(style[0]);
          }, null));
        });
      }
      if (currentGroup && currentGroup[1].length > 1) {
        var tabs = $("dlgTabs");
        tabs.hidden = false;
        var tabC = document.createElement("button");
        tabC.type = "button"; tabC.className = "chip"; tabC.textContent = "衣装";
        tabC.setAttribute("aria-pressed", "true");
        var tabH = document.createElement("button");
        tabH.type = "button"; tabH.className = "chip"; tabH.textContent = "髪型";
        tabH.setAttribute("aria-pressed", "false");
        tabs.appendChild(tabC); tabs.appendChild(tabH);
        tabC.addEventListener("click", function () {
          tabC.setAttribute("aria-pressed", "true"); tabH.setAttribute("aria-pressed", "false");
          showCostumes();
        });
        tabH.addEventListener("click", function () {
          tabH.setAttribute("aria-pressed", "true"); tabC.setAttribute("aria-pressed", "false");
          showHair();
        });
      }
      showCostumes();
    }
    function openOutfitDialog() {
      if (S.sessionChar) {
        var hairGroups = S.title !== "doax" ? S.sessionChar.hairGroups : null;
        if (hairGroups && hairGroups.length) { openGroupedOutfitDialog(hairGroups); return; }
        var items = S.sessionChar.outfits.map(function (pair) {
          return { key: "w" + pair[0], id: pair[0], num: pair[0], label: pad(pair[0], 3) + "  " + pair[1] };
        });
        openDialog("衣装（" + items.length + "着）");
        buildPicker(items, {
          virtual: true,
          selectedKey: "w" + S.sessionChar.outfit_id,
          favStore: settings.favCostume, favKey: S.title + ":" + S.charKey,
          favFilterKind: "costume",
          onFavFilterChange: function () { updateControlStates(); },
          searchHint: "衣装名・番号で検索",
          onSelect: function (it) { closeDialog(); changeOutfit(it.id); },
          onFav: function (it) {
            var f = favSet(settings.favCostume, S.title + ":" + S.charKey);
            if (f[it.key]) delete f[it.key]; else f[it.key] = true;
            saveSettings();
            updateControlStates();
          }
        });
        return;
      }
      /* No session loaded yet: there is no classified costume / hair
         list to pick from — those exist only on a loaded session, as
         in the original app, where a character is opened first and
         its costumes and hair styles are then offered from that
         session's own classification. This surface used to present a
         title-wide numbered framework list (164 entries for DOA2U)
         for every character and save the picked raw number as the
         last outfit BEFORE loading: for かすみ only 77 of the 80
         menu entries are displayable (32・58・78 have no valid pair)
         and for レイファン only 47 entries exist at all, so most
         numbers failed the load with 「この衣装はまだ表示できま
         せん。」 and the failed number stayed saved, re-failing every
         later character select and title-state restore. Load the
         character with its stored outfit instead (an outfit the
         classification cannot display falls back to the standard
         one inside the loader callers) and reopen this dialog on
         the loaded session. */
      if (!S.charKey) { setStatus("キャラクターを選んでください。"); return; }
      if (!S.discs[S.title]) {
        setStatus("ISOが未登録です。「タイトル」から" + TITLES[S.title].label + "のISOを選んでください。");
        return;
      }
      if (S.busy) return;
      S.openOutfitAfterLoad = true;
      if (S.title === "doax") loadDoaxCharacter(S.charKey, settings.lastOutfit["doax:" + S.charKey]);
      else loadFightingCharacter(S.charKey, settings.lastOutfit[S.title + ":" + S.charKey]);
    }

    /* ================= motion ================= */
    function motionItems() {
      /* The catalog is the source whenever a character view is loaded,
         whether its session is already built (fresh load) or still
         pending lazy restore (cache hit). Keying this off S.session
         alone made the picker unusable until playback had built the
         session — and for DOAX it threw, FIGHT_MOTIONS having no doax
         entry at all. */
      if (S.session || S.pendingRestore || S.catalog.length) {
        return S.catalog.map(function (c, i) {
          var item = { key: "p:" + c.slot, kind: "personal", index: i, num: c.slot, label: "モーション " + pad(c.slot, 3), frames: c.frames };
          /* DOA3 personal motions that travel at least 0.5 m
             horizontally get their travel as the row's sub label —
             those are the motions where the DOA3 target-frame fix
             changes what is on screen, so the fix can be checked by
             eye. Display only: order, favorites and selection are
             untouched. */
          if (S.title === "doa3" && typeof c.travel === "number" && c.travel >= 0.5) {
            item.sub = "移動 " + c.travel.toFixed(1) + "m";
          }
          return item;
        });
      }
      var counts = FIGHT_MOTIONS[S.title], items = [], i;
      if (!counts) return items;
      for (i = 0; i < counts.personal; i++) items.push({ key: "p:" + i, kind: "personal", num: i, label: "モーション " + pad(i, 3), sub: "個人" });
      for (i = 0; i < counts.common; i++) items.push({ key: "c:" + i, kind: "common", num: i, label: "共通モーション " + pad(i, 3), sub: "共通" });
      for (i = 0; i < counts.tag; i++) items.push({ key: "t:" + i, kind: "tag", num: i, label: "タッグ単体 " + pad(i, 3), sub: "タッグ", tag: true });
      return items;
    }
    function openMotionDialog() {
      /* A cached view carries no session until something restores it
         lazily. Playback and seeking already restore it themselves
         (setPlaying / seek input call ensureSession); the motion
         picker must do the same, instead of only becoming usable
         after the user has pressed play once. */
      ensureSession();
      if (!S.session && !S.pendingRestore && !S.catalog.length) {
        setStatus(S.discs[S.title] ? "キャラクターを選んでください。" : "ISOが未登録です。「タイトル」から" + TITLES[S.title].label + "のISOを選んでください。");
        return;
      }
      var items = motionItems();
      var current = curClip();
      openDialog("モーション");
      buildPicker(items, {
        virtual: true,
        selectedKey: current ? "p:" + current.slot : (settings.lastMotion ? settings.lastMotion[S.title + ":" + S.charKey] : null),
        favStore: settings.favMotion, favKey: S.title + ":" + S.charKey,
        favFilterKind: "motion",
        onFavFilterChange: function () {
          /* The continuous-play cycle follows the filter the moment
             it changes, not only at the next motion pick: rebuild
             the playlist around the current motion, keeping the
             frame position. */
          if (S.catalog.length && S.playlist.length) {
            var curIdx = S.playlist[S.clipPos];
            if (curIdx != null) { S.playlist = playlistFrom(curIdx); S.clipPos = 0; }
          }
          updateControlStates();
        },
        hasTags: items.some(function (it) { return it.tag; }),
        searchHint: "番号で検索",
        onSelect: function (it) {
          closeDialog();
          /* Catalog items carry an index and select for real
             (selectMotion restores a pending session itself);
             framework items without one only record the choice. */
          if (it.index != null) selectMotion(it.index);
          else {
            if (!settings.lastMotion) settings.lastMotion = {};
            settings.lastMotion[S.title + ":" + S.charKey] = it.key; saveSettings();
            $("btnMotion").textContent = it.label;
            setStatus("キャラクターを選ぶとモーションが再生されます。");
          }
        },
        onFav: function (it) {
          var f = favSet(settings.favMotion, S.title + ":" + S.charKey);
          if (f[it.key]) delete f[it.key]; else f[it.key] = true;
          saveSettings();
          updateControlStates();
        }
      });
    }
    function selectMotion(catalogIndex) {
      ensureSession();
      S.playlist = playlistFrom(catalogIndex);
      S.clipPos = 0;
      S.tick = 0;
      S.lastFrame = -1;
      updateSeekUI();
      updateControlStates();
      renderFrame();
      saveTitleState(S.title);
    }
    /* Manual prev / next motion — the steppers flanking the motion
       button in the motion panel. This is the by-hand counterpart
       of the continuous cycle: with continuous playback OFF there
       is no playlist movement at all (playlistFrom returns the
       selected motion alone), so stepping by hand is its own path
       and must follow the same favorite-filter scope rule as every
       other motion movement. Filter ON: favorites only — the
       nearest favorite in that direction, in catalog order; the
       current motion need not itself be a favorite. Filter OFF:
       every catalog entry. Returns the catalog index to select,
       or null at the scope's ends — the stepper buttons disable
       there, exactly as the outfit steppers do. Favorite keys
       match the picker's ("p:<slot>" per catalog motion). */
    function motionNavTarget(dir) {
      if (!S.catalog.length) return null;
      if (!S.session && !S.pendingRestore) return null;
      var cur = S.playlist[S.clipPos];
      if (cur == null) cur = dir > 0 ? -1 : S.catalog.length;
      if (favFilterOn("motion")) {
        var favs = favSet(settings.favMotion, S.title + ":" + S.charKey);
        var i = cur + dir;
        while (i >= 0 && i < S.catalog.length) {
          if (favs["p:" + S.catalog[i].slot]) return i;
          i += dir;
        }
        return null;
      }
      var next = cur + dir;
      return next >= 0 && next < S.catalog.length ? next : null;
    }
    function stepMotion(dir) {
      var idx = motionNavTarget(dir);
      if (idx !== null && idx !== undefined) selectMotion(idx);
    }

    /* ================= display dialog ================= */
    function optRadioRow(label, checked, swatchClass, swatchColor, onClick) {
      var row = document.createElement("button");
      row.type = "button"; row.className = "opt-row";
      row.setAttribute("role", "radio");
      row.setAttribute("aria-checked", checked ? "true" : "false");
      var radio = document.createElement("span"); radio.className = "radio";
      row.appendChild(radio);
      var text = document.createElement("span"); text.textContent = label;
      row.appendChild(text);
      if (swatchClass || swatchColor) {
        var spacer = document.createElement("span"); spacer.className = "spacer"; row.appendChild(spacer);
        var sw = document.createElement("span"); sw.className = "swatch" + (swatchClass ? " " + swatchClass : "");
        if (swatchColor) sw.style.background = swatchColor;
        row.appendChild(sw);
      }
      row.addEventListener("click", onClick);
      return row;
    }
    function optToggleRow(label, on, onClick) {
      var row = document.createElement("button");
      row.type = "button"; row.className = "opt-row";
      var text = document.createElement("span"); text.textContent = label;
      row.appendChild(text);
      var spacer = document.createElement("span"); spacer.className = "spacer"; row.appendChild(spacer);
      var chip = document.createElement("span");
      chip.className = "chip"; chip.textContent = on ? "オン" : "オフ";
      chip.style.display = "inline-flex"; chip.style.alignItems = "center";
      if (on) { chip.style.background = "var(--accent)"; chip.style.color = "var(--accent-ink)"; }
      row.appendChild(chip);
      row.addEventListener("click", onClick);
      return row;
    }
    function optActionRow(label, sub, disabled, onClick) {
      var row = document.createElement("button");
      row.type = "button"; row.className = "opt-row";
      if (disabled) row.disabled = true;
      var labels = document.createElement("span"); labels.className = "opt-labels";
      var text = document.createElement("span"); text.textContent = label;
      labels.appendChild(text);
      if (sub) { var s = document.createElement("span"); s.className = "opt-sub"; s.textContent = sub; labels.appendChild(s); }
      row.appendChild(labels);
      var spacer = document.createElement("span"); spacer.className = "spacer"; row.appendChild(spacer);
      var chip = document.createElement("span");
      chip.className = "chip"; chip.textContent = "保存";
      chip.style.display = "inline-flex"; chip.style.alignItems = "center";
      row.appendChild(chip);
      row.addEventListener("click", onClick);
      return row;
    }
    function optButtonRow(label, sub, chipText, disabled, onClick) {
      var row = document.createElement("button");
      row.type = "button"; row.className = "opt-row";
      if (disabled) row.disabled = true;
      var labels = document.createElement("span"); labels.className = "opt-labels";
      var text = document.createElement("span"); text.textContent = label;
      labels.appendChild(text);
      if (sub) { var s = document.createElement("span"); s.className = "opt-sub"; s.textContent = sub; labels.appendChild(s); }
      row.appendChild(labels);
      var spacer = document.createElement("span"); spacer.className = "spacer"; row.appendChild(spacer);
      var chip = document.createElement("span");
      chip.className = "chip"; chip.textContent = chipText;
      chip.style.display = "inline-flex"; chip.style.alignItems = "center";
      row.appendChild(chip);
      row.addEventListener("click", onClick);
      return row;
    }
    function copyTextFallback(text) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (e) { /* ignore */ }
      ta.remove();
    }
    function openErrorLogDialog() {
      renderErrorLogDialog();
      refreshErrorLog().then(function () {
        if (!$("backdrop").hidden && $("dlgTitle").textContent === "エラーログ") renderErrorLogDialog();
      });
    }
    function renderErrorLogDialog() {
      var list = readErrorLog();
      openDialog("エラーログ");
      var body = $("dlgBody");
      var actions = document.createElement("div");
      actions.className = "log-actions";
      var btnCopy = document.createElement("button");
      btnCopy.type = "button"; btnCopy.className = "btn"; btnCopy.textContent = "全文をコピー";
      btnCopy.disabled = !list.length;
      btnCopy.addEventListener("click", function () {
        var text = errorLogText();
        function done() { btnCopy.textContent = "コピーしました"; }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () { copyTextFallback(text); done(); });
        } else { copyTextFallback(text); done(); }
      });
      var btnSave = document.createElement("button");
      btnSave.type = "button"; btnSave.className = "btn"; btnSave.textContent = "ファイルに保存";
      btnSave.disabled = !list.length;
      btnSave.addEventListener("click", function () {
        downloadBlob(new Blob([errorLogText()], { type: "text/plain;charset=utf-8" }), "doax-error-log.txt");
      });
      var btnClear = document.createElement("button");
      btnClear.type = "button"; btnClear.className = "btn"; btnClear.textContent = "ログを消去";
      btnClear.disabled = !list.length;
      var armed = false;
      btnClear.addEventListener("click", function () {
        if (!armed) { armed = true; btnClear.textContent = "本当に消去する"; return; }
        clearErrorLog();
        openErrorLogDialog();
      });
      actions.appendChild(btnCopy); actions.appendChild(btnSave); actions.appendChild(btnClear);
      body.appendChild(actions);
      if (!list.length) {
        var empty = document.createElement("div");
        empty.className = "dialog-empty";
        empty.textContent = "記録はまだありません";
        body.appendChild(empty);
        return;
      }
      list.slice().reverse().forEach(function (en) {
        var entry = document.createElement("div");
        entry.className = "log-entry";
        var head = document.createElement("div");
        head.className = "log-head";
        var when = en.time;
        try { when = new Date(en.time).toLocaleString("ja-JP"); } catch (e) { /* keep ISO */ }
        head.textContent = when + "／" + en.title + "／" + en.char + "／" + en.stage;
        var msg = document.createElement("div");
        msg.className = "log-msg";
        msg.textContent = en.message;
        entry.appendChild(head); entry.appendChild(msg);
        if (en.stack) {
          var pre = document.createElement("pre");
          pre.className = "log-pre";
          pre.textContent = en.stack;
          entry.appendChild(pre);
        }
        body.appendChild(entry);
      });
    }
    function updatePanelDisplaySettings() {
      var d = settings.display;
      var bgMap = { dark: "bgDark", light: "bgLight", checker: "bgChecker" };
      Object.keys(bgMap).forEach(function (k) {
        var el = $(bgMap[k]);
        if (el) el.setAttribute("aria-pressed", d.bg === k ? "true" : "false");
      });
      var sh = $("chipShadow"); if (sh) sh.setAttribute("aria-pressed", d.shadow ? "true" : "false");
      var gr = $("chipGrid"); if (gr) gr.setAttribute("aria-pressed", d.grid ? "true" : "false");
    }
    /* The settings menu is a panel like the motion panel (user's
       request, 2026-12-07): same look, same open / close
       behaviour, toggled by the gear (railDisplay) through
       RAIL_PANELS. Since the gear moved to the bottom-left
       (2026-12-08) the panel anchors to the bottom-left beside
       it (see #panelSettings in the stylesheet). Its rows are
       rebuilt on every open so the cache / log counts are
       current. */
    function renderSettingsPanel() {
      var body = $("settingsBody");
      body.innerHTML = "";
      var d = settings.display;
      function section(title) {
        var sec = document.createElement("div"); sec.className = "opt-section";
        var h = document.createElement("h3"); h.textContent = title;
        sec.appendChild(h); body.appendChild(sec); return sec;
      }
      /* 背景 / 床 (shadow / grid) live in their own 背景と床 panel
         now, not in this settings panel. 自動回転 lives outside as
         the rail's btnRotate toggle, directly above 視点リセット. */
      var saveSec = section("保存");
      saveSec.appendChild(optActionRow("スクショ", "現在のフレームをPNGで保存", !S.group, function () { closePanels(); saveScreenshot(); }));
      saveSec.appendChild(optActionRow("GLB", "停止中のフレームをGLBで保存", !(S.session && curClip()), function () { closePanels(); exportGlb(); }));
      var cacheSec = section("キャッシュ");
      var cs = cacheStats();
      var cacheSub = cs.count
        ? cs.count + "件・約" + (cs.bytes / 1048576).toFixed(1) + " MB"
        : "保存済みの変換データはありません";
      cacheSec.appendChild(optButtonRow("変換キャッシュを消去", cacheSub, cacheClearArmed ? "本当に消去" : "消去", !cs.count, function () {
        if (!cacheClearArmed) { cacheClearArmed = true; renderSettingsPanel(); return; }
        cacheClearArmed = false;
        clearConvertedCache().then(function () { renderSettingsPanel(); });
      }));
      var logSec = section("エラーログ");
      var logCount = readErrorLog().length;
      var logRow = optButtonRow("エラーログ", logCount ? logCount + "件の記録があります" : "記録はまだありません", "開く", false, function () { closePanels(); openErrorLogDialog(); });
      logSec.appendChild(logRow);
      /* The count above reads the in-memory mirror; refresh it from the
         server and update the row in place, so a log recorded before this
         page loaded (or on another open of the viewer) is never shown as
         "まだありません" just because the boot fetch had not landed. */
      refreshErrorLog().then(function () {
        if ($("panelSettings").hidden) return;
        var n = readErrorLog().length;
        var sub = logRow.querySelector(".opt-sub");
        if (sub) sub.textContent = n ? n + "件の記録があります" : "記録はまだありません";
      });
      var diagSec = section("メッシュ診断");
      var diagCount = readMeshDiag().length;
      var diagRow = optButtonRow("メッシュ診断", diagCount ? diagCount + "件の記録があります" : "記録はまだありません", "開く", false, function () { closePanels(); openMeshDiagDialog(); });
      diagSec.appendChild(diagRow);
      refreshMeshDiag().then(function () {
        if ($("panelSettings").hidden) return;
        var n = readMeshDiag().length;
        var sub = diagRow.querySelector(".opt-sub");
        if (sub) sub.textContent = n ? n + "件の記録があります" : "記録はまだありません";
      });
    }

    /* ================= control states ================= */
    var MODE_BUTTONS = { normal: "btnModeNormal", clay: "btnModeClay", wire: "btnModeWire" };
    function updateModeButton() {
      var mode = settings.display.mode;
      Object.keys(MODE_BUTTONS).forEach(function (m) {
        var btn = $(MODE_BUTTONS[m]);
        if (btn) btn.setAttribute("aria-pressed", m === mode ? "true" : "false");
      });
    }
    function updateRotateButton() {
      var btn = $("btnRotate");
      if (btn) btn.setAttribute("aria-pressed", settings.display.rotate ? "true" : "false");
    }
    function updateSeekUI() {
      var clip = curClip();
      var frames = clip ? clip.frames : 0;
      var seek = $("seekRange");
      seek.max = Math.max(0, frames - 1);
      if (document.activeElement !== seek) seek.value = Math.min(Math.floor(S.tick), Math.max(0, frames - 1));
      $("frameLabel").textContent = (frames ? Math.floor(S.tick) + 1 : 0) + " / " + frames;
      /* Keep the motion button's name in sync with the clip
         actually on screen. Continuous playback (and コマ送り)
         advance S.clipPos inside advancePlayback, whose only UI
         refresh per frame is this function — without this the
         button kept showing the motion playback started from
         even after the clip changed (user report, 2026-12-08).
         Guarded to the same loaded-character condition
         updateControlStates uses, so the placeholder label
         before any load is untouched. */
      if (S.session || S.pendingRestore) {
        var motionLabel = clip ? "モーション " + pad(clip.slot, 3) : "モーション";
        var btnMotionEl = $("btnMotion");
        if (btnMotionEl && btnMotionEl.textContent !== motionLabel) btnMotionEl.textContent = motionLabel;
      }
    }
    function updateControlStates() {
      var hasSession = !!S.session || !!S.pendingRestore;
      /* The motion button follows the same loaded-character condition
         as play / seek: a character load is complete — and motion
         selection usable — as soon as the session exists OR a cached
         view is shown with its session pending lazy restore. It must
         not wait for the session that only the playback path used to
         build first. Every load path (fresh and cached, all titles)
         ends by calling this, so the button enables at load time. */
      $("btnMotion").disabled = !hasSession;
      $("btnPlay").disabled = !hasSession;
      $("btnPlay").classList.toggle("accent", S.playing);
      $("icoPlay").hidden = S.playing;
      $("icoPause").hidden = !S.playing;
      $("seekRange").disabled = !hasSession;
      $("btnFrameBack").disabled = !hasSession;
      $("btnFrameFwd").disabled = !hasSession;
      $("chipLoop").disabled = !hasSession;
      $("chipCont").disabled = !hasSession;
      $("chipHalf").disabled = !hasSession;
      $("btnFrameStep").disabled = !hasSession;
      syncSpeedChips();
      $("btnReset").disabled = !S.group;
      $("btnOutfitPrev").disabled = outfitNavTarget(-1) === null;
      $("btnOutfitNext").disabled = outfitNavTarget(1) === null;
      /* The closet is DOAX-only (user's instruction, 2026-12-07):
         the fighting titles and NGB bake body and costume into
         one model with no costume-only split in the data, so a
         costume-only rack cannot be built there. Hide the entry
         button entirely on every other title — not just disable
         it — so the mode does not appear to exist there. */
      $("railCloset").hidden = S.title !== "doax";
      $("railCloset").disabled = S.title !== "doax" || !S.sessionChar;
      /* The register button sits above the motion button in the
         bottom-right stack and is usable on every title (unlike
         the closet itself): it saves the current motion +
         position as this title + character's initial-display
         default (see saveDefaultPose). It needs a loaded
         character and a current motion, so it disables until
         both exist. */
      $("railSaveDefault").disabled = !S.charKey || !S.sessionChar || !curClip();
      /* The info copy button at the bottom-left needs a loaded
         character (its text identifies the costume on screen);
         the motion line degrades to なし without a clip, so no
         clip is required here. */
      $("railCopyInfo").disabled = !S.charKey || !S.sessionChar;
      $("btnMotionPrev").disabled = motionNavTarget(-1) === null;
      $("btnMotionNext").disabled = motionNavTarget(1) === null;
      var clip = curClip();
      $("btnTitle").textContent = (S.titleChosen || S.discs[S.title]) ? (TITLE_SHORT[S.title] || "タイトル") : "タイトル";
      $("btnChar").textContent = S.charKey ? charLabel() : "キャラクター";
      if (hasSession) $("btnMotion").textContent = clip ? "モーション " + pad(clip.slot, 3) : "モーション";
      /* The outfit picker is an independent rail button directly
         under 選択 (railOutfit, since 2026-12-08 — it used to be a
         row inside the 選択 panel): icon-only, so the current
         outfit's name rides on its aria-label, computed exactly
         as the panel row's text label was. */
      var outfitName;
      if (S.sessionChar) {
        var outfitGroup = S.title !== "doax" ? hairGroupOf(S.sessionChar, S.sessionChar.outfit_id) : null;
        var outfitStyle = outfitGroup ? hairStyleOf(S.sessionChar, S.sessionChar.outfit_id) : null;
        outfitName = (outfitGroup && outfitStyle)
          ? outfitLabelText(outfitGroup[0]) + "・" + outfitStyle[1]
          : (S.sessionChar.title || ("衣装 " + pad(S.sessionChar.outfit_id, 3)));
      } else if (S.title !== "doax" && S.charKey && settings.lastOutfit[S.title + ":" + S.charKey] !== undefined) {
        outfitName = "衣装 " + pad(settings.lastOutfit[S.title + ":" + S.charKey] + 1, 3);
      } else {
        outfitName = fightingHair(S.title, S.charKey || "") ? "衣装・髪型" : "衣装";
      }
      $("railOutfit").setAttribute("aria-label", outfitName);
      updateModeButton();
      updateRotateButton();
      updateLightFollowButton();
      updatePanelDisplaySettings();
      updateSeekUI();
      /* The closet's rack images are all pre-rendered ahead of
         time (never generated at open time): any character view
         settling here kicks the background pass, which fills
         whatever is still missing. The pass is per ISO and its
         images are shared by every character (rendered from
         Ayane — see closetEnsureThumbs), so it makes no
         difference which character's view settled. The closet
         is DOAX-only, so no pass runs for other titles. */
      if (S.title === "doax") closetEnsureThumbs();
    }
    function setPlaying(on) {
      var hadRestore = !!S.pendingRestore;
      ensureSession();
      if (!S.session) {
        /* Never fail silently: if a lazy restore was attempted, its
           own handler already logged the failure and set the status;
           otherwise say plainly that playback cannot start. A silent
           return here reads as a dead play button. */
        if (on && !hadRestore) setStatus("再生を開始できませんでした。キャラクターを読み込み直してください。");
        return;
      }
      S.playing = on;
      if (S.blink) S.blink.suspend();
      updateControlStates();
      saveTitleState(S.title);
    }

    /* right-edge rail + overlay panels (the stage stays full-screen;
       settings.dockOpen is a legacy key kept only so old stored
       settings still parse) */
    /* The bottom-right corner carries a vertical stack of
       detached buttons (user's requests, 2026-12-07/08): the
       背景と床 button (railScene) at the bottom, the film-strip
       motion button (railMotion) above it, and the
       初期表示デフォルト登録 button (railSaveDefault, not a
       panel toggle) at the top. The gear (railDisplay) moved to
       the bottom-left corner (user's request, 2026-12-08), with
       the info copy button (railCopyInfo) directly above it; the
       settings panel anchors to the bottom-left beside its gear,
       while the motion and scene panels keep their bottom-right
       anchor, so the top of the viewer stays visible while a
       menu is open. Each panel button toggles its own panel
       through RAIL_PANELS with the same behaviour. The 選択
       panel is the exception: railSelect sits at the top of the
       right-edge rail, so panelSelect anchors to the top, beside
       its button (see .panel-top). The rail itself runs:
       railSelect, railOutfit (the outfit picker as its own
       button, out of the 選択 panel since 2026-12-08), the
       outfit prev / next steppers, the btnRotate auto-rotate
       toggle, then btnReset (視点リセット) at the bottom.
       Play / pause is not in the rail (user's decision,
       2026-12-07): btnPlay sits in the motion panel's motion
       row, and tapping the stage starts playback through the
       same setPlaying, so the panel button's icon and accent
       state stay in sync via updateControlStates. railMotion
       uses a film-strip icon so it is not confused with the
       play/pause triangle. */
    var RAIL_PANELS = { railSelect: "panelSelect", railMotion: "panelMotion", railScene: "panelScene", railDisplay: "panelSettings", railLight: "panelLighting" };
    function closePanels() {
      Object.keys(RAIL_PANELS).forEach(function (rid) {
        $(RAIL_PANELS[rid]).hidden = true;
        $(rid).setAttribute("aria-expanded", "false");
      });
      /* panelTitle is not rail-toggled (it opens from inside the
         選択 panel), but it is a panel all the same: every close
         path — scrim, Escape, picking a row — goes through here */
      $("panelTitle").hidden = true;
      $("panelScrim").hidden = true;
    }
    function togglePanel(railId) {
      var panel = $(RAIL_PANELS[railId]);
      var willOpen = panel.hidden;
      closePanels();
      if (willOpen) {
        panel.hidden = false;
        $(railId).setAttribute("aria-expanded", "true");
        $("panelScrim").hidden = false;
      }
      return willOpen;
    }
    Object.keys(RAIL_PANELS).forEach(function (rid) {
      if (rid === "railDisplay") return; /* wired below: opening it renders its rows first */
      if (rid === "railLight") return; /* wired below: opening it syncs its sliders first */
      $(rid).addEventListener("click", function () { togglePanel(rid); });
    });
    $("panelScrim").addEventListener("click", closePanels);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") closePanels(); });
    /* picking something inside a panel opens its dialog — close the
       panel first so it is not left open behind the dialog */
    ["btnTitle", "btnChar", "btnMotion"].forEach(function (id) {
      $(id).addEventListener("click", closePanels);
    });
    $("btnTitle").addEventListener("click", openTitlePanel);
    $("btnChar").addEventListener("click", openCharDialog);
    /* 衣装 is an independent rail button under 選択 (railOutfit),
       not a panel row: it closes any open panel and opens the
       outfit dialog directly. */
    $("railOutfit").addEventListener("click", function () { closePanels(); openOutfitDialog(); });
    $("btnMotion").addEventListener("click", openMotionDialog);
    $("railDisplay").addEventListener("click", function () { if (togglePanel("railDisplay")) renderSettingsPanel(); });
    /* ライティング panel: sliders show the current title's saved
       values, so sync them from the title's lighting on open. */
    $("railLight").addEventListener("click", function () { if (togglePanel("railLight")) syncLightingPanel(); });
    /* Camera-follow light toggle (in the light stack under the
       render modes). On: the render loop parks the key light at
       the camera. Off: the light freezes where it is, and that
       frozen position is recorded as this title's saved position.
       The state is global and persists until turned off. */
    $("btnLightFollow").addEventListener("click", function () {
      settings.lightFollow = !settings.lightFollow;
      saveSettings();
      updateLightFollowButton();
      if (!settings.lightFollow) captureLightPosition();
    });
    /* Lighting sliders: live-apply on input and auto-save per
       title. applyModeLighting layers the values over the current
       title's base rig (standard mode only; clay keeps its rig). */
    $("lightIntensity").addEventListener("input", function () {
      saveLighting({ intensity: Number($("lightIntensity").value) || 0 });
      applyModeLighting(settings.display.mode);
    });
    $("lightTemp").addEventListener("input", function () {
      saveLighting({ temp: Number($("lightTemp").value) || 0 });
      applyModeLighting(settings.display.mode);
    });
    $("lightShadow").addEventListener("input", function () {
      saveLighting({ shadow: Number($("lightShadow").value) || 0 });
      applyModeLighting(settings.display.mode);
    });
    /* Reset: this title only, all four values — position included
       (the light returns to the framing default placement). The
       follow toggle is not part of the reset. */
    $("btnLightReset").addEventListener("click", function () {
      if (settings.lighting) delete settings.lighting[S.title];
      saveSettings();
      applyModeLighting(settings.display.mode);
      if (keyLight && lightAnchorCenter) {
        var r = lightAnchorRadius || 1;
        keyLight.position.copy(lightAnchorCenter).add(new THREE.Vector3(r * 2.2, r * 3.4, r * 1.8));
        keyLight.target.position.copy(lightAnchorCenter);
        keyLight.target.updateMatrixWorld();
      }
      syncLightingPanel();
    });
    Object.keys(MODE_BUTTONS).forEach(function (m) {
      $(MODE_BUTTONS[m]).addEventListener("click", function () {
        if (settings.display.mode === m) return;
        settings.display.mode = m;
        saveSettings();
        applyDisplaySettings();
        updateModeButton();
        saveTitleState(S.title);
      });
    });
    $("btnPlay").addEventListener("click", function () { setPlaying(!S.playing); });
    $("btnOutfitPrev").addEventListener("click", function () { stepOutfit(-1); });
    $("btnOutfitNext").addEventListener("click", function () { stepOutfit(1); });
    $("btnMotionPrev").addEventListener("click", function () { stepMotion(-1); });
    $("btnMotionNext").addEventListener("click", function () { stepMotion(1); });
    /* 背景 / 床 settings, moved from the settings dialog into the
       モーション panel */
    ["bgDark", "bgLight", "bgChecker"].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener("click", function () {
        var bg = el.getAttribute("data-bg");
        if (!bg || settings.display.bg === bg) { updatePanelDisplaySettings(); return; }
        settings.display.bg = bg;
        saveSettings(); applyDisplaySettings(); saveTitleState(S.title); updatePanelDisplaySettings();
      });
    });
    $("chipShadow").addEventListener("click", function () {
      settings.display.shadow = !settings.display.shadow;
      saveSettings(); applyDisplaySettings(); saveTitleState(S.title); updatePanelDisplaySettings();
    });
    $("chipGrid").addEventListener("click", function () {
      settings.display.grid = !settings.display.grid;
      saveSettings(); applyDisplaySettings(); saveTitleState(S.title); updatePanelDisplaySettings();
    });
    $("chipLoop").addEventListener("click", function () {
      S.loop = !S.loop; $("chipLoop").setAttribute("aria-pressed", S.loop ? "true" : "false");
    });
    $("chipCont").addEventListener("click", function () {
      S.cont = !S.cont; $("chipCont").setAttribute("aria-pressed", S.cont ? "true" : "false");
      ensureSession();
      if (S.session && curClip()) selectMotion(S.playlist[S.clipPos]);
    });
    /* Playback-speed chips: 0.5x and コマ送り are mutually
       exclusive (user's instruction, 2026-12-08) — turning one on
       turns the other off, so playback is always in exactly one
       of normal / half-speed / frame-step. The helpers are the
       single path that changes either flag, and syncSpeedChips
       keeps both chips' pressed states matched to the flags (it
       is also called from updateControlStates). */
    function syncSpeedChips() {
      $("chipHalf").setAttribute("aria-pressed", S.half ? "true" : "false");
      $("btnFrameStep").setAttribute("aria-pressed", S.frameStep ? "true" : "false");
    }
    function setHalf(on) {
      S.half = !!on;
      if (S.half) { S.frameStep = false; S.frameStepAcc = 0; }
      syncSpeedChips();
    }
    function setFrameStep(on) {
      S.frameStep = !!on;
      S.frameStepAcc = 0;
      if (S.frameStep) {
        S.half = false;
        /* Stepping counts whole frames from the frame on screen:
           drop any fractional position normal playback left. */
        S.tick = Math.floor(S.tick);
      }
      syncSpeedChips();
    }
    $("chipHalf").addEventListener("click", function () { setHalf(!S.half); });
    /* Frame step (コマ送り, user's requests 2026-12-08): sits to
       the right of the 0.5x chip in the motion panel. It is an
       on/off toggle, not a press-to-step button: while it is on
       AND playback is running, advancePlayback advances the
       motion exactly one frame at a time on a fixed slow cadence
       (see FRAME_STEP_INTERVAL there), following the same
       end-of-clip rules as normal playback. Turning it off
       returns to normal playback; turning it on turns 0.5x off
       (and vice versa, via the helpers above). Toggling it while
       paused changes nothing on screen until playback resumes. */
    $("btnFrameStep").addEventListener("click", function () { setFrameStep(!S.frameStep); });
    /* Manual -1F / +1F step buttons (user's request, 2026-12-08):
       flank the seek slider in the motion panel — -1F on its left,
       +1F on its right. Unlike the コマ送り toggle above (which
       auto-advances while playback runs), each press moves the
       position by exactly one whole frame, counted from the frame
       on screen (any fractional position normal playback left is
       dropped, the same snap setFrameStep applies), so a precise
       frame can be landed on by hand for a screenshot / GLB export
       without aiming the slider with a finger. The buttons only
       move the position: they never start or stop playback, and
       the コマ送り toggle is untouched (its accumulator restarts,
       so an auto step does not immediately follow a manual one).
       End-of-clip handling mirrors advancePlayback exactly: 連続
       moves to the adjacent motion in the playlist (wrapping from
       the last motion to the head, and in reverse from the head
       to the last motion) regardless of ループ; otherwise ループ
       wraps within the clip; otherwise the position clamps on the
       first / last frame. */
    function stepFrame(dir) {
      ensureSession();
      var clip = curClip();
      if (!clip || !clip.frames) return;
      var next = Math.floor(S.tick) + dir;
      if (next >= clip.frames) {
        if (S.cont && S.playlist.length) {
          S.clipPos = S.clipPos < S.playlist.length - 1 ? S.clipPos + 1 : 0;
          S.tick = 0;
        } else if (S.loop) {
          S.tick = 0;
        } else {
          S.tick = clip.frames - 1;
        }
      } else if (next < 0) {
        if (S.cont && S.playlist.length) {
          S.clipPos = S.clipPos > 0 ? S.clipPos - 1 : S.playlist.length - 1;
          var prevClip = curClip();
          S.tick = prevClip ? Math.max(0, prevClip.frames - 1) : 0;
        } else if (S.loop) {
          S.tick = clip.frames - 1;
        } else {
          S.tick = 0;
        }
      } else {
        S.tick = next;
      }
      S.frameStepAcc = 0;
      S.lastFrame = -1;
      updateControlStates();
      renderFrame();
      saveTitleState(S.title);
    }
    $("btnFrameBack").addEventListener("click", function () { stepFrame(-1); });
    $("btnFrameFwd").addEventListener("click", function () { stepFrame(1); });
    $("seekRange").addEventListener("input", function () {
      ensureSession();
      S.tick = Number($("seekRange").value) || 0;
      S.frameStepAcc = 0;
      S.lastFrame = -1;
      updateSeekUI();
      renderFrame();
    });
    $("seekRange").addEventListener("change", function () { saveTitleState(S.title); });
    "use strict";
    /* ================= three.js viewer ================= */
    var renderer, scene, camera, controls, loader, keyLight, ground, grid;
    var fillLight = null, rimLight = null, ambientLight = null;
    var viewerResize = null;
    /* Size the main viewer's framing is currently held at while
       the on-screen keyboard is up (see the resize handler in
       initViewer): 0/0 while no hold is active. frameCamera and
       currentFramingCenter solve against this size instead of
       the keyboard-shrunken stage size while a hold is active. */
    var viewerHeldW = 0, viewerHeldH = 0;
    var clayMat = null, wireMat = null, hideMat = null;
    var CLOTH_OUTFITS = { 63: 1, 65: 1, 67: 1, 72: 1, 73: 1, 74: 1, 144: 1, 146: 1, 148: 1, 150: 1, 219: 1, 220: 1, 221: 1, 222: 1 };

    /* WebGL context loss used to be invisible: the canvas went
       blank and only a reload helped, with nothing in the error
       log. Surface it (status line + server log) and allow the
       browser's restore path by preventing the default. */
    function watchContextLoss(glRenderer, label, onLost) {
      if (!glRenderer || !glRenderer.domElement) return;
      glRenderer.domElement.addEventListener("webglcontextlost", function (e) {
        e.preventDefault();
        try { setStatus("描画コンテキストが失われました（" + label + "）。復旧しない場合はページを再読み込みしてください。"); } catch (ignore) { /* status is best-effort */ }
        try { logError("WebGLコンテキスト喪失: " + label, new Error("webglcontextlost")); } catch (ignore) { /* log is best-effort */ }
        if (onLost) { try { onLost(); } catch (ignore) { /* best-effort */ } }
      });
      glRenderer.domElement.addEventListener("webglcontextrestored", function () {
        try { setStatus("描画コンテキストが復旧しました。"); } catch (ignore) { /* status is best-effort */ }
      });
    }
    function initViewer() {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      watchContextLoss(renderer, "メイン表示", null);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      /* The original app (Filament) grades with ToneMapper.Linear —
         no filmic curve. ACES rolled off the highlights, desaturated
         the colours and lifted the shadow side, which read as flat
         and washed out next to the original; Linear keeps the lit /
         unlit contrast the directional light actually produces. */
      renderer.toneMapping = THREE.LinearToneMapping;
      renderer.toneMappingExposure = 1.0;
      if ("outputColorSpace" in renderer && THREE.SRGBColorSpace) renderer.outputColorSpace = THREE.SRGBColorSpace;
      else if (THREE.sRGBEncoding) renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.domElement.style.display = "block";
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      renderer.domElement.style.touchAction = "none";
      $("stage").appendChild(renderer.domElement);

      scene = new THREE.Scene();
      /* FOV 40 matches the closet stage's camera (user's
         instruction, 2026-12-08): the main viewer's initial
         framing is the closet's, solved by the same
         fitBoxDistance over the same 20 px-margin rule, and
         the FOV is one of the values that solve depends on.
         The placeholder position below sits along the same
         (-1, 0.08, -0.55) framing direction frameCamera
         uses; frameCamera replaces it on the first load. */
      camera = new THREE.PerspectiveCamera(40, 1, 0.01, 200);
      camera.position.set(-2.4, 0.19, -1.32);

      try {
        var pmrem = new THREE.PMREMGenerator(renderer);
        var roomEnv = new THREE.RoomEnvironment();
        scene.environment = pmrem.fromScene(roomEnv, 0.04).texture;
        pmrem.dispose();
        if (roomEnv.dispose) roomEnv.dispose();
      } catch (e) { /* environment is optional */ }

      keyLight = new THREE.DirectionalLight(0xfff1dd, 3.0);
      keyLight.position.set(3, 5, 2.5);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.bias = -0.0002;
      scene.add(keyLight);
      /* The target must live in the scene from the start: the
         camera-follow light aims it at the controls target every
         frame, including before the first frameCamera adds it. */
      scene.add(keyLight.target);
      fillLight = new THREE.DirectionalLight(0xdfe8ff, 0.0);
      fillLight.position.set(-4, 2, -1); scene.add(fillLight);
      rimLight = new THREE.DirectionalLight(0xffe3b3, 0.0);
      rimLight.position.set(-1.5, 3, -4); scene.add(rimLight);
      ambientLight = new THREE.AmbientLight(0xffffff, 0.8);
      scene.add(ambientLight);

      ground = new THREE.Mesh(new THREE.CircleGeometry(30, 48), new THREE.ShadowMaterial({ opacity: 0.32 }));
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      scene.add(ground);

      grid = new THREE.GridHelper(4, 20, 0x8a8578, 0x55534c);
      grid.material.transparent = true;
      grid.material.opacity = 0.35;
      scene.add(grid);

      controls = new THREE.OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.autoRotateSpeed = -2.22; /* clockwise seen from above, ~27 s/rev */
      controls.addEventListener("end", function () { saveTitleState(S.title); });
      /* Tapping the model toggles playback (user's instruction,
         2026-12-08): a tap while stopped starts playback, and a
         tap while playing pauses it. A tap is a single-pointer
         press that ends within 10 px and 500 ms of where it
         started; a camera drag moves past that and never toggles
         anything, and a second pointer (pinch) cancels the tap,
         so drags and pinches never change the playback state.
         The listeners sit on the canvas itself, so presses on
         the right-edge rail, the panels or the dialogs —
         separate elements above the canvas — never reach them
         and cannot affect playback either. The toggle goes
         through setPlaying, the panel play button's own path,
         so the button's displayed state stays in sync — and
         because setPlaying restores the session first, the tap
         also starts playback from a cached view whose session
         has not been built yet (the state every reopened
         character starts in; the previous guard required the
         built session, so a tap there did nothing and only the
         play button worked). With nothing loaded the tap does
         nothing. */
      var tapStart = null;
      renderer.domElement.addEventListener("pointerdown", function (e) {
        if (tapStart || !e.isPrimary) { tapStart = null; return; }
        tapStart = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now() };
      });
      renderer.domElement.addEventListener("pointerup", function (e) {
        if (!tapStart || e.pointerId !== tapStart.id) return;
        var start = tapStart;
        tapStart = null;
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) return;
        if (Date.now() - start.t > 500) return;
        if (S.playing) { setPlaying(false); return; }
        if (!S.session && !S.pendingRestore) return;
        if (!curClip()) return;
        setPlaying(true);
      });
      renderer.domElement.addEventListener("pointercancel", function () { tapStart = null; });

      loader = new THREE.GLTFLoader();
      clayMat = new THREE.MeshStandardMaterial({ roughness: 0.88, metalness: 0.0 });
      clayMat.color.setRGB(0.58, 0.55, 0.52);
      clayMat.envMapIntensity = 0.2;
      /* Frame mode: white edge lines only, faces fully transparent.
         hideMat renders nothing (no color, no depth) so only the
         overlay lines show. The lines follow the original app
         (PreviewStyles.kt): a separate line primitive per mesh built
         from the mesh's UNIQUE edges (each shared edge once), drawn
         with an opaque unlit white material. The old overlay — a
         wireframe:true mesh at 45% opacity — drew every shared edge
         twice and, because the drawing buffer is capped at 1.5x
         pixel ratio, the browser upscaled it on high-density phones,
         so lines read thick and merged into a blur when zoomed out.
         LineSegments are always exactly one drawing-buffer pixel
         wide, and applyModelMode raises the pixel ratio to the
         device's native ratio in frame mode, so a line is one
         screen pixel at any zoom, as in the original.
         Apparent weight, though, is not width alone: Filament
         resolves its 1px lines through MSAA into the post-process
         pass, so a line that only partly covers a pixel lands as a
         grey blend, and most pixels of a diagonal line are partial.
         An opaque pure-white WebGL line covers at full strength
         wherever it lands and read visibly heavier than the
         original on device. The material therefore keeps the
         original's white but at reduced opacity, which reproduces
         that averaged, softer coverage; coincident edges (the
         lined pairs share positions) blend slightly brighter,
         as denser line work does in the original too.
         One step finer again (2026-12-05): a WebGL line can never
         be narrower than one drawing-buffer pixel, so the only
         way to thin the APPARENT line further is to spread that
         one pixel over more than one screen pixel and let the
         downscale average it away. Frame mode therefore renders
         at twice the native pixel ratio (supersampling — see
         applyModelMode), so each 1-buffer-pixel line lands on
         screen at roughly half coverage, and the opacity drops
         0.75 -> 0.6 on top of that. Combined, a line reads about
         0.3 of full white instead of 0.75 — one clear step
         finer — while coincident edges still blend brighter,
         exactly the density cue the softer coverage relies on.
         The supersampling is also the anti-aliasing fix: the
         render path is direct-to-canvas (no render target
         anywhere in the viewer; the only renders are the loop's
         and the screenshot's), and the context does request
         antialias:true — but default-framebuffer MSAA coverage
         for 1px lines is implementation-defined, is not
         controllable from three.js, and on device the diagonals
         still came out stair-stepped and heavy next to the
         original's MSAA-smoothed hairlines. SSAA does not depend
         on any of that: a diagonal drawn at 2x and downscaled by
         the compositor necessarily lands as graded partial-
         coverage pixels, smooth and fine like the original. */
      wireMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 });
      hideMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });

      /* Keyboard shrink hold (option 2, chosen by the user on
         2026-12-27): when the on-screen keyboard opens, Android
         shrinks the layout viewport and the stage with it, and
         applying that smaller height here re-solves the camera
         against the shrunken stage, so the model visibly shrinks
         to fit. Instead, a height-only shrink that arrives while
         an editable text field is focused — in this app the
         keyboard is raised only from the picker search field,
         which starts read-only and turns editable on tap — is
         treated as keyboard-caused: the renderer size and the
         camera aspect stay at the pre-keyboard size, and the
         canvas CSS box is pinned to the held height so the
         compositor does not squash the unchanged drawing buffer
         into the shrunken stage. The model keeps its original
         size, anchored to the top of the screen; its lower part
         is simply covered by the keyboard. The hold releases
         when the height grows back to the held height (keyboard
         closed) or the width changes (rotation / a real window
         resize), and the real size is applied then. Once a hold
         is entered it persists on height alone, so the keyboard
         changing height mid-session (suggestion bar, emoji
         panel) never re-frames either. */
      var appliedW = 0, appliedH = 0;
      function keyboardFocused() {
        var ae = document.activeElement;
        if (!ae || ae.readOnly || ae.disabled) return false;
        if (ae.tagName === "TEXTAREA") return true;
        if (ae.tagName !== "INPUT") return false;
        var t = (ae.type || "text").toLowerCase();
        return t === "text" || t === "search" || t === "email" ||
          t === "url" || t === "tel" || t === "number" || t === "password";
      }
      var resize = function () {
        var w = $("stage").clientWidth, h = $("stage").clientHeight;
        if (!w || !h) return;
        if (appliedW && w === appliedW && h < appliedH &&
            (viewerHeldH || keyboardFocused())) {
          viewerHeldW = appliedW;
          viewerHeldH = appliedH;
          renderer.domElement.style.height = appliedH + "px";
          return;
        }
        viewerHeldW = 0;
        viewerHeldH = 0;
        renderer.domElement.style.height = "100%";
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        appliedW = w;
        appliedH = h;
      };
      if (window.ResizeObserver) new ResizeObserver(resize).observe($("stage"));
      window.addEventListener("resize", resize);
      viewerResize = resize;
      resize();

      var lastTs = 0;
      (function loop(ts) {
        requestAnimationFrame(loop);
        var dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0;
        lastTs = ts;
        try {
          /* While the closet (着せ替え) screen is open, the main
             view is frozen exactly as it was at the moment the
             closet opened — pose, motion position and camera —
             and resumes untouched when the closet closes. The
             closet runs its own sessions and its own render
             loop, so nothing here is shared with it. */
          if (!S.closetOpen) {
            if (S.playing && S.session) advancePlayback(dt);
            controls.update();
            renderFrame();
            /* Camera-follow light: while the toggle is on, the key
               light sits exactly at the camera and aims at the
               controls target, so orbiting the camera moves the
               light with it. Turning the toggle off simply stops
               this copy — the light stays frozen where it was. */
            if (settings.lightFollow && keyLight) {
              keyLight.position.copy(camera.position);
              keyLight.target.position.copy(controls.target);
              keyLight.target.updateMatrixWorld();
            }
            renderer.render(scene, camera);
          }
        } catch (e) { /* keep the loop alive; errors surface via status on demand paths */ }
      })(0);
    }

    function applyDisplaySettings() {
      var d = settings.display;
      var wrap = $("stageWrap");
      wrap.classList.remove("bg-dark", "bg-light", "bg-checker");
      wrap.classList.add("bg-" + d.bg);
      if (ground) ground.visible = d.shadow;
      if (keyLight) keyLight.castShadow = d.shadow;
      if (grid) grid.visible = d.grid;
      if (controls) controls.autoRotate = d.rotate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (typeof updatePanelDisplaySettings === "function") updatePanelDisplaySettings();
      applyModelMode();
    }
    /* Clay is the standard rendering with only the colour replaced
       by shading — not a separate simplified material. The old code
       swapped every mesh to one shared opaque MeshStandardMaterial,
       which dropped, per original material:
         - side: every exported material is doubleSided, the shared
           clay material is FrontSide, so thin sheets (hair cards,
           cloth) lost their back faces;
         - transparent / opacity: BLEND materials became opaque;
         - the base-colour texture's alpha channel: the bangs are a
           textured sheet whose strand gaps and partings live in that
           alpha, so opaque clay filled the gaps in and the bangs
           rendered as one solid plate covering the eyes;
         - material arrays (one entry per geometry group) collapsed
           to a single material, and transparent-pass layering /
           render order was lost with the transparent flag.
       So each original material now gets a clay variant that keeps
       all of those and changes only the colour response: the clay
       base colour, a matte roughness, and — for textured materials —
       the map kept for its alpha alone (the shader hook below puts
       the flat clay colour back after the map sample, so the
       texture's RGB never tints the clay). Variants are built
       lazily when clay is applied — after repairTextures has had
       its chance to substitute texture objects on the originals —
       and shared per original material within the loaded model. */
    var CLAY_RGB = [0.58, 0.55, 0.52];
    function makeClayMaterial(orig) {
      var mat = new THREE.MeshStandardMaterial({ roughness: 0.88, metalness: 0.0 });
      mat.color.setRGB(CLAY_RGB[0], CLAY_RGB[1], CLAY_RGB[2]);
      /* The room environment is image-based fill: at full strength it
         washes clay shading flat. Keep only a little of it so the
         directional lights carry the modelling. */
      mat.envMapIntensity = 0.2;
      mat.side = orig.side;
      mat.transparent = orig.transparent;
      mat.opacity = orig.opacity;
      mat.alphaTest = orig.alphaTest || 0;
      mat.depthWrite = orig.depthWrite;
      mat.depthTest = orig.depthTest;
      mat.userData.isClayVariant = true;
      if (orig.map) {
        mat.map = orig.map;
        mat.onBeforeCompile = function (shader) {
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <map_fragment>",
            "#include <map_fragment>\n\tdiffuseColor.rgb = vec3(" +
              CLAY_RGB[0] + ", " + CLAY_RGB[1] + ", " + CLAY_RGB[2] + ");"
          );
        };
        mat.customProgramCacheKey = function () { return "clay-alpha-v1"; };
      }
      return mat;
    }
    function clayVariantFor(orig, cache) {
      if (!orig) return clayMat;
      if (Array.isArray(orig)) {
        return orig.map(function (m) { return clayVariantFor(m, cache); });
      }
      /* The map is part of the key: texture repair can swap a
         material's texture object after the variant was built, and
         the variant must then be rebuilt against the new texture. */
      var key = orig.uuid + "|" + (orig.map ? orig.map.uuid : "");
      var hit = cache.get(key);
      if (hit) return hit;
      var variant = makeClayMaterial(orig);
      cache.set(key, variant);
      return variant;
    }
    function clayForTarget(t) {
      var cache = S.clayCache || (S.clayCache = new Map());
      return clayVariantFor(t.orig, cache);
    }
    /* Standard mode mirrors the original app's Filament rig
       (ViewerActivity.kt): ONE directional light (100 000 lux,
       direction (-0.45, -0.85, 0.65)) plus a flat uniform indirect
       term (irradiance (0.9, 0.9, 0.9) at 30 000 — an ambient ratio
       of ≈0.27 against the key). There is no fill and no rim light
       in the original; the extra fill / rim here, the full-strength
       RoomEnvironment IBL and the ACES curve were what flattened the
       shading and paled the skin and costume colours. Standard mode
       therefore runs key 3.0 / ambient 0.8 (≈0.27) with fill and rim
       off, and showGlb caps the model materials' envMapIntensity so
       the room IBL cannot wash the shadow side back up.
       Clay keeps its own harder rig (stronger key, weaker fill /
       rim / ambient) so lit and shadow sides separate and the
       shape's relief reads.
       NINJA GAIDEN Black is the one exception to the standard
       rig (2026-12-07, user direction; rebuilt the same day
       after the user reported the first version's difference
       was imperceptible). The rebuild is grounded in the
       original game's own screens and footage (official Xbox
       promo shot of Ryu vs a fiend; the Murai dojo fight at
       sunset; the Tairon rooftop cutscene with Rachel; the
       underground aqueduct on the back-compat render of the
       original assets), which agree on one look:
         - a single hard, warm key (sunset / lamp amber): the
           lit side of skin and cloth goes bright and warm;
         - a shadow side that falls nearly to black — the
           ambient floor is very low, so Ryu's black suit loses
           its shadow side entirely and reads by its lit edges;
         - what little shadow fill exists is COOL (blue-grey
           night / stone ambient), giving the warm-lit /
           cool-shadow split the game is known for;
         - leather and metal answer with tight, glossy
           specular streaks (the suit's sheen, the forehead
           protector, blade edges) — the Xbox's per-pixel
           specular, not a matte wrap;
         - skin is the brightest thing in frame (Rachel's
           pale, almost glowing skin against her black outfit).
       The first NGB rig (key 3.4 / fill 0.30 / rim 1.1 /
       ambient 0.45, colours untouched) kept the standard
       rig's peak and let the new fill lift the shadow side
       back to roughly the standard floor, so the two rigs
       photographed almost identically — hence the user's
       report. This rig instead moves BOTH ends and the
       colours: key 4.6 in amber (0xffd9a3), ambient cut to
       0.22 and tinted cool (0x93a7cc), fill down to 0.15 in
       cool blue (0xa9c2ea) — just enough to keep texture
       legible in shadow without lifting it. The rim needs
       more than a new intensity: at its shared position
       (-1.5, 3, -4) it sits on the CAMERA side of the
       default view, so raising it there front-fills the
       visible side and cancels the ambient cut (measured
       while tuning this rig: with the rim left in place the
       shadow-side regions came out BRIGHTER than under the
       old rig). For this title the rim therefore moves
       behind the model to (2.5, 2.2, 3.2) — the key's
       side — at 2.6 warm (0xffe2b0), raking the far
       silhouette and feeding speculars instead of filling;
       the standard branch restores its position with
       everything else. Peak on a key-facing surface rises
       to ≈4.8 (brighter than standard's 3.8, which is what
       the original's bright skin needs), while the shadow
       floor drops to ≈0.4 against standard's ≈0.8.
       Verified by rendering the reference GLBs of all four
       characters (Ryu, Rachel, Murai, Ayane) under the old
       and new rigs with this viewer's own renderer, framing
       and stage colour: the black suits and boots fall
       visibly deeper with a cool cast, skin keeps its warm
       brightness against them (that skin-to-costume
       contrast is the original's signature), and the metal
       fittings — Ryu's gold arm ring, Rachel's shin guards,
       Ayane's gold bangles, Murai's vest discs — pick up
       the tight glints the matte rig smeared out. showGlb backs this up on
       the material side for this title only: the IBL cap
       drops to 0.10 so the room environment cannot wash the
       shadow side back up, and the baked roughness of 1.0
       (fully matte — every title bakes it) is overridden to
       0.55 so the key and rim produce the original's tight
       leather / metal speculars instead of a broad matte
       wrap.
       Darkening pass (2026-12-07, later the same day, user
       direction after checking the rebuild on a real device):
       the rebuilt rig still read too bright overall. Tuning
       only the four lights could not fix that, and measuring
       why found the real cause: in this three.js build the
       RoomEnvironment IBL is governed by
       scene.environmentIntensity (default 1.0), and the
       per-material envMapIntensity cap set in showGlb is
       INERT — varying it (0 / 0.05 / 0.5, with and without
       needsUpdate) leaves the render pixel-identical, while
       the environment alone supplies roughly three quarters
       of the model's visible illumination (Ayane, old rig:
       mean luminance 97.9 with it, 23.2 from the lights
       alone). So the "IBL cap" sentences above describe an
       intent this renderer never honoured, on any title.
       This pass therefore turns the environment itself down
       for this title only — scene.environmentIntensity
       0.35, restored to 1.0 by the shared branch so the
       other titles and clay render exactly as before — and
       trims the lights on top: key 4.6 → 3.2, ambient
       0.22 → 0.10, fill 0.15 → 0.06, rim 2.6 → 2.0 (rim
       drops least and keeps its position and warm colour:
       it holds the silhouette and the metal glints). The
       user's yardstick is Ayane: hooded, her face should
       fall hard into the hood's shadow, while the model as
       a whole must not crush to black. Verified by rendering
       the reference GLBs of all four characters (Ryu,
       Rachel, Murai, Ayane) under the old and new setups at
       one identical camera with this viewer's own renderer:
       mean luminance falls ≈38% on all four (Ayane
       97.9 → 61.1, her head band 97.6 → 60.0), the fraction
       of pixels crushed below 8/255 stays at 0–0.24%, Ryu's
       black suit falls deep and reads by its lit edges
       while Rachel's skin stays the brightest thing in
       frame — the original's signature, kept.
       Colours are set in every branch so switching
       titles restores the shared rig exactly; tone mapping
       and exposure are untouched, clay keeps its own rig,
       and the other three titles are unchanged. */
    /* ================= user lighting =================
       Four per-title values, auto-saved in settings.lighting and
       resettable from the ライティング panel:
         - position: the key light's offset from the model centre,
           in bounding-sphere radii (the same units frameCamera's
           default placement uses). Set by the camera-follow toggle:
           while it is on, the render loop parks the key light at
           the camera; turning it off freezes the light in the
           world, and the frozen offset is what gets saved. The
           follow state itself is global (settings.lightFollow) and
           holds across title / character changes until the toggle
           is turned off.
         - intensity （強さ）: a multiplier on the key light.
         - temp （色）: -1 (cool) .. +1 (warm), lerping the key
           colour away from the rig's base colour.
         - shadow （影の濃さ）: scales the ambient floor — the
           ambient light and the environment intensity together —
           so unlit faces fall darker (or lift) without touching
           the key.
       The adjustments layer ON TOP of each title's base rig in
       applyModeLighting; at the defaults (1 / 0 / 0.5, factor 1)
       every title renders exactly as before, Black included. Clay
       takes the light POSITION only — its own rig values are never
       scaled — and the wireframe lines are unlit, so nothing here
       reaches them. Display-only: no cache key changes. */
    var LIGHTING_DEFAULTS = { intensity: 1, temp: 0, shadow: 0.5, pos: null };
    var lightAnchorCenter = null, lightAnchorRadius = 1;
    function titleLighting(titleId) {
      var all = settings.lighting || {};
      var L = all[titleId];
      return {
        intensity: L && typeof L.intensity === "number" ? L.intensity : LIGHTING_DEFAULTS.intensity,
        temp: L && typeof L.temp === "number" ? L.temp : LIGHTING_DEFAULTS.temp,
        shadow: L && typeof L.shadow === "number" ? L.shadow : LIGHTING_DEFAULTS.shadow,
        pos: L && Array.isArray(L.pos) && L.pos.length === 3 ? L.pos : null
      };
    }
    function saveLighting(patch) {
      if (!settings.lighting) settings.lighting = {};
      var L = titleLighting(S.title);
      if (patch) Object.keys(patch).forEach(function (k) { L[k] = patch[k]; });
      settings.lighting[S.title] = L;
      saveSettings();
    }
    /* Record the key light's current position as this title's
       saved offset. Needs the framing anchor frameCamera stored;
       without a framed model there is nothing to anchor to. */
    function captureLightPosition() {
      if (!keyLight || !lightAnchorCenter) return;
      var off = keyLight.position.clone().sub(lightAnchorCenter).divideScalar(lightAnchorRadius || 1);
      saveLighting({ pos: [off.x, off.y, off.z] });
    }
    function updateLightFollowButton() {
      var btn = $("btnLightFollow");
      if (btn) btn.setAttribute("aria-pressed", settings.lightFollow ? "true" : "false");
    }
    function syncLightingPanel() {
      var L = titleLighting(S.title);
      $("lightIntensity").value = L.intensity;
      $("lightTemp").value = L.temp;
      $("lightShadow").value = L.shadow;
    }
    /* The standard (non-clay) rig values for the current title,
       with the user's per-title lighting adjustments layered on
       (at the defaults every factor is neutral, so the base rigs
       are reproduced exactly). This is the single source the
       main viewer, the closet stage and the closet's rack
       renderer all read, so the three can never drift apart —
       the closet's lighting IS the main viewer's (user's
       instruction, 2026-12-07). Clay never reads this: it keeps
       its own rig and reflects the light position alone. */
    function mainLightingValues() {
      var keyI, keyC, fillI, fillC, rimI, rimC, rimX, rimY, rimZ, ambI, ambC, envI;
      if (S.title === "ngb") {
        keyI = 3.2; keyC = 0xffd9a3;
        fillI = 0.06; fillC = 0xa9c2ea;
        rimI = 2.0; rimC = 0xffe2b0; rimX = 2.5; rimY = 2.2; rimZ = 3.2;
        ambI = 0.10; ambC = 0x93a7cc;
        envI = 0.35;
      } else {
        keyI = 3.0; keyC = 0xfff1dd;
        fillI = 0.0; fillC = 0xdfe8ff;
        rimI = 0.0; rimC = 0xffe3b3; rimX = -1.5; rimY = 3; rimZ = -4;
        ambI = 0.8; ambC = 0xffffff;
        envI = 1.0;
      }
      var keyCol = new THREE.Color(keyC);
      var L = titleLighting(S.title);
      keyI *= L.intensity;
      var sf = Math.pow(6, 0.5 - L.shadow);
      ambI *= sf;
      envI *= sf;
      if (L.temp > 0) keyCol.lerp(new THREE.Color(0xffab5e), L.temp * 0.55);
      else if (L.temp < 0) keyCol.lerp(new THREE.Color(0x9db9ff), -L.temp * 0.55);
      return { keyI: keyI, keyCol: keyCol, fillI: fillI, fillC: fillC,
        rimI: rimI, rimC: rimC, rimPos: [rimX, rimY, rimZ], ambI: ambI, ambC: ambC, envI: envI };
    }
    /* Apply mainLightingValues() to any scene's copy of the rig
       (the closet stage and its rack renderer carry their own
       four lights; positions are the caller's business — see
       closetAimLights). */
    function applyLightingValues(lights, sc, v) {
      if (lights.key) { lights.key.intensity = v.keyI; lights.key.color.copy(v.keyCol); }
      if (lights.fill) { lights.fill.intensity = v.fillI; lights.fill.color.setHex(v.fillC); }
      if (lights.rim) { lights.rim.intensity = v.rimI; lights.rim.color.setHex(v.rimC); }
      if (lights.ambient) { lights.ambient.intensity = v.ambI; lights.ambient.color.setHex(v.ambC); }
      if (sc && "environmentIntensity" in sc) sc.environmentIntensity = v.envI;
    }
    function applyModeLighting(mode) {
      var clay = mode === "clay";
      if (!clay) {
        var v = mainLightingValues();
        if (keyLight) { keyLight.intensity = v.keyI; keyLight.color.copy(v.keyCol); }
        if (fillLight) { fillLight.intensity = v.fillI; fillLight.color.setHex(v.fillC); }
        if (rimLight) { rimLight.intensity = v.rimI; rimLight.color.setHex(v.rimC); rimLight.position.set(v.rimPos[0], v.rimPos[1], v.rimPos[2]); }
        if (ambientLight) { ambientLight.intensity = v.ambI; ambientLight.color.setHex(v.ambC); }
        if (scene && "environmentIntensity" in scene) scene.environmentIntensity = v.envI;
        return;
      }
      /* Clay rig (its own values; the user adjustments never
         reach it — it takes the light position alone). */
      var keyCol = new THREE.Color(0xfff1dd);
      if (keyLight) { keyLight.intensity = 3.8; keyLight.color.copy(keyCol); }
      if (fillLight) { fillLight.intensity = 0.18; fillLight.color.setHex(0xdfe8ff); }
      if (rimLight) { rimLight.intensity = 1.5; rimLight.color.setHex(0xffe3b3); rimLight.position.set(-1.5, 3, -4); }
      if (ambientLight) { ambientLight.intensity = 0.06; ambientLight.color.setHex(0xffffff); }
      if (scene && "environmentIntensity" in scene) scene.environmentIntensity = 1.0;
    }
    function applyModelMode() {
      var mode = settings.display.mode;
      applyModeLighting(mode);
      /* Frame lines are one drawing-buffer pixel wide; they read as
         one screen pixel only when the buffer matches the device's
         native resolution, so frame mode renders at the full device
         pixel ratio with no cap (the original's Filament surface is
         the physical panel itself; the earlier min(dpr, 3) cap
         left higher-density panels upscaling the buffer, which
         thickened the lines) and the other modes keep the 1.5x
         cap. Frame mode goes further and SUPERSAMPLES at 2x the
         native ratio (capped at 6): the compositor downscales the
         larger buffer to the panel, so each 1-buffer-pixel line
         averages to roughly half a screen pixel of coverage and
         reads visibly finer than a true 1px line (see the wireMat
         note in initViewer). This is also what smooths the
         diagonals: rendering is direct-to-canvas with
         antialias:true, but default-framebuffer MSAA coverage of
         1px lines proved unreliable on device, while a 2x
         downscale grades every diagonal's edge pixels by
         construction. Frame mode draws only unlit lines over
         hidden faces, so the extra fill cost is negligible;
         screenshots taken in frame mode come out at the higher
         buffer resolution, which is harmless. */
      if (renderer) {
        var dpr = window.devicePixelRatio || 1;
        var want = mode === "wire" ? Math.min(dpr * 2, 6) : Math.min(dpr, 1.5);
        if (renderer.getPixelRatio() !== want) {
          renderer.setPixelRatio(want);
          if (viewerResize) viewerResize();
        }
      }
      if (!S.group) return;
      S.patchTargets.forEach(function (t) {
        if (mode === "normal") { t.mesh.material = t.orig; t.overlay.visible = false; }
        else if (mode === "clay") { t.mesh.material = clayForTarget(t); t.overlay.visible = false; }
        else { t.mesh.material = hideMat; t.overlay.visible = true; }
      });
    }

    function modelBox(object) { return new THREE.Box3().setFromObject(object); }
    function placeFloor(box) {
      var sphere = box.getBoundingSphere(new THREE.Sphere());
      var radius = Math.max(sphere.radius, 0.001);
      /* NGB poses are authored with the ground at y = 0 (measured on
         the real ISO for all four characters: at contact frames the
         soles sit at y ≈ 0), so for this title the floor must never
         float above that plane. The floor is placed once, from the
         load frame's bounding box, and motion selection does not
         re-place it — and Ayane's catalog leads with a jump motion
         whose first frame is airborne (bounding-box min y = +0.3131,
         measured), so her floor stayed 0.31 m above the ground and
         every one of her motions read as sunk below it. The other
         three characters lead with grounded motions (min y <= 0),
         so the clamp leaves their floors untouched; frames at or
         below the ground keep the bounding-box placement, and the
         other titles are unaffected. */
      var floorY = box.min.y;
      if (S.title === "ngb" && floorY > 0) floorY = 0;
      ground.position.y = floorY - radius * 0.002;
      grid.position.y = floorY + 0.0005;
      var gs = radius * 4;
      grid.scale.set(gs / 4, 1, gs / 4);
    }
    /* Height fit for a character display (user's instruction,
       2026-12-07): when a character is opened, its height is
       computed against the drawing area it opens into and shown
       at the largest size that fits, leaving about 20 px of
       clear space above and below. fitBoxDistance solves, over
       the model's ACTUAL vertices, the smallest camera distance
       — the camera sitting at centre + dir * dist and looking
       at the centre — at which every vertex projects inside
       the viewport shrunk by marginPx on all four sides, and
       returns that distance together with the framing centre.
       The centre is the box centre shifted along the camera's
       up axis so the projected silhouette sits centred in the
       shrunk viewport: the top and bottom margins then both
       come out at about marginPx, instead of one side taking
       all the slack the silhouette's asymmetry leaves. The
       side margins only act as a guard for wide models in
       narrow areas; the height is the fit that decides the
       size. The per-vertex solve uses each vertex's own depth,
       so the fit is exact for the silhouette rather than an
       approximation at the centre plane. When the area's pixel
       size is unknown (the element is not laid out yet) the
       margins drop out and the plain full-frame fit is
       returned; an object with no geometry at all falls back
       to the bounding-box corner solve.
       Why vertices, not the box's eight corners (measured
       2026-12-07): a corner of a humanoid's box — head-top
       height combined with arm's-width x and torso depth — is
       a point no vertex occupies, and fitting to those phantom
       corners overshot the distance badly. Run with this
       file's own three.js on a round-part humanoid of the same
       proportions, the corner fit left 50–67 px margins on a
       700 px stage where 20 px were asked, and on the user's
       phone the character rendered at about 71% of the closet
       stage's height with ~14% empty space above and below
       (user's screenshot, 2026-12-07). The vertex solve on the
       same humanoid lands the top margin at exactly 20 px. */
    function fitBoxDistance(cam, object, box, dir, marginPx, vpW, vpH) {
      var center = box.getCenter(new THREE.Vector3());
      var tanHalf = Math.tan(cam.fov * Math.PI / 180 / 2);
      var fwd = dir.clone().negate();
      var right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0));
      if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
      right.normalize();
      var up = new THREE.Vector3().crossVectors(right, fwd).normalize();
      var fy = vpH > marginPx * 2 ? (vpH - marginPx * 2) / vpH : 1;
      var fx = vpW > marginPx * 2 ? (vpW - marginPx * 2) / vpW : 1;
      var tanHalfW = tanHalf * Math.max(cam.aspect, 0.05);
      /* Per-vertex offsets from the box centre in the camera
         basis, as flat [up, right, fwd] triples. */
      var pts = [];
      if (object) {
        object.updateWorldMatrix(false, true);
        var v = new THREE.Vector3();
        object.traverse(function (o) {
          if (!o.isMesh || !o.geometry) return;
          var pos = o.geometry.getAttribute("position");
          if (!pos) return;
          for (var i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).sub(center);
            pts.push(v.dot(up), v.dot(right), v.dot(fwd));
          }
        });
      }
      function solve(shift) {
        var dist = 0;
        for (var i = 0; i < pts.length; i += 3) {
          var needH = Math.abs(pts[i] - shift) / (tanHalf * fy) - pts[i + 2];
          var needW = Math.abs(pts[i + 1]) / (tanHalfW * fx) - pts[i + 2];
          if (needH > dist) dist = needH;
          if (needW > dist) dist = needW;
        }
        return dist;
      }
      var dist = 0, shift = 0;
      if (pts.length) {
        dist = solve(0);
        if (isFinite(dist) && dist > 0) {
          /* Centre the projected silhouette vertically: find
             the shift along up that makes the top and bottom
             projected extremes mirror each other, then re-solve
             the distance for the shifted centre, so the fit
             still holds exactly for the centre actually used. */
          var topN = -Infinity, botN = Infinity, topU = 0, botU = 0, topD = 1, botD = 1;
          for (var j = 0; j < pts.length; j += 3) {
            var den = (dist + pts[j + 2]) * tanHalf;
            var ndc = pts[j] / den;
            if (ndc > topN) { topN = ndc; topU = pts[j]; topD = den; }
            if (ndc < botN) { botN = ndc; botU = pts[j]; botD = den; }
          }
          if (topN > botN) shift = (topU * botD + botU * topD) / (topD + botD);
          if (!isFinite(shift)) shift = 0;
          if (shift) dist = solve(shift);
        }
      } else {
        for (var xi = 0; xi < 2; xi++) for (var yi = 0; yi < 2; yi++) for (var zi = 0; zi < 2; zi++) {
          var o = new THREE.Vector3(
            xi ? box.max.x : box.min.x,
            yi ? box.max.y : box.min.y,
            zi ? box.max.z : box.min.z
          ).sub(center);
          var depth = o.dot(fwd);
          var needH = Math.abs(o.dot(up)) / (tanHalf * fy) - depth;
          var needW = Math.abs(o.dot(right)) / (tanHalfW * fx) - depth;
          if (needH > dist) dist = needH;
          if (needW > dist) dist = needW;
        }
      }
      return { dist: dist, center: center.addScaledVector(up, shift) };
    }
    function frameCamera(box, object) {
      var sphere = box.getBoundingSphere(new THREE.Sphere());
      var radius = Math.max(sphere.radius, 0.001);
      /* The framing direction is the closet stage's own
         (-1, 0.08, -0.55), transplanted to the main viewer at
         the user's instruction (2026-12-08): the closet's
         near-level initial view — the character seen almost
         straight from the front-side, barely above her eye
         line — replaces the main view's former higher
         (-1, 0.45, -0.55) look-down angle, so a character
         opens here exactly as she opens in the closet. The
         camera's field of view matches the closet's too
         (40 degrees, set in initViewer), so the shared
         fitBoxDistance below solves the same distance the
         closet's closetStageFrame solves for the same model
         in the same-sized area. */
      var dir = new THREE.Vector3(-1, 0.08, -0.55).normalize();
      /* The character's height is fitted to the stage at open
         time (see fitBoxDistance): as large as the drawing area
         allows, with about 20 px of space above and below. This
         replaces the former bounding-sphere fit with its fixed
         1.8x zoom past full frame. frameCamera is the single
         framing path — initial display and the viewpoint reset
         button both come through here. */
      var fs = framingStageSize();
      var fit = fitBoxDistance(camera, object || null, box, dir, 20, fs.w, fs.h);
      var dist = fit.dist;
      if (!isFinite(dist) || dist <= 0) dist = radius * 2;
      var center = fit.center;
      /* A registered initial pose carries the rotation centre
         recomputed from that pose at registration time (see
         saveDefaultPose): the initial display — and the
         viewpoint reset, which comes through here too — orbits
         that saved centre instead of the centre this load's
         framing pose would give, so the centre is the same at
         registration, at the next launch, and in the closet
         (closetStageFrame reads the same saved centre). The
         fit distance above still comes from the model actually
         loaded, so the framing size is unchanged. */
      var savedCenter = savedPoseCenter(S.title, S.charKey);
      if (savedCenter) center = savedCenter;
      controls.target.copy(center);
      camera.position.copy(center).addScaledVector(dir, dist);
      camera.near = Math.max(dist / 100, 0.001);
      camera.far = dist * 40;
      camera.updateProjectionMatrix();
      /* Anchor for the per-title saved light position: offsets are
         stored relative to this centre, in radii, so the same
         saved position frames any character of the title. A saved
         position wins over the default placement; while the
         camera-follow light is on the render loop overrides the
         position every frame anyway. */
      lightAnchorCenter = center.clone();
      lightAnchorRadius = radius;
      var savedLightPos = titleLighting(S.title).pos;
      if (savedLightPos) {
        keyLight.position.copy(center).add(new THREE.Vector3(savedLightPos[0] * radius, savedLightPos[1] * radius, savedLightPos[2] * radius));
      } else {
        keyLight.position.copy(center).add(new THREE.Vector3(radius * 2.2, radius * 3.4, radius * 1.8));
      }
      keyLight.target.position.copy(center);
      scene.add(keyLight.target);
      var sc = keyLight.shadow.camera;
      sc.left = -radius * 1.6; sc.right = radius * 1.6; sc.top = radius * 1.6; sc.bottom = -radius * 1.6;
      sc.near = 0.1; sc.far = radius * 12; sc.updateProjectionMatrix();
      controls.update();
    }

    function disposeGroup(obj) {
      var geoms = {}, mats = {};
      obj.traverse(function (o) {
        if (!o.isMesh && !o.isLine) return;
        if (o.geometry && !geoms[o.geometry.uuid]) { geoms[o.geometry.uuid] = true; o.geometry.dispose(); }
        var list = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
        list.forEach(function (m) {
          if (m === clayMat || m === wireMat || m === hideMat || mats[m.uuid]) return;
          if (m.userData && m.userData.isClayVariant) {
            /* A clay variant shares its map with the original
               material: release the variant itself, never the
               shared texture. */
            mats[m.uuid] = true;
            m.dispose();
            return;
          }
          mats[m.uuid] = true;
          Object.keys(m).forEach(function (k) { var v = m[k]; if (v && v.isTexture) v.dispose(); });
          m.dispose();
        });
      });
    }
    /* Clay variants are derived materials that are NOT attached to
       the group while the display mode is normal, so disposeGroup
       never reaches them: dropping the cache map without disposing
       leaked their GPU programs on every model clear. */
    function disposeClayCache() {
      if (S.clayCache) {
        S.clayCache.forEach(function (m) { try { if (m && m.dispose) m.dispose(); } catch (e) { /* best-effort */ } });
      }
      S.clayCache = new Map();
    }
    function clearModel() {
      if (S.group) {
        scene.remove(S.group);
        disposeGroup(S.group);
        S.group = null;
        S.patchTargets = [];
        S.frameTargets = [];
        disposeClayCache();
        S.displaySession = null;
        /* The light anchor belongs to the removed model: drop it
           so a state save landing between this clear and the next
           load's frameCamera cannot record the old model's light
           offset against the new title. */
        lightAnchorCenter = null;
      }
    }

    /* ---- texture repair (data: URL re-decode), as in the proven GLB viewer ---- */
    function parseGlb(buf) {
      try {
        var dv = new DataView(buf);
        if (dv.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) return null;
        var jsonLen = dv.getUint32(12, true);
        var json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
        var off = 20 + jsonLen, bin = null;
        if (off + 8 <= dv.byteLength) {
          var binLen = dv.getUint32(off, true);
          bin = new Uint8Array(buf, off + 8, binLen);
        }
        return { json: json, bin: bin };
      } catch (e) { return null; }
    }
    function bytesToDataUrl(bytes, mime) {
      var bin = "", CHUNK = 0x8000, i;
      for (i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
      return "data:" + (mime || "application/octet-stream") + ";base64," + btoa(bin);
    }
    function textureImageBroken(tex) {
      var img = tex.image;
      if (!img) return true;
      var w = img.naturalWidth != null ? img.naturalWidth : img.width;
      var h = img.naturalHeight != null ? img.naturalHeight : img.height;
      return !(typeof w === "number" && typeof h === "number" && w > 0 && h > 0);
    }
    function decodeTextureJobs(jobs) {
      if (!jobs.length) return Promise.resolve();
      var failed = false;
      var pending = jobs.length;
      var allDone;
      var donePromise = new Promise(function (res) { allDone = res; });
      function jobSettled() { if (--pending <= 0) allDone(); }
      jobs.forEach(function (job) {
        var img = new Image();
        img.onload = function () {
          job.tex.image = img;
          job.tex.needsUpdate = true;
          job.mats.forEach(function (m) { m.needsUpdate = true; });
          jobSettled();
        };
        img.onerror = function () {
          jobSettled();
          job.created.forEach(function (c) {
            c.props.forEach(function (p) { if (c.mat[p] === job.tex) c.mat[p] = null; });
            c.mat.needsUpdate = true;
          });
          if (!failed) { failed = true; setStatus("テクスチャの読み込みに失敗しました。モデルは単色で表示されています。"); }
        };
        try { img.src = bytesToDataUrl(job.data.bytes, job.data.mime); }
        catch (e) { img.onerror(); }
      });
      return donePromise;
    }
    function repairTextures(root, buf, parser) {
      var info = parseGlb(buf);
      if (!info || !info.bin || !info.json.images || !info.json.images.length) return Promise.resolve();
      var json = info.json, bin = info.bin;
      var imageForTexture = (json.textures || []).map(function (t) {
        var webp = t.extensions && t.extensions.EXT_texture_webp ? t.extensions.EXT_texture_webp.source : null;
        if (webp != null) return webp;
        return t.source != null ? t.source : null;
      });
      function imageBytes(idx) {
        var def = json.images[idx];
        if (!def || def.bufferView == null) return null;
        var bv = (json.bufferViews || [])[def.bufferView];
        if (!bv) return null;
        var start = bv.byteOffset || 0;
        return { bytes: bin.subarray(start, start + bv.byteLength), mime: def.mimeType || "image/png" };
      }
      var mats = [];
      root.traverse(function (o) {
        if (!o.isMesh || !o.material || o.userData.overlay) return;
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (m) { if (mats.indexOf(m) < 0) mats.push(m); });
      });
      var matIndex = new Map();
      mats.forEach(function (m) {
        var a = parser && parser.associations ? parser.associations.get(m) : null;
        if (a && typeof a.materials === "number") matIndex.set(m, a.materials);
      });
      if (matIndex.size === 0) { return repairTexturesPositional(root, imageForTexture, imageBytes); }
      var jobs = [], jobByTex = new Map(), createdByTexIndex = new Map();
      function queueJob(tex, data, mat, createdProps) {
        var job = jobByTex.get(tex.uuid);
        if (!job) { job = { tex: tex, data: data, created: [], mats: new Set() }; jobByTex.set(tex.uuid, job); jobs.push(job); }
        job.mats.add(mat);
        if (createdProps) job.created.push({ mat: mat, props: createdProps });
      }
      var WRAPPINGS = { 33071: THREE.ClampToEdgeWrapping, 33648: THREE.MirroredRepeatWrapping, 10497: THREE.RepeatWrapping };
      matIndex.forEach(function (mi, mat) {
        var md = (json.materials || [])[mi];
        if (!md) return;
        var pbr = md.pbrMetallicRoughness || {};
        var slots = [
          { props: ["map"], ref: pbr.baseColorTexture, srgb: true },
          { props: ["metalnessMap", "roughnessMap"], ref: pbr.metallicRoughnessTexture, srgb: false },
          { props: ["normalMap"], ref: md.normalTexture, srgb: false },
          { props: ["aoMap"], ref: md.occlusionTexture, srgb: false },
          { props: ["emissiveMap"], ref: md.emissiveTexture, srgb: true }
        ];
        slots.forEach(function (slot) {
          if (!slot.ref) return;
          var src = imageForTexture[slot.ref.index];
          if (src == null) return;
          var data = imageBytes(src);
          if (!data) return;
          var present = slot.props.filter(function (p) { return p in mat; });
          if (!present.length) return;
          var existing = null;
          slot.props.forEach(function (p) { if (!existing && mat[p] && mat[p].isTexture) existing = mat[p]; });
          if (existing) {
            present.forEach(function (p) { if (mat[p] == null) mat[p] = existing; });
            if (!textureImageBroken(existing)) return;
            queueJob(existing, data, mat, null);
            return;
          }
          var nt = createdByTexIndex.get(slot.ref.index);
          if (!nt) {
            nt = new THREE.Texture();
            nt.flipY = false;
            if ("colorSpace" in nt) nt.colorSpace = slot.srgb ? THREE.SRGBColorSpace : (THREE.NoColorSpace || "");
            else if (THREE.sRGBEncoding) nt.encoding = slot.srgb ? THREE.sRGBEncoding : THREE.LinearEncoding;
            var samplerIdx = (json.textures || [])[slot.ref.index] ? json.textures[slot.ref.index].sampler : null;
            var sampler = samplerIdx != null ? (json.samplers || [])[samplerIdx] : null;
            nt.wrapS = WRAPPINGS[sampler && sampler.wrapS != null ? sampler.wrapS : 10497] || THREE.RepeatWrapping;
            nt.wrapT = WRAPPINGS[sampler && sampler.wrapT != null ? sampler.wrapT : 10497] || THREE.RepeatWrapping;
            if (slot.ref.texCoord) nt.channel = slot.ref.texCoord;
            createdByTexIndex.set(slot.ref.index, nt);
            queueJob(nt, data, mat, present);
          } else queueJob(nt, data, mat, present);
          present.forEach(function (p) { mat[p] = nt; });
          mat.needsUpdate = true;
        });
      });
      return decodeTextureJobs(jobs);
    }
    function repairTexturesPositional(root, imageForTexture, imageBytes) {
      var broken = [], seen = {};
      root.traverse(function (o) {
        if (!o.isMesh || !o.material || o.userData.overlay) return;
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (m) {
          Object.keys(m).forEach(function (k) {
            var t = m[k];
            if (t && t.isTexture && !seen[t.uuid]) {
              seen[t.uuid] = true;
              if (textureImageBroken(t)) broken.push(t);
            }
          });
        });
      });
      if (!broken.length || broken.length !== imageForTexture.length) return Promise.resolve();
      var jobs = [];
      broken.forEach(function (t, i) {
        var src = imageForTexture[i];
        var data = src != null ? imageBytes(src) : null;
        if (data) jobs.push({ tex: t, data: data, created: [], mats: new Set() });
      });
      return decodeTextureJobs(jobs);
    }

    /* Frame-mode overlay for one mesh: a LineSegments over the mesh's
       unique edges, sharing the mesh's position attribute so the
       per-frame baking that rewrites that attribute moves the lines
       with the surface. Topology never changes after load, so the
       edge index is built once here. */
    function buildEdgeLines(geometry) {
      var posAttr = geometry.getAttribute("position");
      var count = posAttr ? posAttr.count : 0;
      var index = geometry.getIndex();
      var triCount = index ? index.count / 3 : count / 3;
      var seen = new Set(), pairs = [];
      function edge(a, b) {
        if (a === b) return;
        var lo = Math.min(a, b), hi = Math.max(a, b), key = lo * count + hi;
        if (seen.has(key)) return;
        seen.add(key);
        pairs.push(lo, hi);
      }
      for (var t = 0; t < triCount; t++) {
        var a = index ? index.getX(t * 3) : t * 3;
        var b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
        var c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
        edge(a, b); edge(b, c); edge(c, a);
      }
      var geo = new THREE.BufferGeometry();
      if (posAttr) geo.setAttribute("position", posAttr);
      geo.setIndex(pairs);
      var lines = new THREE.LineSegments(geo, wireMat);
      lines.userData.overlay = true;
      lines.raycast = function () {};
      lines.visible = false;
      lines.frustumCulled = false;
      return lines;
    }

    function showGlb(glbBytes, fitCamera) {
      return new Promise(function (resolve, reject) {
        var ab = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength);
        loader.parse(ab, "", function (gltf) {
          clearModel();
          S.displaySession = null;   /* the new group is unclaimed until its owner says so */
          var group = gltf.scene;
          S.group = group;
          S.patchTargets = [];
          S.frameTargets = [];
          disposeClayCache();
          var seenPosAttrs = new Set();
          group.traverse(function (o) {
            if (!o.isMesh || o.userData.overlay) return;
            o.castShadow = true;
            o.frustumCulled = false;
            /* The original app has no image-based environment — its
               only ambient is a flat uniform irradiance (see
               applyModeLighting). The RoomEnvironment IBL at full
               strength acted as a second, directional fill and
               flattened the shading, so cap its contribution on the
               model's own materials. (Clay variants set their own
               envMapIntensity; the wireframe/hide materials are
               unlit.) */
            (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (m) {
              if (m && "envMapIntensity" in m) m.envMapIntensity = S.title === "ngb" ? 0.10 : 0.25;
              /* NINJA GAIDEN Black only (see applyModeLighting):
                 every title bakes roughness 1.0 (fully matte),
                 but the original game's leather and metal answer
                 light with tight glossy speculars, so this
                 title's materials are overridden to 0.55 at
                 display time. Display-only, like the IBL cap
                 above — the baked GLB and the cache are
                 untouched, and clay variants set their own
                 roughness. */
              if (m && S.title === "ngb" && "roughness" in m) m.roughness = 0.55;
            });
            var overlay = buildEdgeLines(o.geometry);
            o.add(overlay);
            var posAttr = o.geometry.getAttribute("position");
            S.patchTargets.push({
              mesh: o,
              pos: posAttr,
              nor: o.geometry.getAttribute("normal"),
              orig: o.material,
              overlay: overlay
            });
            /* Frame patching works per draw, but GLTFLoader splits one
               glTF mesh into one THREE.Mesh per primitive; the primitives
               of a mesh share the same position/normal BufferAttributes.
               Collect one target per attribute (i.e. per draw), in draw
               order. Each target also records the draw's object id —
               parsed from the glTF node name ("…_obj_<id>"), which a
               multi-primitive mesh carries on its parent group — so
               renderFrame can pair baked parts to targets by identity
               (object id + vertex count), not by list position/count. */
            if (posAttr && !seenPosAttrs.has(posAttr)) {
              seenPosAttrs.add(posAttr);
              var oid = null, holder = o;
              while (holder) {
                var m = /_obj_(\d+)$/.exec(holder.name || "");
                if (m) { oid = Number(m[1]); break; }
                holder = holder.parent;
              }
              S.frameTargets.push({ pos: posAttr, nor: o.geometry.getAttribute("normal"), oid: oid, count: posAttr.count });
            }
          });
          scene.add(group);
          repairTextures(group, ab, gltf.parser);
          applyModelMode();
          var box = modelBox(group);
          placeFloor(box);
          if (fitCamera) frameCamera(box, group);
          resolve();
        }, reject);
      });
    }
    "use strict";
    /* ================= BlinkTimeline (Kotlin port) ================= */
    function BlinkTimeline(scripts) {
      function rnd() { return Math.floor(Math.random() * 32768); }
      function waitTicks() { return 60 + Math.floor(rnd() * 540 / 32767); }
      var nextStart = waitTicks() - 1, start = 0, current = null, lastMs = null, elapsed = 0;
      return {
        weightAt: function (nowMs) {
          if (lastMs !== null) elapsed += Math.max(0, nowMs - lastMs);
          lastMs = nowMs;
          var tick = Math.floor(elapsed * 60 / 1000);
          while (tick >= nextStart) {
            start = nextStart;
            var wait = waitTicks();
            current = scripts[rnd() % scripts.length];
            nextStart = start + current.activeTicks + wait;
          }
          if (!current) return 0;
          var offset = tick - start;
          return offset < current.weights.length ? current.weights[offset] : 0;
        },
        suspend: function () { lastMs = null; }
      };
    }

    /* ================= DOAX session ================= */
    /* Build the real session behind a cached view, once, from the
       entry's stored finished bytes (never the ISO). Runs only when an
       interaction actually needs the session (playback, seek, motion
       change); opening from cache never reaches this. */
    function ensureSession() {
      if (S.session || !S.pendingRestore) return;
      var restore = S.pendingRestore;
      S.pendingRestore = null;
      restore();
    }
    /* Show a cache hit: the stored converted GLB goes straight to the
       viewer. No session is built and no conversion runs. */
    function adoptCachedDoax(entry) {
      S.session = null;
      S.sessionChar = entry.char;
      S.catalog = entry.catalog || [];
      S.bakedPose = { slot: entry.slot, tick: entry.tick };
      S.blink = null;
      S.pendingRestore = function () {
        /* Same guard as the fighting restore below: a throw here
           escapes the caller's event handler (setPlaying / seek /
           chip), and with no catch the failure is invisible — the
           control just looks dead and nothing reaches the error log.
           Log it and say so on the status line instead. */
        try {
          adoptSession([entry.exe, entry.char, entry.assets]);
          S.displaySession = S.session;   /* the shown GLB is this entry's own bake */
        }
        catch (e) { logError("キャッシュからの復元", e); setStatus("キャッシュからセッションを復元できませんでした: " + errMsg(e)); }
      };
      settings.lastOutfit["doax:" + S.charKey] = entry.char.outfit_id;
      saveSettings();
      S.lastFrame = -1;
      S.lastBlink = -1;
    }
    /* ein06 texture diagnostic on a CACHED open (2026-12-25,
       user-approved): a cache hit builds no session and runs
       no bake, so the bakeFrame report in pipeline.js never
       fires for it. The cache entry still carries the finished
       model bytes, so the same texture set (ein06 obj 4,
       tex21–tex40) is sent from those bytes here instead —
       once per entry object; the server upserts per texture,
       so a later re-send would only replace identical images.
       ein06 ONLY, fire-and-forget: reporting must never break
       a cached open. Display is untouched. */
    var ein06TexSentEntries = typeof WeakSet !== "undefined" ? new WeakSet() : null;
    function sendEin06TexturesForCachedEntry(entry) {
      try {
        if (!entry || entry.kind !== "fight2" || !entry.model) return;
        var stem = entry.stem || (entry.charRecord && entry.charRecord.stem) || "";
        if (String(stem).toLowerCase() !== "ein06") return;
        if (ein06TexSentEntries) {
          if (ein06TexSentEntries.has(entry)) return;
          ein06TexSentEntries.add(entry);
        }
        if (P && P.sendEin06Obj4Textures) P.sendEin06Obj4Textures(entry.model, stem);
      } catch (ignore) { /* reporting must never break the viewer */ }
    }
    /* ein00 texture diagnostic on a CACHED open (2026-12-25,
       user-asked): the same arrangement as the ein06 hook
       above — a cache hit runs no bake, so the bakeFrame
       report in pipeline.js never fires for it, and the cache
       entry's stored model bytes carry the whole texture set
       (ALL of ein00's textures — see extractEin00AllTextures
       in pipeline.js) instead. Once per entry object; the
       server upserts per texture, so a later re-send would
       only replace identical images. ein00 ONLY,
       fire-and-forget: reporting must never break a cached
       open. Display is untouched, and fightCacheKey is NOT
       bumped for this: the fresh-bake path fires on a cache
       miss and this hook covers cache hits, so every open of
       ein00 reports. */
    var ein00TexSentEntries = typeof WeakSet !== "undefined" ? new WeakSet() : null;
    function sendEin00TexturesForCachedEntry(entry) {
      try {
        if (!entry || entry.kind !== "fight2" || !entry.model) return;
        var stem = entry.stem || (entry.charRecord && entry.charRecord.stem) || "";
        if (String(stem).toLowerCase() !== "ein00") return;
        if (ein00TexSentEntries) {
          if (ein00TexSentEntries.has(entry)) return;
          ein00TexSentEntries.add(entry);
        }
        if (P && P.sendEin00AllTextures) P.sendEin00AllTextures(entry.model, stem);
      } catch (ignore) { /* reporting must never break the viewer */ }
    }
    function adoptCachedFighting(entry) {
      sendEin06TexturesForCachedEntry(entry);
      sendEin00TexturesForCachedEntry(entry);
      S.session = null;
      S.sessionChar = entry.charRecord;
      S.catalog = entry.catalog || [];
      S.bakedPose = { slot: entry.slot, tick: entry.tick };
      S.blink = null;
      S.pendingRestore = function () {
        try {
          adoptFightingSession(entry.kind === "ngb1" ? P.NgbSession.fromCacheData(entry)
            : P.FightingSession.fromCacheData(entry));
          S.displaySession = S.session;   /* the shown GLB is this entry's own bake */
        }
        catch (e) { logError("キャッシュからの復元", e); setStatus("キャッシュからセッションを復元できませんでした: " + errMsg(e)); }
      };
      settings.lastOutfit[S.title + ":" + S.charKey] = entry.charRecord.outfit_id;
      recordHairSelection();
      saveSettings();
      S.lastFrame = -1;
      S.lastBlink = -1;
    }
    function showCachedView(entry, fitCamera) {
      return showGlb(entry.glb, fitCamera).then(function () {
        S.lastFrame = -1;
        updateSeekUI();
        updateControlStates();
      });
    }
    /* True when the GLB on screen is a cache entry's stored bake and
       that bake is exactly the pose (slot, tick): showing that pose
       then needs no session restore and no re-bake at all. Entries
       written before slot/tick were recorded carry undefined fields
       and simply never match. */
    function bakedPoseMatches(slot, tick) {
      return !!S.bakedPose && S.bakedPose.slot === slot && S.bakedPose.tick === tick;
    }
    /* Show a cache hit on a costume switch, keeping the pose from
       before the switch (speedup, 2026-12-08 — the previous build
       restored the session and re-baked a whole GLB through
       buildView on every cached switch, which is what made cached
       switches slow):
       A) the kept pose IS the pose baked into the target entry —
          show the stored GLB as-is; the session stays unrestored
          until something actually needs it (playback, seek, a pose
          change), exactly like a cached character open.
       B) otherwise show the stored GLB and patch the kept pose
          into it from the lazily restored session in the same
          turn, before the browser can paint, so the entry's baked
          pose never appears, not even for a frame. The conversion
          still comes from the cache (no ISO re-read, no model
          rebuild, no GLB re-bake); only the one frame's vertex
          patch runs — the same cost as a seek.
       While playback is running the session is needed for the next
       frames anyway, so B runs then regardless of the match.
       Neither path touches the camera or the playback state; the
       caller has already restored playlist / tick / playing. */
    function showCachedWithKeptPose(entry) {
      var clip = curClip();
      var frame = Math.floor(S.tick);
      if (!S.playing && clip && bakedPoseMatches(clip.slot, frame)) {
        return showCachedView(entry, false);
      }
      return showGlb(entry.glb, false).then(function () {
        S.lastFrame = -1;
        ensureSession();
        renderFrame();
        updateSeekUI();
        updateControlStates();
      });
    }
    /* S.playlist holds indexes into S.catalog. When a session
       adoption replaces the catalog — a cached view's STORED
       catalog giving way to the session's rebuilt real one — an
       index taken from the old catalog names a DIFFERENT motion
       in the new one whenever the two catalogs differ in
       composition, and every restore path sets the playlist from
       the catalog in force BEFORE the lazy session restore swaps
       it. That is exactly how a registered pose lost its slot
       while keeping its tick (user's report, 2026-12-09: Kasumi's
       registered 207/380 opened as 061-380 — the stored catalog
       held 207 at the index the real catalog gives to 61, the
       restore set playlist=[that index] and tick=380, the session
       restore then swapped catalogs, and the index landed on 61,
       whose 529 frames silently absorbed tick 380; the closet
       was immune because it carries {slot, tick}, never an
       index). Remap the playlist by SLOT across the replacement,
       so an index always keeps naming the motion it was taken
       for; entries whose slot is absent from the new catalog
       drop out, clipPos is clamped into range, and the tick is
       clamped to the remapped clip's length. */
    function remapPlaylistAfterCatalogSwap(oldCatalog) {
      if (!oldCatalog || !oldCatalog.length || !S.playlist || !S.playlist.length) return;
      var remapped = [];
      S.playlist.forEach(function (pi) {
        var e = oldCatalog[pi];
        if (!e) return;
        var ni = catalogIndexOf(e.slot);
        if (ni >= 0) remapped.push(ni);
      });
      if (!remapped.length) return;
      S.playlist = remapped;
      if (S.clipPos >= remapped.length) S.clipPos = remapped.length - 1;
      var clip = curClip();
      if (clip && S.tick > clip.frames - 1) S.tick = Math.max(0, clip.frames - 1);
    }
    function adoptSession(res) {
      var prevCatalog = S.catalog;
      S.pendingRestore = null;
      S.bakedPose = null;
      S.session = new P.DoaxSession(res[0], res[1], res[2]);
      S.sessionChar = res[1];
      var cat = S.session.catalog;
      S.catalog = Object.keys(cat).map(function (k) { return { slot: Number(k), frames: cat[k] }; })
        .sort(function (a, b) { return a.slot - b.slot; });
      remapPlaylistAfterCatalogSwap(prevCatalog);
      S.blink = S.session.blinks && S.session.blinks.length ? new BlinkTimeline(S.session.blinks) : null;
      settings.lastOutfit["doax:" + S.charKey] = S.sessionChar.outfit_id;
      saveSettings();
      S.lastFrame = -1;
      S.lastBlink = -1;
    }
    function catalogIndexOf(slot) {
      for (var i = 0; i < S.catalog.length; i++) if (S.catalog[i].slot === slot) return i;
      return -1;
    }
    function playlistFrom(index) {
      if (S.cont) {
        /* Continuous playback always loops: when the playlist's
           last motion finishes, advancePlayback wraps to the
           playlist head and keeps playing. The playlist is
           therefore the full cycle scope, rotated to start at the
           selected motion. Favorite filter ON: the full favorite
           list in catalog order, rotated to start at the selected
           motion, so the cycle circulates within the favorites
           only. (The selected motion itself need not be a
           favorite — the filter may have been switched on while it
           was current — in which case the selected motion still
           heads the list, ahead of the favorites: every caller
           displays playlist[clipPos] as the selected motion and
           sets the frame position for THAT motion, so a list
           headed by a different motion made the registered-pose
           and saved-state restores show the head favorite at the
           selected motion's frame position instead of the
           selected pose — or fail the bake outright ("Frame
           outside clip") when that position exceeded the head
           favorite's length, leaving the cached bake on screen.
           That was the main viewer never showing Kasumi's
           registered initial pose while the closet — which
           builds no playlist — showed it, on every open and
           regardless of the converted cache (user's report,
           2026-12-09; the same mismatch logged "Frame outside
           clip" for Hitomi on 2026-12-08). With no favorites at
           all the list falls back to the selected motion alone.)
           Filter OFF: the full catalog in catalog order, rotated
           the same way, so the cycle circulates within every
           motion and wraps from the catalog's last motion back
           through its first. */
        if (favFilterOn("motion")) {
          var favs = favSet(settings.favMotion, S.title + ":" + S.charKey);
          var favIdx = [];
          for (var fi = 0; fi < S.catalog.length; fi++) {
            if (favs["p:" + S.catalog[fi].slot]) favIdx.push(fi);
          }
          if (!favIdx.length) return [index];
          var pos = favIdx.indexOf(index);
          if (pos < 0) return [index].concat(favIdx);
          return favIdx.slice(pos).concat(favIdx.slice(0, pos));
        }
        if (!S.catalog.length) return [index];
        var start = index;
        if (start < 0 || start >= S.catalog.length) start = 0;
        var list = [];
        for (var i = 0; i < S.catalog.length; i++) list.push((start + i) % S.catalog.length);
        return list;
      }
      return [index];
    }
    function buildView(fitCamera) {
      ensureSession();
      var clip = curClip();
      if (!clip || !S.session) return Promise.resolve();
      var frame = Math.floor(S.tick);
      var bw = S.blink ? S.blink.weightAt(performance.now()) : 0;
      return Promise.resolve().then(function () {
        return S.session.bakeFrame(clip.slot, frame, bw);
      }).then(function (glb) {
        /* A fresh load's first converted frame becomes the cache
           entry's display GLB, so the next open shows it directly. */
        if (S.cacheWrite) {
          var w = S.cacheWrite;
          S.cacheWrite = null;
          w.entry.glb = glb;
          w.entry.catalog = S.catalog;
          w.entry.slot = clip.slot;
          w.entry.tick = frame;
          cachePut(w.key, w.entry);
          if (w.resolvedKey && w.resolvedKey !== w.key) cachePut(w.resolvedKey, w.entry);
        }
        return showGlb(glb, fitCamera);
      }).then(function () {
        /* The displayed GLB was baked from the current session just
           above: only now may renderFrame patch it with this session's
           frames. Until this point the previous character's model was
           still on screen while S.session had already been replaced,
           and the render loop paired the new session's parts against
           the old model's targets — count-mismatch errors, and silent
           vertex writes into the wrong character wherever the pairing
           keys happened to collide. */
        S.displaySession = S.session;
        S.bakedPose = null;
        S.lastFrame = -1;
        renderFrame();
        updateSeekUI();
        updateControlStates();
      });
    }
    function handleIsoLoadFailure(e, prefix) {
      S.pendingState = null;   /* a failed load abandons any pending state restore */
      logError(prefix.replace(/に失敗しました: $/, ""), e);
      var entry = S.discs[S.title];
      if (entry && entry.disc && entry.disc.stale) delete S.discs[S.title];
      setStatus(prefix + isoErrorText(e));
    }
    function loadDoaxCharacter(key, outfitId) {
      if (!S.discs.doax || S.busy) return;
      S.busy = true;
      S.playing = false;
      setLoading("キャラクターを読み込んでいます", null);
      fetchDoaxCharacter(key, outfitId).then(function (out) {
        if (out.cached) {
          adoptCachedDoax(out.cached);
          var cidx = catalogIndexOf(out.cached.slot);
          if (cidx < 0) cidx = 0;
          S.playlist = [cidx];
          S.clipPos = 0;
          /* The entry's baked tick belongs to its baked slot:
             when that slot is not in the entry's own stored
             catalog the entry is internally inconsistent, so
             open at frame 0 instead of transplanting the tick
             onto a different motion. (The restore steps below
             re-pose at the registered / saved pose whenever one
             exists, resolving against the rebuilt catalog.) */
          var entryClipD = S.catalog[cidx];
          S.tick = entryClipD && entryClipD.slot === out.cached.slot
            ? Math.min(out.cached.tick, entryClipD.frames - 1) : 0;
          var hadStateD = !!S.pendingState;
          return showCachedView(out.cached, true).then(function () {
            setStatus(charLabel() + "（" + S.sessionChar.title + "）を表示しています。\nキャッシュから開きました。");
            finishStateRestore();
            /* With a saved title state, finishStateRestore already
               applied the registered default; without one, the
               cached GLB still shows its baked pose, so re-pose
               here. */
            if (!hadStateD) applyRegisteredPoseToView();
          });
        }
        adoptSession(out.res);
        var rc = window.DOAX_ROSTER[key];
        var rpD = registeredPose();
        var idx = rpD ? rpD.index : catalogIndexOf(rc.slot);
        if (idx < 0) idx = 0;
        S.playlist = [idx];
        S.clipPos = 0;
        S.tick = rpD ? rpD.tick : Math.min(rc.tick, S.catalog[idx].frames - 1);
        return buildView(true).then(function () {
          var note = (CLOTH_OUTFITS[S.sessionChar.outfit_id] && !(S.session && S.session.cloth)) ? "\nこの衣装の布の揺れは未対応です。" : "";
          if (out.fromCache) note += "\nキャッシュから開きました。";
          setStatus(charLabel() + "（" + S.sessionChar.title + "）を表示しています。" + note);
          finishStateRestore();
        });
      }).catch(function (e) {
        handleIsoLoadFailure(e, "キャラクターの読み込みに失敗しました: ");
      }).then(function () {
        S.busy = false;
        setLoading(null);
        updateControlStates();
        if (S.openOutfitAfterLoad) {
          S.openOutfitAfterLoad = false;
          if (S.sessionChar) openOutfitDialog();
        }
      });
    }
    /* ================= fighting sessions (DOA2U / DOA3) ================= */
    function adoptFightingSession(session) {
      var prevCatalog = S.catalog;
      S.pendingRestore = null;
      S.bakedPose = null;
      S.session = session;
      S.sessionChar = session.charRecord;
      var cat = session.catalog;
      /* DOA3 personal motions carry their horizontal root travel
         (meters) from the catalog build, so the motion picker can
         mark the ones that actually travel; other entries simply
         have no travel field. The value rides along in the catalog
         stored with the cache entry, so a cached view shows the
         same marks without building a session. */
      var travel = session.clips && session.clips.rootTravel ? session.clips.rootTravel : null;
      S.catalog = Object.keys(cat).map(function (k) {
        var entry = { slot: Number(k), frames: cat[k] };
        if (travel && typeof travel[k] === "number") entry.travel = travel[k];
        return entry;
      }).sort(function (a, b) { return a.slot - b.slot; });
      remapPlaylistAfterCatalogSwap(prevCatalog);
      /* Fighting sessions carry idle blink scripts when the
         costume's eyelid shapes bound (see pipeline
         attachFightingSecondary): DOA2U all fighters, DOA3 all
         fighters — Zack's costumes carry no eyelid data in
         either title and stay blink-less. */
      S.blink = session.blinks && session.blinks.length ? new BlinkTimeline(session.blinks) : null;
      settings.lastOutfit[S.title + ":" + S.charKey] = S.sessionChar.outfit_id;
      recordHairSelection();
      saveSettings();
      S.lastFrame = -1;
      S.lastBlink = -1;
    }
    function loadFightingCharacter(name, outfitId) {
      var entry = S.discs[S.title];
      var fighter = fighterKeyOf(name);
      if (!entry || !fighter || S.busy) return;
      S.busy = true;
      S.playing = false;
      setLoading("キャラクターを読み込んでいます", null);
      /* The requested outfit id comes from stored state (last outfit /
         saved title view). If it names an entry the character's
         classification cannot display — e.g. a raw number saved by an
         older picker before the costume / hair separation — the load
         must not fail outright and leave the character unloadable:
         retry once with no outfit specified (the loader's standard
         outfit), as the original app falls back when a selection
         cannot be opened. The adopt path then rewrites the stored
         outfit to the one actually loaded, so the bad id does not
         survive. Other errors keep the normal failure handling. */
      var healed = false;
      var request = fetchSessionForTitle(S.title, fighter, outfitId);
      if (outfitId !== undefined && outfitId !== null && outfitId >= 0) {
        request = request.catch(function (e) {
          if (errMsg(e) !== "この衣装はまだ表示できません。") throw e;
          healed = true;
          return fetchSessionForTitle(S.title, fighter, undefined);
        });
      }
      request.then(function (out) {
        var healNote = healed ? "\n保存されていた衣装はこのキャラクターでは表示できないため、標準の衣装を表示しています。" : "";
        if (out.cached) {
          adoptCachedFighting(out.cached);
          var cidx = catalogIndexOf(out.cached.slot);
          if (cidx < 0) cidx = 0;
          S.playlist = [cidx];
          S.clipPos = 0;
          /* Same tick-transplant guard as the DOAX cached
             branch: the entry's baked tick is applied only to
             its own baked slot. */
          var entryClipF = S.catalog[cidx];
          S.tick = entryClipF && entryClipF.slot === out.cached.slot
            ? Math.min(out.cached.tick, entryClipF.frames - 1) : 0;
          var hadStateF = !!S.pendingState;
          return showCachedView(out.cached, true).then(function () {
            setStatus(charLabel() + "（" + S.sessionChar.title + "）を表示しています。\nキャッシュから開きました。" + healNote);
            finishStateRestore();
            if (!hadStateF) applyRegisteredPoseToView();
          });
        }
        adoptFightingSession(out.session);
        var rpF = registeredPose();
        S.playlist = [rpF ? rpF.index : 0];
        S.clipPos = 0;
        S.tick = rpF ? rpF.tick : 0;
        return buildView(true).then(function () {
          setStatus(charLabel() + "（" + S.sessionChar.title + "）を表示しています。" + (out.fromCache ? "\nキャッシュから開きました。" : "") + healNote);
          finishStateRestore();
        });
      }).catch(function (e) {
        handleIsoLoadFailure(e, "キャラクターの読み込みに失敗しました: ");
      }).then(function () {
        S.busy = false;
        setLoading(null);
        updateControlStates();
        if (S.openOutfitAfterLoad) {
          S.openOutfitAfterLoad = false;
          if (S.sessionChar) openOutfitDialog();
        }
      });
    }
    /* Prev / next outfit in the rail: step through the same list
       the outfit dialog shows, in its order. For grouped fighting
       costumes the step is per costume group and resolves through
       the dialog's own preferred-style rule (keep the current hair
       style when the target costume offers it, else its first
       style); otherwise the step follows the flat outfits list.
       Returns the combined outfit id to load, or null at either
       end of the list — the rail buttons disable there. */
    function outfitNavTarget(dir) {
      if (!S.sessionChar) return null;
      /* Favorite filter ON: the steppers move within the favorite
         costumes only — the next / previous favorite in the
         dialog list's order, skipping everything else, and null
         (button disabled) at the favorites' ends. The current
         costume need not itself be a favorite: the step lands on
         the nearest favorite in that direction. Filter OFF: the
         adjacent entry, as before. Favorite keys match the
         pickers': "g<num>" per costume group, "w<id>" per flat
         outfit. */
      var favs = favFilterOn("costume") ? favSet(settings.favCostume, S.title + ":" + S.charKey) : null;
      if (S.title !== "doax" && S.sessionChar.hairGroups && S.sessionChar.hairGroups.length) {
        var groups = S.sessionChar.hairGroups;
        var cur = hairGroupOf(S.sessionChar, S.sessionChar.outfit_id);
        if (!cur) return null;
        var next = null;
        if (favs) {
          var gi = groups.indexOf(cur) + dir;
          while (gi >= 0 && gi < groups.length) {
            if (favs["g" + groups[gi][0]]) { next = groups[gi]; break; }
            gi += dir;
          }
        } else {
          next = groups[groups.indexOf(cur) + dir] || null;
        }
        if (!next) return null;
        var style = hairStyleOf(S.sessionChar, S.sessionChar.outfit_id);
        if (style) {
          for (var j = 0; j < next[1].length; j++) if (next[1][j][1] === style[1]) return next[1][j][0];
        }
        return next[1][0][0];
      }
      var outfits = S.sessionChar.outfits || [];
      for (var i = 0; i < outfits.length; i++) {
        if (outfits[i][0] === S.sessionChar.outfit_id) {
          if (favs) {
            var oi = i + dir;
            while (oi >= 0 && oi < outfits.length) {
              if (favs["w" + outfits[oi][0]]) return outfits[oi][0];
              oi += dir;
            }
            return null;
          }
          var pair = outfits[i + dir];
          return pair ? pair[0] : null;
        }
      }
      return null;
    }
    function stepOutfit(dir) {
      var id = outfitNavTarget(dir);
      if (id !== null && id !== undefined) changeOutfit(id);
    }
    function changeOutfit(id) {
      if (!S.sessionChar || id === S.sessionChar.outfit_id || S.busy) return;
      if (S.title !== "doax") {
        var entryF = S.discs[S.title];
        if (!entryF) { setStatus("ISOが未登録です。「タイトル」から" + TITLES[S.title].label + "のISOを選んでください。"); return; }
        var slotF = curClip() ? curClip().slot : null;
        var tickF = S.tick, playingF = S.playing;
        S.busy = true;
        setLoading("衣装を読み込んでいます", null);
        fetchSessionForTitle(S.title, fighterKeyOf(S.charKey), id).then(function (out) {
          if (out.cached) {
            adoptCachedFighting(out.cached);
            /* Cache hit on a costume switch: keep the pose from
               before the switch, NOT the pose baked into this
               costume's cache entry (that bake froze whatever pose
               was current when the entry was written).
               showCachedWithKeptPose shows the entry's stored GLB
               and puts the kept pose on it without re-baking: when
               the kept pose is the baked pose it shows as-is with
               no session restore at all, and otherwise the kept
               pose is patched in before the first paint, so the
               baked pose never appears, not even for a frame.
               Neither the camera nor the playback state changes. */
            var kidxF = slotF !== null ? catalogIndexOf(slotF) : 0;
            if (kidxF < 0 && slotF !== null && S.pendingRestore) {
              /* Resolve the kept motion against the target
                 entry's real catalog, rebuilt from its stored
                 bytes — not only its stored catalog (see
                 finishStateRestore). */
              ensureSession();
              kidxF = catalogIndexOf(slotF);
            }
            var keptKnownF = kidxF >= 0;
            if (kidxF < 0) kidxF = 0;
            S.playlist = playlistFrom(kidxF);
            S.clipPos = 0;
            /* A kept tick whose motion cannot be resolved is
               never transplanted onto a different motion. */
            S.tick = keptKnownF && S.catalog[kidxF] ? Math.min(tickF, S.catalog[kidxF].frames - 1) : 0;
            S.playing = playingF;
            return showCachedWithKeptPose(out.cached).then(function () {
              if (!S.session && !S.pendingRestore) return;   /* restore failed; its own error status stands */
              setStatus(charLabel() + "（" + S.sessionChar.title + "）を表示しています。\nキャッシュから開きました。");
            });
          }
          adoptFightingSession(out.session);
          var idx = slotF !== null ? catalogIndexOf(slotF) : 0;
          if (idx < 0) idx = 0;
          S.playlist = playlistFrom(idx);
          S.clipPos = 0;
          S.tick = Math.min(tickF, S.catalog[idx].frames - 1);
          S.playing = playingF;
          return buildView(false).then(function () {
            setStatus(charLabel() + "（" + S.sessionChar.title + "）を表示しています。" + (out.fromCache ? "\nキャッシュから開きました。" : ""));
          });
        }).catch(function (e) {
          handleIsoLoadFailure(e, "衣装の読み込みに失敗しました: ");
        }).then(function () {
          S.busy = false;
          setLoading(null);
          updateControlStates();
        });
        return;
      }
      if (!S.discs.doax) { setStatus("ISOが未登録です。「タイトル」からDOAXのISOを選んでください。"); return; }
      var slot = curClip() ? curClip().slot : null;
      var tickKeep = S.tick, wasPlaying = S.playing;
      S.busy = true;
      setLoading("衣装を読み込んでいます", null);
      fetchDoaxCharacter(S.charKey, id).then(function (out) {
        if (out.cached) {
          adoptCachedDoax(out.cached);
          /* Cache hit on a costume switch: keep the pose from
             before the switch, NOT the pose baked into this
             costume's cache entry (that bake froze whatever pose
             was current when the entry was written).
             showCachedWithKeptPose shows the entry's stored GLB
             and puts the kept pose on it without re-baking: when
             the kept pose is the baked pose it shows as-is with
             no session restore at all, and otherwise the kept
             pose is patched in before the first paint, so the
             baked pose never appears, not even for a frame.
             Neither the camera nor the playback state changes. */
          var kidxD = slot !== null ? catalogIndexOf(slot) : 0;
          if (kidxD < 0 && slot !== null && S.pendingRestore) {
            /* Resolve the kept motion against the target
               entry's real catalog, rebuilt from its stored
               bytes — not only its stored catalog (see
               finishStateRestore). */
            ensureSession();
            kidxD = catalogIndexOf(slot);
          }
          var keptKnownD = kidxD >= 0;
          if (kidxD < 0) kidxD = 0;
          S.playlist = playlistFrom(kidxD);
          S.clipPos = 0;
          /* A kept tick whose motion cannot be resolved is
             never transplanted onto a different motion. */
          S.tick = keptKnownD && S.catalog[kidxD] ? Math.min(tickKeep, S.catalog[kidxD].frames - 1) : 0;
          S.playing = wasPlaying;
          return showCachedWithKeptPose(out.cached).then(function () {
            if (!S.session && !S.pendingRestore) return;   /* restore failed; its own error status stands */
            var note = (S.session && CLOTH_OUTFITS[S.sessionChar.outfit_id] && !S.session.cloth) ? "\nこの衣装の布の揺れは未対応です。" : "";
            setStatus(charLabel() + "（" + S.sessionChar.title + "）を表示しています。" + note + "\nキャッシュから開きました。");
          });
        }
        adoptSession(out.res);
        var idx = slot !== null ? catalogIndexOf(slot) : 0;
        if (idx < 0) idx = 0;
        S.playlist = playlistFrom(idx);
        S.clipPos = 0;
        S.tick = Math.min(tickKeep, S.catalog[idx].frames - 1);
        S.playing = wasPlaying;
        return buildView(false).then(function () {
          var note = (CLOTH_OUTFITS[S.sessionChar.outfit_id] && !(S.session && S.session.cloth)) ? "\nこの衣装の布の揺れは未対応です。" : "";
          if (out.fromCache) note += "\nキャッシュから開きました。";
          setStatus(charLabel() + "（" + S.sessionChar.title + "）を表示しています。" + note);
        });
      }).catch(function (e) {
        handleIsoLoadFailure(e, "衣装の読み込みに失敗しました: ");
      }).then(function () {
        S.busy = false;
        setLoading(null);
        updateControlStates();
      });
    }

    /* ================= per-frame rendering ================= */
    function writeAttr(attr, rows) {
      if (!attr || !rows) return;
      var a = attr.array;
      var n = Math.min(rows.length, attr.count);
      for (var i = 0; i < n; i++) {
        a[i * 3] = rows[i][0];
        a[i * 3 + 1] = rows[i][1];
        a[i * 3 + 2] = rows[i][2];
      }
      attr.needsUpdate = true;
    }
    /* Pair baked parts to display targets by correspondence — the
       draw's object id plus its vertex count — never by list
       position. Returns [part, target, targetIndex] triples, or
       null on a mismatch: a part whose object id exists on the
       display with a different vertex count (or a part carrying no
       id at all). A part whose object is absent from the displayed
       bake entirely (a tick-dependent garment draw the display
       frame was baked without) is skipped, and a target with no
       part keeps its displayed vertices. This is also what keeps DOAX's body and suit apart: their
       object-id spaces are separate, and the pairing runs per
       display target (per BufferAttribute), in bake order, so two
       draws that share an id number land on their own targets. */
    function pairPartsToTargets(parts) {
      var byKey = {}, oidSeen = {};
      S.frameTargets.forEach(function (t, idx) {
        if (t.oid === undefined || t.oid === null) return;
        oidSeen[t.oid] = true;
        var key = t.oid + ":" + t.count;
        (byKey[key] = byKey[key] || []).push(idx);
      });
      var pairs = [];
      for (var pi = 0; pi < parts.length; pi++) {
        var part = parts[pi];
        if (part.obj === undefined || part.obj === null) return null;
        var queue = byKey[part.obj + ":" + part.positions.length];
        if (queue && queue.length) {
          var ti = queue.shift();
          pairs.push([part, S.frameTargets[ti], ti]);
          continue;
        }
        if (oidSeen[part.obj]) return null;
        /* Object not present in the displayed bake at all: skip it. */
      }
      return pairs;
    }
    /* One full frame bake, written
       to the display targets. The pairing is all-or-nothing: the
       full pair list is built before any vertex is written, and a
       mismatch aborts the frame with nothing written. */
    function fullBakeFrame(clip, frame, bw) {
      var parts;
      try {
        parts = S.session.bakeFrame(clip.slot, frame, bw, true);
      } catch (e) {
        if (S.playing) { S.playing = false; updateControlStates(); }
        if (!S.frameErrLogged) { S.frameErrLogged = true; logError("フレームの生成", e); }
        setStatus("フレームの生成に失敗しました: " + errMsg(e));
        S.lastFrame = frame;
        return;
      }
      if (parts) {
        var pairs = pairPartsToTargets(parts);
        if (!pairs) {
          /* Never fail silently, and never write a partial or
             positional guess: a mismatched frame is not applied. */
          if (S.playing) { S.playing = false; updateControlStates(); }
          if (!S.frameErrLogged) {
            S.frameErrLogged = true;
            logError("フレームの生成", new Error("フレームのパーツ数（" + parts.length + "）と表示モデルのパーツ数（" + S.frameTargets.length + "）が一致しません。"));
          }
          setStatus("フレームの生成に失敗しました: パーツ数が一致しません。");
          S.lastFrame = frame;
          return;
        }
        pairs.forEach(function (pr) {
          writeAttr(pr[1].pos, pr[0].positions);
          writeAttr(pr[1].nor, pr[0].normals);
        });
      }
      S.frameErrLogged = false;
      S.lastFrame = frame;
      S.lastBlink = bw;
    }
    function renderFrame() {
      if (!S.session || !S.group) return;
      /* Never patch a display that belongs to another session: while a
         character/outfit load is between adoptSession and buildView's
         showGlb, the previous model is still on screen. Pairing the
         new session's parts against it wrote vertices into the wrong
         character and logged spurious part-count mismatches. */
      if (S.session !== S.displaySession) return;
      var clip = curClip();
      if (!clip) return;
      var frame = Math.floor(S.tick);
      var bw = S.blink ? S.blink.weightAt(performance.now()) : 0;
      if (frame === S.lastFrame && Math.abs(bw - S.lastBlink) < 0.002) return;
      fullBakeFrame(clip, frame, bw);
    }
    /* While コマ送り is on, each motion frame is held this long
       before the next one: slow enough to inspect individual
       frames, unlike normal playback's 60 fps flow. */
    var FRAME_STEP_INTERVAL = 0.2;
    function advancePlayback(dt) {
      if (S.playing) ensureSession();
      var clip = curClip();
      if (!clip) { S.playing = false; updateControlStates(); return; }
      if (S.frameStep) {
        /* Frame-step playback (コマ送り on): advance exactly one
           whole frame per FRAME_STEP_INTERVAL of playing time —
           never a fractional position, never more than one frame
           at a time (dt is clamped to 0.1 s by the render loop, so
           at most one step can fall due per call). End-of-clip
           handling keeps the normal priority exactly: 連続 moves
           to the next motion and wraps from the last motion to
           the playlist head regardless of ループ; otherwise
           ループ wraps to the first frame; otherwise playback
           stops clamped on the last frame. */
        S.frameStepAcc += dt;
        /* The 1e-9 slack absorbs float accumulation error (twelve
           1/60 s steps sum to a hair under 0.2), so the cadence
           lands on the intended frame count at 60 / 120 Hz. */
        if (S.frameStepAcc >= FRAME_STEP_INTERVAL - 1e-9) {
          S.frameStepAcc = Math.max(0, S.frameStepAcc - FRAME_STEP_INTERVAL);
          S.tick = Math.floor(S.tick) + 1;
          if (S.tick >= clip.frames) {
            if (S.cont && S.clipPos < S.playlist.length - 1) {
              S.tick = 0;
              S.clipPos++;
            } else if (S.cont) {
              S.tick = 0;
              S.clipPos = 0;
            } else if (S.loop) {
              S.tick = 0;
            } else {
              S.tick = clip.frames - 1;
              S.playing = false;
              updateControlStates();
            }
          }
        }
        updateSeekUI();
        return;
      }
      S.tick += dt * (S.half ? 30 : 60);
      var guard = 0;
      while (S.tick >= clip.frames && guard++ < 16) {
        if (S.cont && S.clipPos < S.playlist.length - 1) {
          S.tick -= clip.frames;
          S.clipPos++;
          clip = curClip();
          if (!clip) break;
        } else if (S.cont) {
          /* Continuous playback loops unconditionally: the last
             motion in the playlist wraps to the playlist head and
             playback continues, regardless of the single-motion
             loop chip. The scope is the playlist itself —
             favorites only when the favorite filter is ON, the
             full catalog when it is OFF (see playlistFrom). The
             manual prev / next steppers are unaffected: they
             still stop (disable) at the scope's ends. */
          S.tick -= clip.frames;
          S.clipPos = 0;
          clip = curClip();
          if (!clip) break;
        } else if (S.loop) {
          S.tick -= clip.frames;
          clip = curClip();
        } else {
          S.tick = clip.frames - 1;
          S.playing = false;
          updateControlStates();
          break;
        }
      }
      updateSeekUI();
    }

    /* ================= screenshot / GLB / reset ================= */
    function downloadBlob(blob, name) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    }
    function saveScreenshot() {
      if (!S.group || !renderer) return;
      try {
        renderer.render(scene, camera);
        renderer.domElement.toBlob(function (blob) {
          if (blob) downloadBlob(blob, (S.charKey || "doax") + "-w" + pad(S.sessionChar ? S.sessionChar.outfit_id : 0, 3) + ".png");
        }, "image/png");
      } catch (e) { logError("スクリーンショット", e); setStatus("スクリーンショットの取得に失敗しました。"); }
    }
    function exportGlb() {
      if (!S.session || !curClip()) return;
      var clip = curClip(), frame = Math.floor(S.tick);
      var bw = S.blink ? S.blink.weightAt(performance.now()) : 0;
      setLoading("GLBを書き出しています", null);
      Promise.resolve().then(function () {
        return S.session.bakeFrame(clip.slot, frame, bw);
      }).then(function (glb) {
        var name = S.charKey + "-w" + pad(S.sessionChar.outfit_id, 3) + "-m" + pad(clip.slot, 3) + "-f" + pad(frame + 1, 4) + ".glb";
        downloadBlob(new Blob([glb], { type: "model/gltf-binary" }), name);
        setLoading(null);
      }).catch(function (e) {
        setLoading(null);
        logError("GLBの書き出し", e);
        setStatus("GLBの書き出しに失敗しました: " + errMsg(e));
      });
    }
    $("btnReset").addEventListener("click", function () {
      if (!S.group) return;
      var box = modelBox(S.group);
      placeFloor(box);
      frameCamera(box, S.group);
      saveTitleState(S.title);
    });
    /* auto-rotate toggle: always visible in the rail, directly below
       視点リセット (moved out of the 表示 dialog) */
    $("btnRotate").addEventListener("click", function () {
      settings.display.rotate = !settings.display.rotate;
      saveSettings();
      applyDisplaySettings();
      updateRotateButton();
      saveTitleState(S.title);
    });

    /* ================= closet (着せ替え, DOAX only) =================
       DOAX only (user's instruction, 2026-12-07): the fighting
       titles and NGB bake body and costume into one model with
       no costume-only split in the data, so the costume-only
       rack exists only for DOAX, whose body and costume are
       separate parts. The entry button is hidden on other
       titles (updateControlStates), openCloset guards on the
       title, the rack-image pass never runs for other titles,
       and switching the title away from DOAX force-closes an
       open closet without applying its costume (setTitle).
       A separate full-screen screen (user's agreed requirements,
       2026-12-07), opened from the closet button in the left-edge
       icon column — the column new features line up in from here
       on; the existing text-based selection stays as it is. The
       closet inherits the main view's title and character and
       never switches either. Left: the character, large, in
       her registered initial pose — else Ayane's motion 207 at
       frame 0 (see closetStagePose),
       held as one still frame — no procedural bobbing or sway
       on top (user's instruction, 2026-12-07: the pose did not
       match across characters, and the drift only made it bob
       up and down) — with the session's own blink. She opens
       facing the front: the stage group carries one shared yaw
       correction, measured once from Hitomi's 207 (see
       closetFrontYaw) and applied unchanged to every
       character — the front is never tuned per character
       (user's instruction, 2026-12-07). Opening the closet
       stops the main view's playback first if it is running
       (user's instruction, 2026-12-07), so the main view
       resumes paused; its motion position and camera are kept
       exactly as they were when the closet opened (the main
       loop freezes while the closet is open; see initViewer's
       loop).
       Right: the costumes as pre-rendered transparent images,
       overlapping vertically like clothes on a rack; a flick
       scrolls them with inertia and the strip snaps one costume
       at a time, but scrolling alone never selects — a costume
       is selected (and worn) only when it is tapped. The
       closet's camera can be rotated only — no pan, no zoom —
       and the rotation is horizontal only: the controls' polar
       angle is locked to the framing elevation, so a drag
       turns her around the vertical axis and can never tilt
       the view up or down (user's instructions, 2026-12-07,
       superseding the earlier no-rotation rule). Closing the
       closet applies the selected
       costume to the main viewer (there is no confirm button).
       Favourites are the pickers' own store and filter flag,
       shared exactly as everywhere else, and both the full list
       and the favourites-only list run in number order.
       Rendering: the closet has its own renderer and scene but
       is lit by the main viewer's own lighting rig (user's
       instruction, 2026-12-07 — see closetInitRenderer), and
       builds its own
       per-outfit sessions — from the converted cache's stored
       bytes when present, else from the title loaders directly.
       The main session, the cache-write slot and the playback
       state are never touched. The rack images are rendered
       ahead of time in the background (see closetEnsureThumbs),
       never at open time. */
    var CLOSET_STEP = 576;  /* px of strip travel per costume, kept
                               in sync by closetStep() */
    /* The step keeps the rack's overlap ratio (the step is
       40.96 of every 150px of displayed image height — the
       original 64/150 step tightened by 20% twice at the
       user's request, 2026-12-07: the costumes keep their
       size, the gap between them shrinks). The rack
       images are all 504x756 renders (2:3), displayed at 3x the
       rack column's width (user's request, 2026-12-07: the
       column keeps its width, the costumes themselves grow and
       may spill out of it), so the displayed height is set by
       the tripled width, not by the item box — the step is
       computed from that width-derived displayed height, or the
       images would sit in a spaced-out row with no overlap. */
    function closetStep() {
      var boxH = Math.min(1350, window.innerHeight * 1.86);
      var strip = $("closetStrip");
      var w = strip ? strip.clientWidth : 0;
      var dispH = w > 0 ? Math.min(boxH, w * 2.82 * 1.5) : boxH;
      CLOSET_STEP = Math.max(48, dispH * 40.96 / 150);
      return CLOSET_STEP;
    }
    var closet = {
      open: false, renderer: null, scene: null, camera: null, controls: null,
      keyLight: null, fillLight: null, rimLight: null, ambientLight: null,
      group: null, targets: [],
      session: null, charRecord: null, blink: null, lastBlink: -1,
      slot: 0, tick: 0, errLogged: false, loadBusy: false,
      /* The one fixed frame the shared rack images render at
         (Ayane's own box, captured by the generation pass's
         first render and reused for every costume, so the
         whole rack lines up at one size). Reset whenever a
         new pass starts for a new ISO. */
      thumbFrame: null,
      items: [], visible: [], itemEls: [], center: -1, boostCenter: -1,
      pos: 0, vel: 0, snapTo: null, dragging: false,
      loadTimer: 0, wheelTimer: 0, seq: 0, raf: 0,
      rotHold: null,   /* camera position + orbit target saved when a
                          two-finger stage gesture began; while it is
                          set, closetTick pins the stage camera to it,
                          so a two-finger swipe never rotates the
                          model — it only switches (see the stage
                          swipe listeners in closetInitRenderer) */
      thumbs: {}, urlCache: {}, forKey: null,
      charKey: null,   /* the character on the closet stage; starts as
                         the main viewer's, flicks can move it — the
                         main viewer follows only when the closet
                         closes (see closeCloset) */
      bodyOnly: false, /* 素体だけ toggle state (see the body-only
                         block below closetResize): while on, the
                         stage hides every costume-origin mesh and
                         shows the body alone. Reset on close. */
      bodyOnlyStats: null  /* the last classification tally
                         closetApplyBodyOnly measured on the stage
                         group ({meshes, body, costume, unknown,
                         hidden}), kept for diagnosis */
    };
    function closetAllItems() {
      var rec = closet.charRecord || S.sessionChar;
      if (!rec) return [];
      var items = [];
      if (S.title !== "doax" && rec.hairGroups && rec.hairGroups.length) {
        rec.hairGroups.forEach(function (g) {
          items.push({ key: "g" + g[0], group: g, num: g[0], label: pad(g[0], 3) + "  " + outfitLabelText(g[0]) });
        });
      } else {
        (rec.outfits || []).forEach(function (pair) {
          items.push({ key: "w" + pair[0], id: pair[0], num: pair[0], label: pad(pair[0], 3) + "  " + pair[1] });
        });
      }
      return items;
    }
    /* A grouped costume resolves to a model id through the
       outfit dialog's own rule: keep the current hair style when
       the costume offers it, else its first style. */
    function closetResolveId(item, rec) {
      if (!item.group) return item.id;
      var style = rec ? hairStyleOf(rec, rec.outfit_id) : null;
      if (style) {
        for (var j = 0; j < item.group[1].length; j++) if (item.group[1][j][1] === style[1]) return item.group[1][j][0];
      }
      return item.group[1][0][0];
    }
    function closetVisibleItems() {
      if (!favFilterOn("costume")) return closet.items.slice();
      var favs = favSet(settings.favCostume, S.title + ":" + (closet.charKey || S.charKey));
      return closet.items.filter(function (it) { return !!favs[it.key]; });
    }
    /* One converted cache, shared by the main viewer and the
       closet (user's instruction, 2026-12-07): a costume's
       conversion result — executable, character record,
       extracted assets, motion catalog and the opening-frame
       display GLB — is produced once, by whichever side
       reaches the costume first, and stored once, under the
       main viewer's own key in the main viewer's own doax2
       entry shape. The closet's session builds used to read
       that cache but never write it: a costume the closet
       converted from the ISO was thrown away, so the main
       viewer re-read and re-converted the same costume when
       the user opened it there (and the closet re-read any
       costume only it had ever converted). A closet-side
       conversion now completes the shared entry exactly the
       way the main viewer does — a plain (unpatched-bank)
       session, its catalog in the main viewer's shape, and
       the roster's opening motion / frame baked once — and
       cachePuts it under the requested and resolved outfit
       keys, mirroring buildView; and fetchDoaxCharacter
       accepts an entry whose GLB was never baked (this
       function's fallback when the bake fails), adopting the
       session from the stored bytes and completing that same
       entry, so the conversion itself is never done twice in
       either direction. The rack PNGs are not a second copy
       of the conversion: they are display renders OF the
       shared result (costume-only, body hidden), an artifact
       only the closet shows. Best-effort throughout: any
       failure here leaves the closet build exactly as it
       was, only unshared. */
    function closetShareConverted(isoKey, charKey, outfitId, res) {
      if (!isoKey) return Promise.resolve();
      var exe = res[0], char = res[1], assets = res[2];
      var entry = { kind: "doax2", exe: exe, char: char, assets: assets, glb: null, catalog: null, slot: 0, tick: 0 };
      var requestedKey = doaxCacheKey(isoKey, charKey, outfitId);
      var resolvedKey = doaxCacheKey(isoKey, charKey, char.outfit_id);
      function put() {
        cachePut(requestedKey, entry);
        if (resolvedKey !== requestedKey) cachePut(resolvedKey, entry);
      }
      var plain;
      try { plain = new P.DoaxSession(exe, char, assets); } catch (e) { put(); return Promise.resolve(); }
      var cat = plain.catalog || {};
      entry.catalog = Object.keys(cat).map(function (k) { return { slot: Number(k), frames: cat[k] }; })
        .sort(function (a, b) { return a.slot - b.slot; });
      var rc = window.DOAX_ROSTER[charKey] || {};
      /* The entry's display GLB bakes at the character's
         registered initial pose when she has one (so a cached
         main-view open shows the default directly), else at the
         roster slot/tick as before. */
      var pd = poseDefaultFor("doax", charKey);
      var found = null;
      if (pd) entry.catalog.forEach(function (c) { if (c.slot === pd.slot) found = c; });
      if (!found) entry.catalog.forEach(function (c) { if (c.slot === rc.slot) found = c; });
      if (!found) found = entry.catalog.length ? entry.catalog[0] : null;
      if (!found) { put(); return Promise.resolve(); }
      entry.slot = found.slot;
      var wantTick = (pd && found.slot === pd.slot && typeof pd.tick === "number") ? pd.tick
        : (typeof rc.tick === "number" ? rc.tick : 0);
      entry.tick = Math.min(wantTick, Math.max(0, found.frames - 1));
      return Promise.resolve().then(function () {
        return plain.bakeFrame(entry.slot, entry.tick, 0);
      }).then(function (glb) {
        entry.glb = glb;
        put();
      }).catch(function () { put(); });
    }
    /* The conversion result for a character's default outfit,
       from the shared converted cache when an entry exists
       (either side may have put it there), else read from the
       ISO once and shared through closetShareConverted. The
       two closet measurements that need a character's raw
       conversion (Ayane's 207 clip span, Hitomi's front
       heading) go through here, so they take the same single
       conversion as every other consumer instead of reading
       the ISO again on the side. */
    function closetSharedRes(charKey) {
      var isoKey = isoKeyOf("doax");
      if (!isoKey || !S.discs.doax) return P.readCharacter(S.discs.doax.disc, charKey, -1);
      return cacheGet(doaxCacheKey(isoKey, charKey, -1)).then(function (entry) {
        if (entry && entry.kind === "doax2" && entry.exe && entry.char && entry.assets) {
          return [entry.exe, entry.char, entry.assets];
        }
        return P.readCharacter(S.discs.doax.disc, charKey, -1).then(function (res) {
          return closetShareConverted(isoKey, charKey, -1, res).then(function () { return res; });
        });
      });
    }
    /* Build a session for one outfit, for the closet's own use.
       Mirrors the fetch* functions' sources (converted cache hit
       -> rebuild from the stored bytes; miss -> the title loader)
       and touches no main-view state: S.session, S.cacheWrite and
       the playback fields all stay exactly as they are. A miss
       writes its conversion into the shared converted cache
       (closetShareConverted above), so the main viewer never
       converts the same costume a second time. The
       charKey-parameterised form exists for the shared rack
       images, which are built from Ayane's sessions no matter
       which character is on screen (see closetEnsureThumbs). */
    function closetBuildSession(outfitId) { return closetBuildSessionFor(closet.charKey || S.charKey, outfitId, true); }
    function closetBuildSessionFor(charKey, outfitId, forStage) {
      if (S.title === "doax") {
        /* DOAX closet sessions are built from a motion bank
           whose slot 207 holds Ayane's clip, not the character's
           own (see closetAyane207Bank and the closet pose note
           below) — with one exception: the STAGE session of a
           character who has a registered initial pose is built
           from her own unpatched bank. A registration names a
           slot + tick in the character's own motion data — the
           frame the main viewer opens at — so evaluating it
           against the transplanted bank showed a different
           pose whenever the registered slot was 207 (Ayane's
           clip on her rig instead of her own clip, and the
           tick clamped to Ayane's shorter frame count: her
           207 runs 279 frames against e.g. Kasumi's own 410),
           which is exactly the closet/main pose mismatch
           reported 2026-12-08. With her own bank the stage
           pose is the registered frame itself, identical to
           the main viewer's. Characters without a
           registration, and every rack-render session (which
           calls this without forStage), keep the transplant:
           the shared Ayane-207 basis is what the rack images
           and the unregistered stage pose are defined on. */
        var ownBank = !!forStage && !!poseDefaultFor(S.title, charKey);
        var makeD = function (exe, char, assets) {
          if (ownBank) return Promise.resolve({ session: new P.DoaxSession(exe, char, assets), char: char });
          return closetAyane207Bank(charKey, assets).then(function (patched) {
            return { session: new P.DoaxSession(exe, char, patched), char: char };
          });
        };
        var directD = function () {
          return P.readCharacter(S.discs.doax.disc, charKey, outfitId).then(function (res) {
            /* Share this conversion with the main viewer (see
               closetShareConverted) before building the
               closet's own patched session from the same
               bytes: one conversion, one stored entry, both
               sides use it. */
            return closetShareConverted(isoKeyD, charKey, outfitId, res).then(function () {
              return makeD(res[0], res[1], res[2]);
            });
          });
        };
        var isoKeyD = isoKeyOf("doax");
        if (!isoKeyD || !S.discs.doax) return directD();
        return cacheGet(doaxCacheKey(isoKeyD, charKey, outfitId)).then(function (entry) {
          if (entry && entry.kind === "doax2" && entry.char && entry.assets) {
            return makeD(entry.exe, entry.char, entry.assets);
          }
          return directD();
        });
      }
      var fighter = fighterKeyOf(charKey);
      var entry0 = S.discs[S.title];
      var direct = function () {
        var p = S.title === "ngb" ? P.NgbSession.load(entry0.disc, fighter, outfitId)
          : P.FightingSession.load(entry0.disc, S.title, fighter, outfitId);
        return p.then(function (session) { return { session: session, char: session.charRecord }; });
      };
      var isoKey = isoKeyOf(S.title);
      if (!isoKey || !entry0) return direct();
      var key = S.title === "ngb" ? ngbCacheKey(isoKey, fighter, outfitId)
        : fightCacheKey(isoKey, S.title, fighter, outfitId);
      return cacheGet(key).then(function (entry) {
        if (entry && entry.glb && entry.charRecord && (entry.kind === "fight2" || entry.kind === "ngb1")) {
          var session = entry.kind === "ngb1" ? P.NgbSession.fromCacheData(entry) : P.FightingSession.fromCacheData(entry);
          return { session: session, char: session.charRecord };
        }
        return direct();
      });
    }
    /* The closet pose: Ayane's motion 207 at frame 0 — her
       clip's initial values — for EVERY character (user's
       instruction, 2026-12-07, superseding the
       each-character's-own-207 rule: on device, each
       character's own bank turned out to carry a different
       207, so the poses did not match across characters).
       The substitution happens at the motion-bank level:
       closetBuildSessionFor builds DOAX closet sessions from
       a bank whose slot 207 holds Ayane's clip bytes
       (closetPatchBank), so every consumer of the session —
       the stage bake, the blink patch, the chest and strand
       timelines, the rack renders — evaluates her clip on the
       character's own rig: her body keeps her own proportions,
       in Ayane's stance. Ayane's own sessions are used
       unpatched (her 207 is already hers), and so is the
       stage session of a character with a registered initial
       pose: her registration names her own motion data, so
       the stage evaluates that instead (see
       closetBuildSessionFor) — the transplant governs only
       the shared default pose and the rack. If her clip cannot
       be extracted (no disc, no slot 207 in her bank), the
       session keeps its own bank and the slot rule below
       applies unchanged. Fallback: a catalog without 207 —
       and every non-DOAX session, which is never patched —
       keeps the old rule: NGB sessions bake their bind pose
       directly (bakeFrame with a null slot uses the model's
       own neutral stance — no motion involved); the DOAX and
       fighting pipelines have no bind-pose bake, so they use
       the catalog's first motion at frame 0, the frame a fresh
       character load opens on. Either way the pose is one
       still frame: nothing is animated on top of it (see
       closetTick). The rack images render in the same slot,
       from the same patched sessions (see
       closetEnsureThumbs). */
    var CLOSET_POSE_SLOT = 207;
    var CLOSET_FEMALE_FIGHTERS = ["kasumi", "ayane", "leifan", "tina", "hika", "hitomi", "christie"];
    function closetIsFemale() {
      if (S.title === "doax") return true;   /* the DOAX roster is all female */
      var fk = fighterKeyOf(S.charKey);
      if (S.title === "ngb") return fk === "ayane" || fk === "rei";
      return CLOSET_FEMALE_FIGHTERS.indexOf(fk) >= 0;
    }
    function closetStandSlot(session) {
      var cat = session && session.catalog ? session.catalog : {};
      if (closetIsFemale() && (CLOSET_POSE_SLOT in cat)) return CLOSET_POSE_SLOT;
      if (S.title === "ngb") return null;
      var keys = Object.keys(cat);
      return keys.length ? Number(keys[0]) : 0;
    }
    /* The stage pose: the character's registered initial pose
       (poseDefaults for the current title + character) when she
       has one — the same default the main viewer opens at
       (user's instruction, 2026-12-08) — else Ayane's 207 at
       frame 0 (the session's bank carries her clip at that
       slot — see above). When she has a registration the stage
       session itself is built from her own unpatched bank
       (see closetBuildSessionFor), so the slot + tick below
       resolve against her own catalog and clip data — the
       same frame the main viewer shows, at slot 207 too.
       Either way the pose is the same for every costume of
       hers, so a costume swap never changes the stance. (The
       rack images keep the shared Ayane-207 basis: they are
       one shared image per costume across every character, so
       a per-character pose cannot apply to them.) */
    function closetStagePose(session) {
      var d = poseDefaultFor(S.title, closet.charKey || S.charKey);
      if (d && session && session.catalog && (d.slot in session.catalog)) {
        var frames = session.catalog[d.slot];
        var tick = Math.floor(d.tick) || 0;
        return { slot: d.slot, tick: Math.max(0, Math.min(tick, Math.max(0, frames - 1))) };
      }
      return { slot: closetStandSlot(session), tick: 0 };
    }
    /* Ayane's 207 clip bytes, extracted once per ISO from her
       own motion bank (the same span rule parseClip uses: a
       clip runs from its table offset to the next larger
       offset, or to the end of the bank). Any failure resolves
       to null, which leaves every session on its own bank —
       exactly the pre-unification behaviour. */
    var closetAyane207 = { key: null, promise: null };
    function closetClipSpan(bank, slot) {
      if (!bank || bank.length < 4004) return null;
      var dv = new DataView(bank.buffer, bank.byteOffset || 0, bank.byteLength);
      var start = dv.getUint32(slot * 4, true);
      if (!start) return null;
      var end = bank.length;
      for (var i = 0; i < 1000; i++) {
        var o = dv.getUint32(i * 4, true);
        if (o > start && o < end) end = o;
      }
      /* A whole clip header (count + 60 channels + the track
         table) must fit in the span, and the header must say
         60 channels — the same checks parseClip makes. */
      if (end - start < 244) return null;
      if (!dv.getUint16(start, true) || dv.getUint16(start + 2, true) !== 60) return null;
      return [start, end];
    }
    function closetAyane207Clip() {
      if (S.title !== "doax" || !S.discs.doax) return Promise.resolve(null);
      var key = "doax:" + (isoKeyOf("doax") || "");
      if (closetAyane207.key === key && closetAyane207.promise) return closetAyane207.promise;
      closetAyane207.key = key;
      closetAyane207.promise = closetSharedRes("ayane").then(function (res) {
        var bank = res && res[2] && res[2][4];
        var span = bank ? closetClipSpan(bank, CLOSET_POSE_SLOT) : null;
        return span ? bank.slice(span[0], span[1]) : null;
      }).catch(function () { return null; });
      return closetAyane207.promise;
    }
    /* A copy of a character's motion bank with Ayane's 207
       clip in slot 207: every original clip span is preserved
       byte-for-byte (repacked behind a fresh offsets table),
       and her clip is appended as one extra span that only
       slot 207 points at — aliased slots that shared the
       character's own 207 span keep pointing at it, and no
       other slot's data moves semantically. */
    function closetPatchBank(bank, ayaneClip) {
      var dv = new DataView(bank.buffer, bank.byteOffset || 0, bank.byteLength);
      var offs = [];
      for (var i = 0; i < 1000; i++) offs.push(dv.getUint32(i * 4, true));
      var uniq = [];
      offs.forEach(function (o) { if (o && uniq.indexOf(o) < 0) uniq.push(o); });
      uniq.sort(function (a, b) { return a - b; });
      var total = 4004 + ayaneClip.length;
      uniq.forEach(function (o, i) { total += (i + 1 < uniq.length ? uniq[i + 1] : bank.length) - o; });
      var out = new Uint8Array(total);
      var odv = new DataView(out.buffer);
      var remap = {};
      var pos = 4004;
      uniq.forEach(function (o, i) {
        var end = i + 1 < uniq.length ? uniq[i + 1] : bank.length;
        remap[o] = pos;
        out.set(bank.subarray(o, end), pos);
        pos += end - o;
      });
      var ayaneOff = pos;
      out.set(ayaneClip, pos);
      for (var s = 0; s < 1000; s++) {
        odv.setUint32(s * 4, s === CLOSET_POSE_SLOT ? ayaneOff : (offs[s] ? remap[offs[s]] : 0), true);
      }
      return out;
    }
    /* The assets a DOAX closet session is built from: the
       character's own, with her motion bank's slot 207 swapped
       for Ayane's clip (above). Ayane herself, a missing bank
       and any patch failure all keep the original assets. The
       converted cache's stored bytes are never modified — the
       patched bank exists only in this session's memory. */
    function closetAyane207Bank(charKey, assets) {
      if (charKey === "ayane" || !assets || !assets[4]) return Promise.resolve(assets);
      return closetAyane207Clip().then(function (clip) {
        if (!clip) return assets;
        try {
          var patched = assets.slice();
          patched[4] = closetPatchBank(assets[4], clip);
          return patched;
        } catch (e) { return assets; }
      });
    }
    /* The front reference (user's instruction, 2026-12-07):
       the closet opens with the character facing the front,
       and the front position is NOT set per character —
       Hitomi's 207 is the reference. Measured once per ISO
       from a throwaway Hitomi session: the yaw of her hips
       bone (skeleton bone 2, the torso chain's root) in her
       own 207 at frame 0, against the same bone in the bind
       pose (all channels zero — the rig's heading is always
       zero, so the bind hips rotation is the identity and the
       difference is exactly the pose's own turn). The stage
       group of EVERY character is then rotated by the negative
       of that one angle (applied in closetShowModel), and the
       rack renders use the same angle (closetRenderThumb), so
       the whole closet shares Hitomi's front. The hips matrix
       is read in the pipeline's model space (row-vector
       convention: the local Z axis lands on elements 8..10);
       readObject mirrors Z into the GLB, so the GLB-space
       heading of a model-space direction (x, z) is
       atan2(x, -z) — and because bind and pose go through the
       same conversion, any constant axis convention cancels
       in the difference. Any failure (no disc, no slot 207 in
       Hitomi's catalog, a rig error) resolves to 0, which is
       exactly the pre-reference behaviour: the fixed framing
       direction and no group rotation. */
    var closetFront = { key: null, yaw: 0, promise: null };
    function closetHipsHeading(worlds) {
      var m = worlds && worlds[2];
      if (!m) return null;
      return Math.atan2(m[8], -m[10]);
    }
    function closetFrontYaw() {
      if (S.title !== "doax" || !S.discs.doax) return Promise.resolve(0);
      var key = "doax:" + (isoKeyOf("doax") || "");
      if (closetFront.key === key && closetFront.promise) return closetFront.promise;
      closetFront.key = key;
      closetFront.yaw = 0;
      closetFront.promise = closetSharedRes("hitomi").then(function (res) {
        var session = new P.DoaxSession(res[0], res[1], res[2]);
        if (!(CLOSET_POSE_SLOT in session.catalog)) return 0;
        session.selectClip(CLOSET_POSE_SLOT);
        var posed = P.Rig.evaluate(session.prepared, session.clip, 0);
        var zeroClip = { sample: function () { var a = []; for (var i = 0; i < 60; i++) a.push(0); return a; } };
        var bind = P.Rig.evaluate(session.prepared, zeroClip, 0);
        var hp = closetHipsHeading(posed), hb = closetHipsHeading(bind);
        if (hp === null || hb === null) return 0;
        closetFront.yaw = hb - hp;
        return closetFront.yaw;
      }).catch(function () { return 0; });
      return closetFront.promise;
    }
    function closetBoxFrame(box) {
      var center = box.getCenter(new THREE.Vector3());
      var sphere = box.getBoundingSphere(new THREE.Sphere());
      return { center: center, radius: Math.max(sphere.radius, 0.001) };
    }
    /* Front framing for the rack images: the model's front (the
       main viewer's own framing direction), fitted whole at a
       fixed size for a given centre / radius, so every costume
       of a character renders at the same size and height. (The
       stage's character uses closetStageFrame instead.) */
    function closetFrontFrame(cam, center, radius) {
      var fov = cam.fov * Math.PI / 180;
      var dist = radius / Math.sin(Math.min(fov, fov * cam.aspect) / 2) * 1.02;
      dist = Math.min(Math.max(dist, radius * 1.2), radius * 8);
      var dir = new THREE.Vector3(-1, 0.08, -0.55).normalize();
      cam.position.copy(center).addScaledVector(dir, dist);
      cam.near = Math.max(dist / 100, 0.001);
      cam.far = dist * 40;
      cam.updateProjectionMatrix();
      cam.lookAt(center);
    }
    /* Stage framing for the closet's character: the model's
       height is fitted to the stage at open time (and again on
       resize), at the largest size the stage allows with about
       20 px of clear space above and below — the same rule as
       the main viewer's frameCamera, through the shared
       fitBoxDistance (user's instruction, 2026-12-07). The fit
       runs over the model's actual vertices and centres the
       projected silhouette vertically (see fitBoxDistance for
       why the bounding-box corner fit it replaces rendered the
       character far too small). Falls back to the sphere fit
       when the fit is degenerate. Returns the framing centre
       actually used, so callers can centre the orbit on the
       same point. */
    /* The registered pose's saved rotation centre, expressed
       in the closet stage's world: the saved centre lives in
       the main viewer's model space (no group rotation), while
       the closet group carries the shared front yaw, so the
       same point on the model is the saved centre rotated by
       the stage group's own yaw. Null when no centre is saved,
       in which case the framing falls back to the centre it
       computes from the model as before. */
    function closetSavedCenter(object) {
      var c = savedPoseCenter(S.title, S.charKey);
      if (!c) return null;
      var yaw = object && object.rotation ? object.rotation.y : 0;
      if (yaw) c.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      return c;
    }
    function closetStageFrame(cam, box, object) {
      var dir = new THREE.Vector3(-1, 0.08, -0.55).normalize();
      var stageEl = $("closetStage");
      var fit = fitBoxDistance(cam, object || null, box, dir, 20, stageEl ? stageEl.clientWidth : 0, stageEl ? stageEl.clientHeight : 0);
      /* The rotation centre is the one saved with the
         registered pose when there is one — the same centre
         the main viewer uses (see frameCamera) — not a centre
         recomputed from this stage's own framing, whose size
         differs from the main stage and would shift the
         silhouette-centring. The fit distance still comes from
         this stage's solve, so the framing size is unchanged. */
      var savedCenter = closetSavedCenter(object);
      if (!isFinite(fit.dist) || fit.dist <= 0) {
        var f = closetBoxFrame(box);
        var fc = savedCenter || f.center;
        closetFrontFrame(cam, fc, f.radius);
        if (closet.controls && cam === closet.camera) {
          closet.controls.target.copy(fc);
          closet.controls.update();
        }
        return fc;
      }
      var center = savedCenter || fit.center;
      cam.position.copy(center).addScaledVector(dir, fit.dist);
      cam.near = Math.max(fit.dist / 100, 0.001);
      cam.far = fit.dist * 40;
      cam.updateProjectionMatrix();
      cam.lookAt(center);
      /* Keep the rotation controls centred on the framed model:
         every (re)framing — the stage's first model, a resize —
         recentres the orbit on the model and resets the view
         direction to the front framing above. A costume swap
         never comes through here (closetShowModel keeps the
         existing view untouched). */
      if (closet.controls && cam === closet.camera) {
        closet.controls.target.copy(center);
        closet.controls.update();
      }
      return center;
    }
    /* Aim a closet rig's lights the way the main viewer aims
       its own: the key light sits at the title's saved offset
       from the model centre (frameCamera's default placement,
       (2.2, 3.4, 1.8) radii, when none is saved), the fill and
       rim keep the main rig's own offsets ((-4, 2, -1) and the
       current rig's rim position), and every light aims at the
       centre. Used by the stage and by the rack renderer alike. */
    function closetAimLights(key, fill, rim, center, radius) {
      var saved = titleLighting(S.title).pos;
      if (saved) key.position.copy(center).add(new THREE.Vector3(saved[0] * radius, saved[1] * radius, saved[2] * radius));
      else key.position.copy(center).add(new THREE.Vector3(radius * 2.2, radius * 3.4, radius * 1.8));
      key.target.position.copy(center);
      key.target.updateMatrixWorld();
      if (fill) {
        fill.position.copy(center).add(new THREE.Vector3(-4, 2, -1));
        fill.target.position.copy(center);
        fill.target.updateMatrixWorld();
      }
      if (rim) {
        var rp = mainLightingValues().rimPos;
        rim.position.copy(center).add(new THREE.Vector3(rp[0], rp[1], rp[2]));
        rim.target.position.copy(center);
        rim.target.updateMatrixWorld();
      }
    }
    /* Push the main viewer's current lighting values into the
       closet stage's own lights. Called when the renderer is
       built and again on every open, so adjustments made in the
       main view's ライティング panel are always in effect
       here. */
    function closetApplyLighting() {
      if (!closet.scene) return;
      applyLightingValues(
        { key: closet.keyLight, fill: closet.fillLight, rim: closet.rimLight, ambient: closet.ambientLight },
        closet.scene, mainLightingValues());
    }
    function closetInitRenderer() {
      if (closet.renderer) return;
      var r = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      r.toneMapping = THREE.LinearToneMapping;
      r.toneMappingExposure = 1.0;
      if ("outputColorSpace" in r && THREE.SRGBColorSpace) r.outputColorSpace = THREE.SRGBColorSpace;
      else if (THREE.sRGBEncoding) r.outputEncoding = THREE.sRGBEncoding;
      r.domElement.style.display = "block";
      r.domElement.style.width = "100%";
      r.domElement.style.height = "100%";
      r.domElement.style.touchAction = "none";
      $("closetStage").appendChild(r.domElement);
      closet.renderer = r;
      watchContextLoss(r, "クローゼット", null);
      closet.scene = new THREE.Scene();
      closet.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 200);
      /* Rotation only, and horizontal only (user's
         instructions, 2026-12-07): the closet camera orbits
         the character — drag / flick to turn her — but pan and
         zoom stay disabled, and the polar angle is locked to
         the framing direction's own elevation (the
         (-1, 0.08, -0.55) direction closetStageFrame places
         the camera along), so the orbit can only ever swing
         around the vertical axis, never tilt up or down. The
         framing closetStageFrame produced can therefore only
         be viewed from another side, never moved, scaled or
         tilted. The controls' target is kept on the framed
         centre by closetStageFrame / closetShowModel. */
      if (THREE.OrbitControls) {
        closet.controls = new THREE.OrbitControls(closet.camera, r.domElement);
        closet.controls.enableRotate = true;
        closet.controls.enablePan = false;
        closet.controls.enableZoom = false;
        closet.controls.enableDamping = true;
        closet.controls.dampingFactor = 0.08;
        var closetPolar = Math.acos(0.08 / Math.hypot(1, 0.08, 0.55));
        closet.controls.minPolarAngle = closetPolar;
        closet.controls.maxPolarAngle = closetPolar;
        /* Two-finger contact must never rotate the model
           (user's instruction, 2026-12-08): the bundled
           OrbitControls' two-finger mode is dolly/pan, and
           with both of those disabled its touch-start handler
           returns early WITHOUT leaving the one-finger
           TOUCH_ROTATE state — so a two-finger drag kept
           rotating the model with whichever finger moved.
           An unrecognised TWO mode makes the controls treat
           two-finger contact as no gesture at all (state
           NONE); the app's own listeners below own the
           two-finger swipe. When the gesture drops back to
           one finger, the controls re-enter TOUCH_ROTATE from
           that finger's current position, so plain one-finger
           rotation resumes with no jump. */
        closet.controls.touches.TWO = -1;
      }
      /* Stage swipes (user's instructions, 2026-12-08):
         switching on the closet stage is a TWO-finger swipe in
         every direction — left / right swipes move between
         characters, up / down swipes move between costumes.
         One finger never switches anything: it keeps exactly
         the behaviour it has always had (horizontal drag =
         rotation; the polar lock makes a vertical drag a
         no-op). OrbitControls owns every drag itself; these
         listeners only observe the gestures. A swipe must
         clear BOTH a distance threshold (64 px) and a
         release-speed threshold (0.45 px/ms) on one dominant
         axis (the other axis under 1/1.4 of it), inside
         700 ms, so slow swipes and diagonal gestures never
         switch anything. The swipe is measured on the two
         pointers' centroid and fires when the first finger
         lifts; a third finger voids the gesture.
         A two-finger swipe ONLY switches — it never rotates
         the model (user's instruction, 2026-12-08): on top of
         the touches.TWO change above, the camera snapshot
         taken when the gesture's first finger landed is kept
         in closet.rotHold for the whole two-finger phase and
         closetTick restores it after every controls.update(),
         so even the brief one-finger rotation (and its
         damping coast) from before the second finger landed
         is undone and the model stands still while the swipe
         is measured. */
      var stagePtrs = new Map();   /* pointerId -> {x, y} */
      var swipe2 = null;           /* two-finger tracker */
      var stageCamSnap = null;     /* camera at the gesture's first finger */
      function stageRestoreCam() {
        var hold = closet.rotHold;
        if (!hold || !closet.camera) return;
        closet.camera.position.copy(hold.pos);
        if (closet.controls) closet.controls.target.copy(hold.target);
        closet.camera.lookAt(hold.target);
      }
      function stageCentroid(liftId, liftX, liftY) {
        var sx = 0, sy = 0, n = 0;
        stagePtrs.forEach(function (p, id) {
          if (id === liftId) { sx += liftX; sy += liftY; }
          else { sx += p.x; sy += p.y; }
          n++;
        });
        return n ? { x: sx / n, y: sy / n } : null;
      }
      r.domElement.addEventListener("pointerdown", function (e) {
        stagePtrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (stagePtrs.size === 1) {
          stageCamSnap = (closet.camera && closet.controls)
            ? { pos: closet.camera.position.clone(), target: closet.controls.target.clone() }
            : null;
        }
        if (stagePtrs.size === 2) {
          var c0 = stageCentroid(null, 0, 0);
          swipe2 = { x: c0.x, y: c0.y, t: performance.now(),
            lastX: c0.x, lastY: c0.y, lastT: performance.now(), vx: 0, vy: 0 };
          /* The gesture is a switch swipe from here on: pin
             the camera to the gesture-start snapshot so
             neither finger can rotate the model while it
             lasts. */
          closet.rotHold = stageCamSnap;
          stageRestoreCam();
        } else if (stagePtrs.size > 2) {
          swipe2 = null;
        }
      });
      r.domElement.addEventListener("pointermove", function (e) {
        var p = stagePtrs.get(e.pointerId);
        if (!p) return;
        p.x = e.clientX; p.y = e.clientY;
        if (swipe2 && stagePtrs.size === 2) {
          var now = performance.now();
          var c = stageCentroid(null, 0, 0);
          var dt = Math.max(1, now - swipe2.lastT);
          swipe2.vx = swipe2.vx * 0.6 + ((c.x - swipe2.lastX) / dt) * 0.4;
          swipe2.vy = swipe2.vy * 0.6 + ((c.y - swipe2.lastY) / dt) * 0.4;
          swipe2.lastX = c.x; swipe2.lastY = c.y; swipe2.lastT = now;
        }
      });
      function stagePointerEnd(e, evaluate) {
        var wasTwo = !!swipe2 && stagePtrs.size === 2 && stagePtrs.has(e.pointerId);
        if (evaluate && wasTwo) {
          var s = swipe2;
          var c = stageCentroid(e.pointerId, e.clientX, e.clientY);
          var dx = c.x - s.x, dy = c.y - s.y;
          var dur = Math.max(1, performance.now() - s.t);
          if (dur <= 700) {
            /* Release velocity: the smoothed recent velocity,
               with the whole-gesture average as its floor check
               — a swipe that was fast early but held still
               before release has a decayed smoothed velocity
               and does not switch. */
            var vx = Math.abs(s.vx) > 0.05 ? s.vx : dx / dur;
            var vy = Math.abs(s.vy) > 0.05 ? s.vy : dy / dur;
            var adx = Math.abs(dx), ady = Math.abs(dy);
            if (adx >= 64 && adx > ady * 1.4 && Math.abs(vx) >= 0.45) {
              closetSwitchCharacter(dx < 0 ? 1 : -1);
            } else if (ady >= 64 && ady > adx * 1.4 && Math.abs(vy) >= 0.45) {
              closetFlickCostume(dy < 0 ? 1 : -1);
            }
          }
        }
        if (wasTwo) swipe2 = null;
        stagePtrs.delete(e.pointerId);
        if (!stagePtrs.size) swipe2 = null;
        /* Below two fingers the camera pin ends: a remaining
           single finger goes back to plain rotation, exactly
           as before, and the next gesture re-snapshots. */
        if (stagePtrs.size < 2) closet.rotHold = null;
        if (!stagePtrs.size) stageCamSnap = null;
      }
      r.domElement.addEventListener("pointerup", function (e) { stagePointerEnd(e, true); });
      r.domElement.addEventListener("pointercancel", function (e) { stagePointerEnd(e, false); });
      /* The closet's lighting IS the main viewer's (user's
         instruction, 2026-12-07 — it replaces the earlier
         fitting-room rig): the same RoomEnvironment IBL and the
         same four lights as initViewer, driven by
         mainLightingValues() so the per-title rig and the
         user's own ライティング adjustments apply here exactly
         as in the main view. */
      try {
        var pmrem = new THREE.PMREMGenerator(r);
        var roomEnv = new THREE.RoomEnvironment();
        closet.scene.environment = pmrem.fromScene(roomEnv, 0.04).texture;
        pmrem.dispose();
        if (roomEnv.dispose) roomEnv.dispose();
      } catch (e) { /* environment is optional */ }
      closet.keyLight = new THREE.DirectionalLight(0xfff1dd, 3.0);
      closet.scene.add(closet.keyLight);
      closet.scene.add(closet.keyLight.target);
      closet.fillLight = new THREE.DirectionalLight(0xdfe8ff, 0.0);
      closet.scene.add(closet.fillLight);
      closet.scene.add(closet.fillLight.target);
      closet.rimLight = new THREE.DirectionalLight(0xffe3b3, 0.0);
      closet.scene.add(closet.rimLight);
      closet.scene.add(closet.rimLight.target);
      closet.ambientLight = new THREE.AmbientLight(0xffffff, 0.8);
      closet.scene.add(closet.ambientLight);
      closetApplyLighting();
      if (window.ResizeObserver) new ResizeObserver(closetResize).observe($("closetStage"));
      window.addEventListener("resize", closetResize);
    }
    function closetResize() {
      if (!closet.renderer || !closet.open) return;
      var w = $("closetStage").clientWidth, h = $("closetStage").clientHeight;
      if (!w || !h) return;
      closet.renderer.setSize(w, h, false);
      closet.camera.aspect = w / h;
      closet.camera.updateProjectionMatrix();
      if (closet.group) {
        var box = modelBox(closet.group);
        var f = closetBoxFrame(box);
        closetStageFrame(closet.camera, box, closet.group);
        closetAimLights(closet.keyLight, closet.fillLight, closet.rimLight, f.center, f.radius);
      }
      closetLayoutStrip();
    }
    /* ================= 素体だけ (body-only) toggle =================
       A stage-only display toggle (user's decision, 2026-12-28):
       while on, the closet stage hides the costume and shows the
       body alone — head, hair, skin, hands and feet. The rack
       images are pre-rendered stills and are not touched, and
       neither is the main viewer.
       Scope (user's decision, 2026-12-28, superseding the
       earlier six-character limitation): the toggle applies to
       all eight DOAX characters, Kasumi and Ayane included,
       with no per-character gating. The basis, verified on the
       real textures beforehand: every character's front torso
       body texture carries cover marks baked into the source
       data itself — a star over each nipple position and a
       heart at the lower abdomen (Kasumi's vks00_9: two pink
       stars + heart; Ayane's vay00_10: two dark-navy stars +
       heart; Hitomi's vht00_7 / vht00_8: blue star / heart) —
       and no sexual parts are drawn, so the body-only view
       shows the source data as-is, covers included.
       Classification is by origin, generalised from the bake's
       own structure — never by a fixed costume or body name.
       convertGlb / bakeCollect (pipeline.js) emit the body
       through addPart under the body's own stem label (the
       character record's stem: "v" + character code + "00", e.g.
       vht00) and the costume through addPart under the outfit's
       title label (e.g. Sirius), and emitMesh names every node
       "<label>_obj_<oid>" and every textured material
       "<label>_<texture...>", so each mesh still carries the
       stem / title it came from. A mesh whose origin label is
       the current character's body stem is body; any other
       labelled origin is costume; a mesh with no readable label
       is unknown and is NEVER hidden (a classification miss must
       leave the model whole, not eat part of the body). The
       rack renderer already relies on the same node naming in
       the opposite direction (see closetRenderThumb, which
       hides the "<stem>_obj_" body to render costume-only
       images). Body textures that carry marks baked into the
       source data itself (e.g. the blue star / heart on
       vht00_7 / vht00_8) are body, not costume, and stay.
       The pure classifier block between the BEGIN / END markers
       is deliberately free of DOM and closet state so a harness
       can extract it verbatim and drive it against a real GLB
       parse (see DATA-PLAN.md). */
    /* BODYONLY-CLASSIFIER-BEGIN */
    /* Origin label of a glTF node name "<label>_obj_<oid>". */
    function closetLabelFromNodeName(name) {
      var m = /^(.+)_obj_\d+$/.exec(name || "");
      return m ? m[1] : null;
    }
    /* Origin label of a material name "<label>_<tex>" (with the
       bake's optional "_env<n>" / "_uv<n>" / "_reflection"
       suffixes). Only a fallback: node names are authoritative. */
    function closetLabelFromMaterialName(name) {
      var m = /^(.+)_(\d+)(?:_.*)?$/.exec(name || "");
      return m ? m[1] : null;
    }
    /* A mesh's origin label: GLTFLoader puts the node name on
       the mesh itself for a single-primitive mesh and on its
       parent group for a multi-primitive one, so walk up the
       ancestors exactly as the frame-patching target collection
       does for the object id; fall back to the material name. */
    function closetMeshLabel(mesh) {
      var holder = mesh;
      while (holder) {
        var label = closetLabelFromNodeName(holder.name);
        if (label) return label;
        holder = holder.parent;
      }
      var mats = mesh && mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
      for (var i = 0; i < mats.length; i++) {
        var ml = mats[i] ? closetLabelFromMaterialName(mats[i].name) : null;
        if (ml) return ml;
      }
      return null;
    }
    function closetClassifyLabel(label, bodyStem) {
      if (!label || !bodyStem) return "unknown";
      return label === bodyStem ? "body" : "costume";
    }
    /* Show / hide one parsed group: with `on`, costume-origin
       meshes hide and body + unknown meshes show; with `on`
       false every mesh shows. Returns the classification tally. */
    function closetApplyBodyOnlyToGroup(group, bodyStem, on) {
      var stats = { meshes: 0, body: 0, costume: 0, unknown: 0, hidden: 0 };
      if (!group || typeof group.traverse !== "function") return stats;
      group.traverse(function (o) {
        if (!o.isMesh) return;
        stats.meshes++;
        var kind = closetClassifyLabel(closetMeshLabel(o), bodyStem);
        if (kind === "body") stats.body++;
        else if (kind === "costume") stats.costume++;
        else stats.unknown++;
        var hide = !!on && kind === "costume";
        o.visible = !hide;
        if (hide) stats.hidden++;
      });
      return stats;
    }
    /* BODYONLY-CLASSIFIER-END */
    /* The body stem of the character on the closet stage: her
       character record's stem when a record is at hand (the
       stage record after a load, else the main viewer's), else
       the roster's stem for her key. */
    function closetBodyStem() {
      var rec = closet.charRecord || S.sessionChar;
      if (rec && rec.stem) return rec.stem;
      var rc = window.DOAX_ROSTER[closet.charKey || S.charKey];
      return rc ? rc.stem : null;
    }
    function closetBodyOnlyActive() {
      return !!closet.bodyOnly && S.title === "doax";
    }
    function closetApplyBodyOnly() {
      if (!closet.group) { closet.bodyOnlyStats = null; return; }
      closet.bodyOnlyStats = closetApplyBodyOnlyToGroup(closet.group, closetBodyStem(), closetBodyOnlyActive());
    }
    /* Sync the toggle button with the stage: the closet is
       DOAX-only and the toggle covers every DOAX character, so
       the button is shown whenever the closet is; the title
       check is the same DOAX guard the closet itself carries.
       Applies the state to the stage group as well, so every
       caller — open, character switch, close, the button
       itself — leaves button, state and model in agreement. */
    function closetSyncBodyOnly() {
      var btn = $("closetBodyOnly");
      if (btn) {
        btn.hidden = S.title !== "doax";
        btn.setAttribute("aria-pressed", closetBodyOnlyActive() ? "true" : "false");
      }
      closetApplyBodyOnly();
    }
    function closetShowModel(glbBytes) {
      /* The shared front correction (closetFrontYaw: Hitomi's
         207 is the reference) is applied to the model group —
         the same one angle for every character, so she opens
         facing the front; the camera framing itself never
         moves per character. Waiting for the measurement here
         costs nothing once it has resolved (it is kicked in
         the background by the rack pass), and on the very
         first open it simply holds the curtain a moment. */
      return closetFrontYaw().then(function (yaw) {
        return closetShowModelFramed(glbBytes, yaw);
      });
    }
    function closetShowModelFramed(glbBytes, yaw) {
      return new Promise(function (resolve, reject) {
        var ab = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength);
        loader.parse(ab, "", function (gltf) {
          /* A costume swap replaces the group but must not
             change how the model is seen (user's instruction,
             2026-12-07): when a stage model already exists,
             the camera position, the orbit target (hence the
             rotation the user dialled in) and the framing
             distance all stay exactly as they were before the
             change — only the costume on the same body in the
             same pose changes. The full front framing below
             runs only for the first model of a stage (a fresh
             open, or a new character, whose openCloset cleared
             the group). */
          var hadGroup = !!closet.group;
          if (closet.group) {
            closet.scene.remove(closet.group);
            disposeGroup(closet.group);
            closet.group = null;
          }
          var group = gltf.scene;
          group.rotation.y = yaw;
          closet.group = group;
          closet.targets = [];
          var seen = new Set();
          group.traverse(function (o) {
            if (!o.isMesh) return;
            o.frustumCulled = false;
            (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (m) {
              if (m && "envMapIntensity" in m) m.envMapIntensity = S.title === "ngb" ? 0.10 : 0.25;
              if (m && S.title === "ngb" && "roughness" in m) m.roughness = 0.55;
            });
            var posAttr = o.geometry.getAttribute("position");
            if (posAttr && !seen.has(posAttr)) {
              seen.add(posAttr);
              var oid = null, holder = o;
              while (holder) {
                var mm = /_obj_(\d+)$/.exec(holder.name || "");
                if (mm) { oid = Number(mm[1]); break; }
                holder = holder.parent;
              }
              closet.targets.push({ pos: posAttr, nor: o.geometry.getAttribute("normal"), oid: oid, count: posAttr.count });
            }
          });
          closet.scene.add(group);
          repairTextures(group, ab, gltf.parser);
          group.updateMatrixWorld(true);   /* the front yaw above must be in the box */
          var box = modelBox(group);
          var f = closetBoxFrame(box);
          if (!hadGroup) {
            var framedCenter = closetStageFrame(closet.camera, box, group);
            /* Centre the orbit on the framing centre actually
               used (the silhouette-centred point, or the box
               centre on the degenerate fallback path, which
               frames through closetFrontFrame and knows nothing
               of the controls). closetStageFrame already syncs
               this itself; the repeat is harmless. */
            if (closet.controls && framedCenter) {
              closet.controls.target.copy(framedCenter);
              closet.controls.update();
            }
          }
          /* On a costume swap (hadGroup) the camera and the
             orbit target are deliberately left untouched — the
             view, rotation and angle stay exactly as they were
             before the change. The lights still re-aim at the
             new model's centre (the same body in the same pose,
             so the centre is the same point in practice). */
          closetAimLights(closet.keyLight, closet.fillLight, closet.rimLight, f.center, f.radius);
          /* 素体だけ: applied last, after framing and lighting
             have seen the whole model exactly as a normal load
             shows it, so the toggle never changes the framing —
             it only hides the costume-origin meshes of the
             group just placed (and is a no-op restore while the
             toggle is off). */
          closetApplyBodyOnly();
          resolve();
        }, reject);
      });
    }
    /* Changing curtain (user's request, 2026-12-07): the two
       stage panels snap shut when a costume load starts — quick,
       matching the 180ms CSS transition — and closetLoadCenter
       performs the model swap only once they are shut, so the
       changeover itself is never seen. The curtain opens again
       the moment the load settles, with no minimum closed time:
       a fast load reverses a close still in flight instead of
       sitting behind a closed curtain. Under reduced motion the
       panels switch instantly and no wait is added either. */
    function closetCurtainClose() {
      var el = $("closetCurtain");
      el.classList.remove("opening");
      el.classList.add("closed");
      var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      return new Promise(function (resolve) { setTimeout(resolve, reduced ? 0 : 190); });
    }
    function closetCurtainOpen() {
      var el = $("closetCurtain");
      el.classList.add("opening");
      el.classList.remove("closed");
    }
    function closetLoadCenter() {
      var item = closet.visible[closet.center];
      if (!item) return;
      var rec = closet.charRecord || S.sessionChar;
      var id = closetResolveId(item, rec);
      if (id === null || id === undefined) return;
      closetBoostThumb(id);
      if (closet.session && closet.charRecord && closet.charRecord.outfit_id === id) return;
      var seq = ++closet.seq;
      closet.session = null;
      closet.blink = null;
      closet.loadBusy = true;
      var curtain = closetCurtainClose();
      closetBuildSession(id).then(function (built) {
        if (!closet.open || seq !== closet.seq) return null;
        var pose = closetStagePose(built.session);
        return Promise.resolve(built.session.bakeFrame(pose.slot, pose.tick, 0)).then(function (glb) {
          if (!closet.open || seq !== closet.seq || !glb) return;
          return curtain.then(function () {
            if (!closet.open || seq !== closet.seq) return;
            return closetShowModel(glb).then(function () {
              if (!closet.open || seq !== closet.seq) return;
              closet.session = built.session;
              closet.charRecord = built.char;
              closet.slot = pose.slot;
              closet.tick = pose.tick;
              closet.blink = built.session.blinks && built.session.blinks.length ? new BlinkTimeline(built.session.blinks) : null;
              closet.lastBlink = -1;
              closet.errLogged = false;
            });
          });
        });
      }).catch(function (e) {
        if (seq === closet.seq) logError("クローゼット", e);
      }).then(function () {
        if (seq === closet.seq) {
          closet.loadBusy = false;
          closetCurtainOpen();
        }
      });
    }
    /* Select a costume by index — the ONLY way a scrollable
       costume becomes the worn one (user's request, 2026-12-07:
       scrolling past the centre must not select; a tap does).
       closet.center is the selected index: it drives the label,
       the favourite star and what closeCloset applies. The
       scroll position (closet.pos) is independent of it. */
    function closetSelect(idx) {
      if (!closet.visible.length) return;
      var clamped = Math.max(0, Math.min(closet.visible.length - 1, idx));
      closet.center = clamped;
      closet.boostCenter = clamped;
      closetSyncCenterUi();
      closetBoostAround(clamped);
      clearTimeout(closet.loadTimer);
      closetLoadCenter();
    }
    /* Switch the closet stage's character (flick left / right):
       the roster's next / previous character takes the stage,
       keeping the currently selected costume when she can wear
       it, else her LAST costume (the same rule closeCloset
       applies when it reflects the change to the main viewer).
       The main viewer is NOT touched here: S.charKey and the
       main session stay as they were until the closet closes.
       Her record is fetched first (a default-outfit build —
       readCharacter resolves -1 to her registered costume and
       returns her whole outfit list), then the list is rebuilt
       around the target costume and the normal centre load
       takes over. */
    function closetSwitchCharacter(dir) {
      if (S.title !== "doax") return;
      var chars = DOAX_CHARS;
      if (!chars || chars.length < 2) return;
      var curKey = closet.charKey || S.charKey;
      var idx = -1;
      for (var i = 0; i < chars.length; i++) if (chars[i].key === curKey) idx = i;
      if (idx < 0) return;
      var next = chars[(idx + dir + chars.length) % chars.length];
      if (!next || next.key === curKey) return;
      var curItem = closet.visible[closet.center];
      var curRec = closet.charRecord || S.sessionChar;
      var keepId = curItem ? closetResolveId(curItem, curRec) : null;
      closet.charKey = next.key;
      closet.charRecord = null;
      closet.session = null;
      closet.blink = null;
      /* The 素体だけ toggle covers every character, so a switch
         simply carries the state onto the new character's model
         (closetSyncBodyOnly re-applies it; the load that follows
         applies it to the new group as well). */
      closetSyncBodyOnly();
      var seq = ++closet.seq;
      closet.loadBusy = true;
      var curtain = closetCurtainClose();
      closetBuildSessionFor(next.key, -1).then(function (built) {
        if (!closet.open || seq !== closet.seq) return null;
        closet.charRecord = built.char;
        var outfits = built.char.outfits || [];
        var targetId = null;
        if (keepId !== null && keepId !== undefined) {
          for (var k = 0; k < outfits.length; k++) if (outfits[k][0] === keepId) targetId = keepId;
        }
        if (targetId === null && outfits.length) targetId = outfits[outfits.length - 1][0];
        closet.items = closetAllItems();
        return curtain.then(function () {
          if (!closet.open || seq !== closet.seq) return;
          closetRebuildList(targetId);
        });
      }).catch(function (e) {
        if (seq === closet.seq) logError("クローゼット", e);
      }).then(function () {
        /* closetRebuildList -> closetLoadCenter supersedes this
           sequence (it bumps closet.seq and owns loadBusy / the
           curtain from there); only a switch that never reached
           the rebuild settles its own flags here. */
        if (seq === closet.seq) {
          closet.loadBusy = false;
          closetCurtainOpen();
        }
      });
    }
    /* Switch the worn costume by one (flick up / down): the
       selection moves to the adjacent costume in the list and
       the strip snaps to it — the flick counterpart of a strip
       tap, through the same closetSelect path. */
    function closetFlickCostume(dir) {
      if (!closet.visible.length) return;
      var target = Math.max(0, Math.min(closet.visible.length - 1, closet.center + dir));
      if (target === closet.center) return;
      closet.snapTo = target;
      closet.vel = 0;
      closetSelect(target);
    }
    /* Blink patching for the closet model: the same
       object-id + vertex-count pairing rule as renderFrame,
       against the closet's own targets. A mismatch skips the
       frame whole rather than writing a guess. */
    function closetPairParts(parts) {
      var byKey = {}, oidSeen = {};
      closet.targets.forEach(function (t) {
        if (t.oid === null || t.oid === undefined) return;
        oidSeen[t.oid] = true;
        var key = t.oid + ":" + t.count;
        (byKey[key] = byKey[key] || []).push(t);
      });
      var pairs = [];
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i];
        if (part.obj === null || part.obj === undefined) return null;
        var q = byKey[part.obj + ":" + part.positions.length];
        if (q && q.length) { pairs.push([part, q.shift()]); continue; }
        if (oidSeen[part.obj]) return null;
      }
      return pairs;
    }
    function closetPatchParts(parts) {
      var pairs = closetPairParts(parts);
      if (!pairs) return;
      pairs.forEach(function (pr) {
        writeAttr(pr[1].pos, pr[0].positions);
        writeAttr(pr[1].nor, pr[0].normals);
      });
    }
    function closetTick(ts) {
      if (!closet.open) return;
      closet.raf = requestAnimationFrame(closetTick);
      try {
        /* strip physics: inertia, then a one-costume snap */
        var n = closet.visible.length;
        if (n) {
          var max = n - 1;
          if (!closet.dragging) {
            if (closet.snapTo !== null && closet.snapTo !== undefined) {
              var diff = closet.snapTo - closet.pos;
              closet.pos += diff * 0.2;
              if (Math.abs(diff) < 0.002) { closet.pos = closet.snapTo; closet.snapTo = null; }
            } else if (closet.vel) {
              closet.pos += closet.vel;
              closet.vel *= 0.94;
              if (closet.pos < 0 || closet.pos > max) {
                closet.pos = Math.max(0, Math.min(max, closet.pos));
                closet.vel = 0;
                closet.snapTo = Math.round(closet.pos);
              } else if (Math.abs(closet.vel) < 0.002) {
                closet.vel = 0;
                closet.snapTo = Math.round(closet.pos);
              }
            }
          }
          /* Scrolling only moves the strip: the costume passing
             through the centre is NOT selected and NOT worn.
             Selection happens only on tap (see closetSelect and
             the tap branch in closetStripBind). Boosting the
             thumbnail queue around the visible centre is still
             useful — it is not a selection. */
          var c = Math.max(0, Math.min(max, Math.round(closet.pos)));
          if (c !== closet.boostCenter) {
            closet.boostCenter = c;
            closetBoostAround(c);
          }
          closetLayoutStrip();
        }
        /* The character stands still: the pose is one baked
           frame and nothing moves it — no procedural breathing /
           weight shift (removed at the user's instruction,
           2026-12-07: the pose did not match across characters
           and the drift only made it bob up and down). The
           session's own blink below is the only motion left. */
        /* Rotation-only camera: apply any drag rotation (with
           damping) before the render. Pan / zoom are disabled
           on the controls themselves, so this can only ever
           change the viewing angle. */
        if (closet.controls) closet.controls.update();
        /* Two-finger swipe in progress: pin the camera to the
           gesture-start snapshot (closet.rotHold, set when the
           second finger landed), so the swipe only switches
           character / costume and the model never rotates.
           Restoring after update() also cancels any damping
           coast left over from the one-finger phase. */
        if (closet.rotHold && closet.camera) {
          closet.camera.position.copy(closet.rotHold.pos);
          if (closet.controls) closet.controls.target.copy(closet.rotHold.target);
          closet.camera.lookAt(closet.rotHold.target);
        }
        /* Camera-follow light, exactly as in the main view:
           while the toggle is on, the key light sits at the
           closet camera and keeps aiming at the framed centre
           (closetAimLights' target). */
        if (settings.lightFollow && closet.keyLight) {
          closet.keyLight.position.copy(closet.camera.position);
          closet.keyLight.target.updateMatrixWorld();
        }
        /* Pose patching: the stage pose is one fixed frame, so
           full bakes happen on blink steps only. */
        if (closet.session) {
          var bw = closet.blink ? closet.blink.weightAt(performance.now()) : 0;
          var blinkChanged = !!closet.blink && Math.abs(bw - closet.lastBlink) >= 0.002;
          if (blinkChanged) {
            closet.lastBlink = bw;
            var parts = null;
            try { parts = closet.session.bakeFrame(closet.slot, closet.tick, bw, true); }
            catch (e) {
              if (!closet.errLogged) { closet.errLogged = true; logError("クローゼットのフレーム生成", e); }
            }
            if (parts && parts.length) closetPatchParts(parts);
          }
        }
        if (closet.renderer) closet.renderer.render(closet.scene, closet.camera);
      } catch (e) { /* keep the closet loop alive; load failures surface via the error log */ }
    }
    function closetLayoutStrip() {
      var strip = $("closetStrip");
      if (!strip.clientHeight) return;
      var step = closetStep();
      for (var i = 0; i < closet.itemEls.length; i++) {
        var el = closet.itemEls[i];
        var d = i - closet.pos;
        /* The strip no longer clips (overflow: visible, so the
           3x costumes can spill out of the column), so items
           further out than this are hidden explicitly instead:
           at 3.4 steps the image is fully off-screen at any
           stage size (the step shrank when the gap tightened,
           so the step count for the same pixel distance grew). */
        if (Math.abs(d) > 3.4) { el.style.display = "none"; continue; }
        el.style.display = "flex";
        var ad = Math.abs(d);
        var scale = Math.max(0.55, 1 - ad * 0.13);
        el.style.transform = "translate(-50%, -50%) translateY(" + (d * step).toFixed(1) + "px) scale(" + scale.toFixed(3) + ")";
        el.style.opacity = Math.max(0.25, 1 - ad * 0.22).toFixed(3);
        el.style.zIndex = String(100 - Math.round(ad * 10));
      }
    }
    /* Rack images are shared by every character (see the rack
       section header): the in-memory key is the costume alone,
       never the character. */
    function closetThumbStoreKey(id) { return S.title + ":" + id; }
    function closetThumbUrl(storeKey) {
      if (!closet.thumbs[storeKey]) return "";
      var cached = closet.urlCache[storeKey];
      /* The cache entry records which blob its URL was minted for:
         a replaced thumb revokes the stale URL instead of leaking
         it (Object URLs were previously created and never freed). */
      if (cached && cached.blob === closet.thumbs[storeKey]) return cached.url;
      if (cached) { try { URL.revokeObjectURL(cached.url); } catch (e) { /* best-effort */ } }
      var url = URL.createObjectURL(closet.thumbs[storeKey]);
      closet.urlCache[storeKey] = { url: url, blob: closet.thumbs[storeKey] };
      return url;
    }
    /* Free every minted rack URL. Called when the strip is rebuilt:
       the rebuild re-requests the URLs it still displays (they are
       re-minted on demand), so everything not on screen is released
       instead of accumulating for the page's lifetime. */
    function closetRevokeThumbUrls() {
      Object.keys(closet.urlCache).forEach(function (k) {
        var entry = closet.urlCache[k];
        try { URL.revokeObjectURL(entry && entry.url ? entry.url : entry); } catch (e) { /* best-effort */ }
      });
      closet.urlCache = {};
    }
    function closetBuildStrip() {
      var strip = $("closetStrip");
      closetRevokeThumbUrls();
      strip.innerHTML = "";
      var rec = closet.charRecord || S.sessionChar;
      closet.itemEls = closet.visible.map(function (item) {
        var el = document.createElement("div");
        el.className = "closet-item";
        var id = closetResolveId(item, rec);
        var blob = id !== null && id !== undefined ? closet.thumbs[closetThumbStoreKey(id)] : null;
        if (blob) {
          var img = document.createElement("img");
          img.src = closetThumbUrl(closetThumbStoreKey(id));
          img.alt = item.label;
          img.draggable = false;
          el.appendChild(img);
        } else {
          var num = document.createElement("span");
          num.className = "closet-num";
          num.textContent = pad(item.num, 3);
          el.appendChild(num);
        }
        strip.appendChild(el);
        return el;
      });
    }
    function closetApplyThumb(id) {
      if (!closet.open || !closet.thumbs[closetThumbStoreKey(id)]) return;
      var rec = closet.charRecord || S.sessionChar;
      for (var i = 0; i < closet.visible.length; i++) {
        if (closetResolveId(closet.visible[i], rec) !== id) continue;
        var el = closet.itemEls[i];
        if (!el || el.querySelector("img")) continue;
        var num = el.querySelector(".closet-num");
        if (num) num.remove();
        var img = document.createElement("img");
        img.src = closetThumbUrl(closetThumbStoreKey(id));
        img.alt = closet.visible[i].label;
        img.draggable = false;
        el.appendChild(img);
      }
    }
    /* The favourites-only toggle is an icon-only star button:
       its glyph and aria-pressed both carry the state (☆ off /
       ★ on), mirroring the favourite star in the foot. */
    function closetSyncFavOnly() {
      var on = favFilterOn("costume");
      var b = $("closetFavOnly");
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.textContent = on ? "★" : "☆";
    }
    function closetSyncCenterUi() {
      var item = closet.visible[closet.center];
      $("closetLabel").textContent = item ? item.label : "";
      var favs = favSet(settings.favCostume, S.title + ":" + (closet.charKey || S.charKey));
      var on = !!(item && favs[item.key]);
      var star = $("closetStar");
      star.setAttribute("aria-pressed", on ? "true" : "false");
      star.textContent = on ? "★" : "☆";
    }
    function closetRebuildList(preferId) {
      closet.visible = closetVisibleItems();
      var idx = -1;
      if (preferId !== null && preferId !== undefined) {
        var rec = closet.charRecord || S.sessionChar;
        for (var i = 0; i < closet.visible.length; i++) {
          if (closetResolveId(closet.visible[i], rec) === preferId) { idx = i; break; }
        }
      }
      if (idx < 0) idx = Math.max(0, Math.min(closet.center, closet.visible.length - 1));
      closet.center = idx;
      closet.boostCenter = idx;
      closet.pos = idx;
      closet.vel = 0;
      closet.snapTo = null;
      closetBuildStrip();
      closetSyncCenterUi();
      closetLayoutStrip();
      closetLoadCenter();
    }
    function openCloset() {
      /* DOAX-only (user's instruction, 2026-12-07): guard here
         as well as hiding the button, so no other path (a stale
         click, a future caller) can open it for another title. */
      if (S.title !== "doax") return;
      if (closet.open || !S.sessionChar || S.busy || !loader) return;
      /* Stop the main view's playback if it is running
         (user's instruction, 2026-12-07): the main view stays
         paused at the frame it was showing while the closet
         is open and after it closes. The closet's own pose is
         its stage pose — the character's registered initial
         pose, else Ayane's 207 (see closetStagePose) — not
         whatever frame the main view happens to show. */
      if (S.playing) {
        setPlaying(false);
        if (S.playing) { S.playing = false; updateControlStates(); }
      }
      closePanels();
      closeDialog();
      closetInitRenderer();
      var key = S.title + ":" + S.charKey;
      if (closet.forKey !== key) {
        closet.forKey = key;
        if (closet.group) {
          closet.scene.remove(closet.group);
          disposeGroup(closet.group);
          closet.group = null;
        }
        closet.session = null;
        closet.charRecord = null;
        closet.blink = null;
      }
      closet.charKey = S.charKey;
      closet.items = closetAllItems();
      closet.rotHold = null;
      closet.open = true;
      S.closetOpen = true;
      $("closet").hidden = false;
      closetSyncFavOnly();
      closetSyncBodyOnly();
      closetApplyLighting();
      closetResize();
      closetRebuildList(S.sessionChar.outfit_id);
      closet.raf = requestAnimationFrame(closetTick);
      closetEnsureThumbs();
    }
    function closeCloset(suppressApply) {
      if (!closet.open) return;
      /* 素体だけ never outlives the closet: reset it while the
         group is still at hand, so the stage group is left whole
         and the next open starts from the full costume view. */
      closet.bodyOnly = false;
      closetSyncBodyOnly();
      closet.open = false;
      S.closetOpen = false;
      cancelAnimationFrame(closet.raf);
      clearTimeout(closet.loadTimer);
      clearTimeout(closet.wheelTimer);
      $("closet").hidden = true;
      /* Reset the curtain instantly while the screen is hidden,
         so the next open never starts behind a closed curtain
         (a load interrupted by the close may still settle later;
         its open call is then a no-op). */
      var curtainEl = $("closetCurtain");
      curtainEl.classList.add("instant");
      curtainEl.classList.remove("closed");
      void curtainEl.offsetWidth;
      curtainEl.classList.remove("instant");
      /* Closing applies the selected costume to the main viewer
         (agreed behaviour A: no separate confirm step). The main
         view's motion, frame position and camera are the outfit
         change's own business, exactly as with the rail steppers
         that share changeOutfit. A forced close (suppressApply —
         the title is being switched away from DOAX) skips the
         apply: the outfit belongs to the outgoing title. */
      var item = closet.visible[closet.center];
      if (!suppressApply && item) {
        var ckey = closet.charKey || S.charKey;
        if (ckey !== S.charKey) {
          /* The character was changed inside the closet (stage
             flick): closing reflects her to the main viewer.
             The outfit is the one selected in the closet when
             she can wear it — by construction it comes from her
             own list — and falls back to her LAST costume when
             it is not hers. One character load carries both. */
          var recC = closet.charRecord || S.sessionChar;
          var selId = closetResolveId(item, recC);
          var outfitsC = recC && recC.outfits ? recC.outfits : [];
          var targetIdC = null;
          if (selId !== null && selId !== undefined) {
            for (var oi = 0; oi < outfitsC.length; oi++) if (outfitsC[oi][0] === selId) targetIdC = selId;
          }
          if (targetIdC === null && outfitsC.length) targetIdC = outfitsC[outfitsC.length - 1][0];
          var entryC = DOAX_CHARS.filter(function (c) { return c.key === ckey; })[0];
          if (entryC) {
            S.pendingState = null;   /* a closet pick supersedes any pending state restore, like selectChar */
            S.charKey = entryC.key;
            settings.lastChar.doax = entryC.key;
            saveSettings();
            loadDoaxCharacter(entryC.key, targetIdC === null ? undefined : targetIdC);
          }
        } else if (S.sessionChar) {
          var id = closetResolveId(item, closet.charRecord || S.sessionChar);
          if (id !== null && id !== undefined && id !== S.sessionChar.outfit_id) changeOutfit(id);
        }
      }
    }
    $("railCloset").addEventListener("click", openCloset);
    $("railSaveDefault").addEventListener("click", saveDefaultPose);
    $("railCopyInfo").addEventListener("click", copyCurrentInfo);
    $("closetClose").addEventListener("click", function () { closeCloset(); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && closet.open) closeCloset();
    });
    $("closetStar").addEventListener("click", function () {
      var item = closet.visible[closet.center];
      if (!item) return;
      var favs = favSet(settings.favCostume, S.title + ":" + (closet.charKey || S.charKey));
      var wasFav = !!favs[item.key];
      if (wasFav) delete favs[item.key]; else favs[item.key] = true;
      saveSettings();
      closetSyncCenterUi();
      updateControlStates();
      /* With the favourites-only filter on, un-starring the
         selected costume removes it from the rack. */
      if (wasFav && favFilterOn("costume")) closetRebuildList(null);
    });
    $("closetFavOnly").addEventListener("click", function () {
      var on = !favFilterOn("costume");
      setFavFilter("costume", on);
      closetSyncFavOnly();
      updateControlStates();
      var recF = closet.charRecord || S.sessionChar;
      closetRebuildList(recF ? recF.outfit_id : null);
    });
    $("closetBodyOnly").addEventListener("click", function () {
      /* The closet is DOAX-only; keep the same title guard here
         so no other path can toggle the state for another
         title. Every DOAX character is in scope. */
      if (S.title !== "doax") return;
      closet.bodyOnly = !closet.bodyOnly;
      closetSyncBodyOnly();
    });
    (function closetStripBind() {
      var strip = $("closetStrip");
      var drag = null;
      strip.addEventListener("pointerdown", function (e) {
        if (!closet.visible.length) return;
        try { strip.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        drag = { y: e.clientY, lastY: e.clientY, t: Date.now(), moved: 0 };
        closet.dragging = true;
        closet.snapTo = null;
        closet.vel = 0;
      });
      strip.addEventListener("pointermove", function (e) {
        if (!drag) return;
        var dy = e.clientY - drag.lastY;
        drag.lastY = e.clientY;
        drag.moved += Math.abs(dy);
        var d = -dy / closetStep();
        closet.pos += d;
        closet.vel = closet.vel * 0.65 + d * 0.35;
        var max = closet.visible.length - 1;
        if (closet.pos < -0.6) closet.pos = -0.6;
        if (closet.pos > max + 0.6) closet.pos = max + 0.6;
      });
      function endDrag(e) {
        if (!drag) return;
        var wasTap = drag.moved < 6 && Date.now() - drag.t < 350;
        drag = null;
        closet.dragging = false;
        var max = closet.visible.length - 1;
        if (wasTap) {
          var rect = strip.getBoundingClientRect();
          var idx = Math.round(closet.pos + (e.clientY - (rect.top + rect.height / 2)) / closetStep());
          var target = Math.max(0, Math.min(max, idx));
          closet.snapTo = target;
          closet.vel = 0;
          /* A tap is the only scroll-strip gesture that selects:
             centre the tapped costume AND make it the worn one. */
          closetSelect(target);
        } else if (Math.abs(closet.vel) < 0.02) {
          closet.snapTo = Math.max(0, Math.min(max, Math.round(closet.pos)));
          closet.vel = 0;
        }
        /* otherwise the inertia in closetTick carries the strip
           and snaps when it decays */
      }
      strip.addEventListener("pointerup", endDrag);
      strip.addEventListener("pointercancel", function () {
        drag = null;
        closet.dragging = false;
        closet.vel = 0;
        closet.snapTo = Math.max(0, Math.min(closet.visible.length - 1, Math.round(closet.pos)));
      });
      strip.addEventListener("wheel", function (e) {
        if (!closet.visible.length) return;
        e.preventDefault();
        closet.snapTo = null;
        closet.vel = 0;
        var max = closet.visible.length - 1;
        closet.pos = Math.max(0, Math.min(max, closet.pos + e.deltaY / closetStep() * 0.45));
        clearTimeout(closet.wheelTimer);
        closet.wheelTimer = setTimeout(function () {
          closet.snapTo = Math.max(0, Math.min(closet.visible.length - 1, Math.round(closet.pos)));
        }, 140);
      }, { passive: false });
    })();

    /* ---------- closet rack images (pre-rendered, shared) ----------
       Every costume's rack image is rendered ahead of time, in
       the background, and cached — never at display time. The
       images are NOT per character (user's instructions,
       2026-12-07): a costume is one entry in the game's global
       wardrobe pool (the outfit id IS the pool's item number,
       shared by every character who can wear it), so one image
       serves every character. Each image is rendered from
       Ayane — her session, her own 207, her variant of the
       costume — with her body hidden, and the cache key is the
       costume alone (cthumb3 namespace: ISO + item, no
       character). A costume Ayane cannot wear (her wearer bit
       is set in none of its variants, so it never appears in
       her wardrobe catalog) is a generation target too
       (user's instruction, 2026-12-07): the pass discovers the
       full wardrobe union across every DOAX character, reports
       the Ayane-uncovered numbers to this space's server-side
       storage (reportUncoveredCostumes, via the bridge — so
       Muse can read the list back in plain form), and renders
       each such costume from a character who CAN wear it, in
       the same composition as the rest of the rack — the
       shared front correction (Hitomi's 207) and the one fixed
       frame captured from Ayane's own render (see the
       preparation in closetEnsureThumbs) — so its image lines
       up with Ayane's at the same size and height and is
       shared by every character exactly like the others. The
       images are ALSO kept as assets of this space (server-side
       blob storage; user's explicit permission, 2026-12-07 —
       see the "space assets" block below): the on-device store
       is now a working cache in front of that kept set, not
       the only copy. The retired namespaces (cthumb1: per-character images;
       cthumb2: wearer renders in the wearer's own 207, before
       the pose became Ayane's 207 for everyone) are deleted
       once by the pass before it regenerates (see
       closetPurgeOldThumbs).
       The pass runs once per ISO (kicked from
       updateControlStates when a character view settles, and
       again from openCloset) and works a priority queue: the
       costume the main viewer wears (the closet's opening
       centre) first, then outward by number distance, with the
       closet's current centre boosted to the front as the user
       flicks — the images around what is on screen are never
       stuck behind the far end of the list. Stored images are
       reused from the on-device cache store as-is and are
       never re-rendered (their own IndexedDB "thumbs" store
       since v3, fully outside the converted cache's index /
       eviction / clear — clearing the converted cache from
       設定 leaves these untouched). All costumes render front-on at one
       fixed frame — Ayane's own displayed box — so size and
       height line up down the rack. DOAX bakes body and costume
       as separate GLB parts (body nodes carry the character
       stem, costume nodes the costume's title), so the body is
       hidden and only the costume's shape stays: the
       transparent mannequin. */
    var thumbRt = null;
    function closetThumbRenderer() {
      if (thumbRt) return thumbRt;
      var r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      r.setPixelRatio(1.5);
      /* 504x756 at 1.5x = a 756x1134 backing store: the rack
         images display at 3x the rack column's width (up to
         ~1050px tall on the widest column), so they render at
         double the original 252x378 to stay sharp at that size. */
      r.setSize(504, 756, false);
      r.toneMapping = THREE.LinearToneMapping;
      r.toneMappingExposure = 1.0;
      if ("outputColorSpace" in r && THREE.SRGBColorSpace) r.outputColorSpace = THREE.SRGBColorSpace;
      else if (THREE.sRGBEncoding) r.outputEncoding = THREE.sRGBEncoding;
      var sc = new THREE.Scene();
      /* The rack images are lit by the main viewer's rig too
         (same instruction as the stage: the closet's lighting
         matches the main view) — the same RoomEnvironment IBL
         and the same four lights, with the current values
         pushed in at every render (see closetRenderThumb). */
      try {
        var pmrem = new THREE.PMREMGenerator(r);
        var roomEnv = new THREE.RoomEnvironment();
        sc.environment = pmrem.fromScene(roomEnv, 0.04).texture;
        pmrem.dispose();
        if (roomEnv.dispose) roomEnv.dispose();
      } catch (e) { /* environment is optional */ }
      var key = new THREE.DirectionalLight(0xfff1dd, 3.0);
      sc.add(key); sc.add(key.target);
      var fill = new THREE.DirectionalLight(0xdfe8ff, 0.0);
      sc.add(fill); sc.add(fill.target);
      var rim = new THREE.DirectionalLight(0xffe3b3, 0.0);
      sc.add(rim); sc.add(rim.target);
      var amb = new THREE.AmbientLight(0xffffff, 0.8);
      sc.add(amb);
      thumbRt = { renderer: r, scene: sc, camera: new THREE.PerspectiveCamera(40, 504 / 756, 0.01, 200), key: key, fill: fill, rim: rim, ambient: amb };
      /* A lost thumbnail context drops the shared renderer so the
         next render rebuilds it instead of producing blank images. */
      watchContextLoss(r, "サムネイル生成", function () { thumbRt = null; });
      return thumbRt;
    }
    function closetRenderThumb(built, frame) {
      var session = built.session;
      var slot = closetStandSlot(session);
      return Promise.resolve(session.bakeFrame(slot, 0, 0)).then(function (glb) {
        if (!glb) return null;
        var rt = closetThumbRenderer();
        return new Promise(function (resolve) {
          var ab = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
          loader.parse(ab, "", function (gltf) {
            var group = gltf.scene;
            /* The same shared front correction as the stage
               (Hitomi's 207 is the reference), so the rack
               images face the same front the stage opens at. */
            group.rotation.y = closetFront.yaw || 0;
            var done = function (blob) {
              rt.scene.remove(group);
              disposeGroup(group);
              resolve(blob);
            };
            try {
              group.traverse(function (o) {
                if (!o.isMesh) return;
                o.frustumCulled = false;
                (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (m) {
                  if (m && "envMapIntensity" in m) m.envMapIntensity = S.title === "ngb" ? 0.10 : 0.25;
                  if (m && S.title === "ngb" && "roughness" in m) m.roughness = 0.55;
                });
              });
              if (S.title === "doax" && built.char && built.char.stem) {
                var prefix = built.char.stem + "_obj_";
                group.traverse(function (o) {
                  if (!o.isMesh) return;
                  var holder = o;
                  while (holder) {
                    if ((holder.name || "").indexOf(prefix) === 0) { o.visible = false; break; }
                    holder = holder.parent;
                  }
                });
              }
              rt.scene.add(group);
              /* The repair path swaps in replacement images
                 asynchronously; the one-shot render must wait
                 until every replacement has actually decoded,
                 or the rack image keeps the broken texture's
                 blank material (the old fixed 80 ms wait lost
                 that race on slower devices and the bad image
                 was then cached and kept server-side). A long
                 safety cap keeps a pathological decode hang
                 from stalling the item past its watchdog. */
              var repairDone = Promise.race([
                Promise.resolve(repairTextures(group, ab, gltf.parser)).catch(function () { /* best-effort */ }),
                new Promise(function (res) { setTimeout(res, 10000); })
              ]);
              repairDone.then(function () {
                try {
                  group.updateMatrixWorld(true);
                  var f = frame || closetBoxFrame(modelBox(group));
                  /* The first render of a pass fixes the frame
                     every later costume of the pass renders at
                     (see closet.thumbFrame). */
                  if (!frame) closet.thumbFrame = f;
                  closetFrontFrame(rt.camera, f.center, f.radius);
                  applyLightingValues({ key: rt.key, fill: rt.fill, rim: rt.rim, ambient: rt.ambient }, rt.scene, mainLightingValues());
                  closetAimLights(rt.key, rt.fill, rt.rim, f.center, f.radius);
                  rt.renderer.render(rt.scene, rt.camera);
                  rt.renderer.domElement.toBlob(function (blob) { done(blob); }, "image/png");
                } catch (e) { done(null); }
              });
            } catch (e) { done(null); }
          }, function () { resolve(null); });
        });
      }).catch(function () { return null; });
    }
    var closetGen = { key: null, running: false, done: false, queue: [], purged: false, wearerById: {}, reportedKey: null, statusIsoKey: null, statusTitle: null, statusTotalIds: null, statusGenerated: 0, statusCached: 0, statusFailed: 0, statusCompletedAt: null, statusLastSentAt: 0, statusTimer: null, serverAssets: null, uploadChain: null };
    /* Share the Ayane-uncovered costume numbers (the ones that
       used to stay number-only) with Muse: they are recorded
       in this space's server-side storage through the bridge
       (reportUncoveredCostumes), where listUncoveredCostumes
       reads them back as a plain list. Fire-and-forget, once
       per ISO per page session — a failed send never breaks
       generation, and the next ISO's pass reports its own set. */
    function closetReportUncovered(isoKey, items) {
      if (!isoKey || !items.length) return;
      if (closetGen.reportedKey === isoKey) return;
      closetGen.reportedKey = isoKey;
      var bridge = serverLogBridge();
      if (!bridge || !bridge.reportUncovered) return;
      try {
        var sent = bridge.reportUncovered(isoKey, items);
        if (sent && sent.catch) sent.catch(function () { /* ignore */ });
      } catch (ignore) { /* sharing must never break the viewer */ }
    }
    /* Report the generation pass's progress to this space's
       server-side storage (reportClosetGenerationStatus, via
       the bridge), so Muse can read back through
       listClosetGenerationStatus whether every rack image is
       done — the total target count, how many were newly
       generated, how many came from the on-device cache, how
       many failed, which costume numbers are still
       ungenerated, and the completion time. Called during the
       pass as well as at its end: non-forced calls are
       throttled to at most one send every 3 seconds (a
       trailing send carries the latest counts), forced calls
       (pass start / completion) go immediately. Fire-and-
       forget — a failed send never breaks generation. */
    function closetReportGenerationStatus(force) {
      if (!closetGen.statusIsoKey || !closetGen.statusTotalIds) return;
      var now = Date.now();
      if (!force) {
        if (now - (closetGen.statusLastSentAt || 0) < 3000) {
          if (!closetGen.statusTimer) {
            closetGen.statusTimer = setTimeout(function () {
              closetGen.statusTimer = null;
              closetReportGenerationStatus(true);
            }, 3000);
          }
          return;
        }
      } else if (closetGen.statusTimer) {
        clearTimeout(closetGen.statusTimer);
        closetGen.statusTimer = null;
      }
      closetGen.statusLastSentAt = now;
      var title = closetGen.statusTitle || "doax";
      var pending = [];
      (closetGen.statusTotalIds || []).forEach(function (id) {
        if (!closet.thumbs[title + ":" + id]) pending.push(id);
      });
      var bridge = serverLogBridge();
      if (!bridge || !bridge.reportGenerationStatus) return;
      try {
        var sent = bridge.reportGenerationStatus({
          isoKey: closetGen.statusIsoKey,
          total: (closetGen.statusTotalIds || []).length,
          generated: closetGen.statusGenerated || 0,
          cached: closetGen.statusCached || 0,
          failed: closetGen.statusFailed || 0,
          pendingIds: pending,
          completedAt: closetGen.statusCompletedAt || null
        });
        if (sent && sent.catch) sent.catch(function () { /* ignore */ });
      } catch (ignore) { /* sharing must never break the viewer */ }
    }
    /* ---------- closet rack images as space assets ----------
       With the user's explicit permission (2026-12-07), the
       generated rack images are kept as assets of this space
       (server-side blob storage, via the bridge's
       listClosetImages / saveClosetImage) — not only in the
       device's local cache. The kept set is the single store
       shared by every entry point: the generation pass runs
       the same whether it was kicked from the main viewer's
       settle or from opening the closet, and both read and
       write this same set. At pass preparation the client
       loads the kept set's index (costume number -> URL) into
       closetGen.serverAssets; an item the device does not
       hold is fetched from the asset before any session is
       built, and only a costume missing from BOTH stores is
       generated. Every newly generated image is uploaded
       (closetUploadThumb, serialized so hundreds of uploads
       never flood at once), and an image satisfied from the
       local cache that the space does not hold yet is
       backfilled the same way — so one full pass leaves the
       complete set kept space-side, later passes and other
       devices reuse it as-is, and clearing the device cache
       no longer loses the set. All of it is best-effort:
       without the bridge or on any failure the pass behaves
       exactly as the local-cache-only pass did. */
    function closetUploadThumb(id, blob) {
      var isoKey = closetGen.statusIsoKey;
      if (!isoKey || !blob) return;
      if (closetGen.serverAssets && closetGen.serverAssets[id]) return;
      if (!closetGen.serverAssets) closetGen.serverAssets = {};
      /* Mark optimistically so parallel items never upload the
         same costume twice; a failed upload unmarks, and the
         next pass's backfill retries it. */
      closetGen.serverAssets[id] = "uploading";
      var bridge = serverLogBridge();
      if (!bridge || !bridge.saveClosetImage) { delete closetGen.serverAssets[id]; return; }
      var run = function () {
        return bridge.saveClosetImage(isoKey, id, blob).then(function (ok) {
          /* The bridge never rejects (it reports failure as false,
             including the server's { recorded: false } result), so
             only a true success may mark the costume kept; anything
             else unmarks it so the next pass's backfill retries. */
          if (ok) closetGen.serverAssets[id] = "kept";
          else delete closetGen.serverAssets[id];
        }, function () {
          delete closetGen.serverAssets[id];
        });
      };
      closetGen.uploadChain = (closetGen.uploadChain || Promise.resolve()).then(run, run);
    }
    /* Fetch one kept asset's image bytes. Resolves null on any
       failure, so the caller falls back to generating. */
    function closetFetchServerThumb(id) {
      var url = closetGen.serverAssets && closetGen.serverAssets[id];
      /* Only a real URL counts (the map also carries the
         "uploading" / "kept" marks closetUploadThumb leaves). */
      if (!url || typeof url !== "string" || url.indexOf("/") < 0) return Promise.resolve(null);
      return fetch(url).then(function (r) {
        if (!r.ok) throw new Error("asset fetch " + r.status);
        return r.blob();
      }).then(function (blob) {
        return blob && blob.size ? blob : null;
      }).catch(function () { return null; });
    }
    /* Delete the retired rack images (the cthumb1 namespace:
       one image per character × costume, each in that
       character's pose; and cthumb2: shared images, but the
       Ayane-uncovered costumes rendered in the wearer's own
       207, before the pose became Ayane's 207 for everyone)
       once, before the shared pass regenerates the set on the
       Ayane-207 basis (user's instructions, 2026-12-07: the
       proliferated cache is wiped and rebuilt shared, and the
       pose is Ayane's 207 initial values for every character).
       Best-effort: a failure here never blocks generation —
       the cthumb3 namespace is separate, so a leftover entry
       is simply never read again. Only cthumb1 / cthumb2 keys
       are touched; the converted cache's entries share the
       store and are left alone. */
    function closetPurgeOldThumbs() {
      if (closetGen.purged) return Promise.resolve();
      closetGen.purged = true;
      return idbOpen().then(function (db) {
        return new Promise(function (res) {
          try {
            var tx = db.transaction("thumbs", "readwrite");
            var store = tx.objectStore("thumbs");
            if (!store.getAllKeys) { res(); return; }
            var req = store.getAllKeys();
            req.onsuccess = function () {
              (req.result || []).forEach(function (k) {
                if (typeof k === "string" && (k.indexOf("cthumb1|") === 0 || k.indexOf("cthumb2|") === 0)) store.delete(k);
              });
            };
            tx.oncomplete = function () { res(); };
            tx.onerror = function () { res(); };
          } catch (e) { res(); }
        });
      }).catch(function () { /* cache maintenance is best-effort */ });
    }
    /* Pull one costume's rack image to the front of the
       generation queue: what the user is looking at renders
       next, not whenever its number comes up. Kicks the pass
       when it is idle. */
    function closetBoostThumb(id) {
      if (id === null || id === undefined) return;
      if (closet.thumbs[closetThumbStoreKey(id)]) return;
      var q = closetGen.queue;
      var i = q.indexOf(id);
      if (i > 0) { q.splice(i, 1); q.unshift(id); }
      if (!closetGen.running) closetEnsureThumbs();
    }
    /* Boost the closet's centred costume and its neighbours —
       neighbours first, the centre last, so the centre ends up
       at the very front of the queue. */
    function closetBoostAround(centerIdx) {
      var rec = closet.charRecord || S.sessionChar;
      [centerIdx + 1, centerIdx - 1, centerIdx].forEach(function (i) {
        var item = closet.visible[i];
        if (item) closetBoostThumb(closetResolveId(item, rec));
      });
    }
    function closetEnsureThumbs() {
      if (S.title !== "doax") return;   /* closet is DOAX-only */
      if (!S.sessionChar || !S.discs[S.title] || typeof THREE === "undefined" || !loader) return;
      /* The pass is per ISO, not per character: the image set
         is shared by every character (see the section header),
         so switching characters never restarts or repeats it. */
      var key = S.title + ":" + (isoKeyOf(S.title) || "");
      if (closetGen.key === key && (closetGen.running || closetGen.done)) return;
      if (closetGen.running) {
        /* A pass for another ISO is mid-flight: retarget it —
           it sees the new key at its next step, stops, and
           this call's pass takes over. */
        closetGen.key = key;
        return;
      }
      closetGen.key = key;
      closetGen.done = false;
      closetGen.running = true;
      closet.thumbFrame = null;
      var genTitle = S.title, genIso = isoKeyOf(S.title);
      closetGen.statusIsoKey = genIso;
      closetGen.statusTitle = genTitle;
      closetGen.statusTotalIds = null;
      closetGen.statusGenerated = 0;
      closetGen.statusCached = 0;
      closetGen.statusFailed = 0;
      closetGen.statusCompletedAt = null;
      closetGen.statusLastSentAt = 0;
      closetGen.serverAssets = null;
      closetGen.uploadChain = null;
      if (closetGen.statusTimer) { clearTimeout(closetGen.statusTimer); closetGen.statusTimer = null; }
      var focusId = S.sessionChar.outfit_id;
      var logged = false;
      var seed = null;   /* Ayane's default-outfit session, reused for its own costume */
      /* Per-item watchdog: one costume's work (cache read,
         session build, GLB parse, canvas capture) can fail by
         never settling at all — a GLTFLoader parse that calls
         neither its load nor its error callback, or a toBlob
         that never calls back after a WebGL context loss.
         Without a deadline the pass froze silently at that
         costume: running stayed true, no failure was counted,
         no next step was ever scheduled, and every later kick
         (app open, character settle, closet open) no-opped
         against the stuck pass, so the set never finished
         (observed 2026-12-07: 5 of 328 generated, then no
         progress and 0 failures). Each item now gets a
         deadline; a missed deadline counts as a failure, the
         shared thumb renderer is reset (a wedged render can
         leave its model standing in the thumb scene, where it
         would leak into every later image), and the item is
         retried from the tail of the queue a bounded number
         of times per pass. Items still missing when the queue
         drains keep the pass un-done, so the next kick resumes
         with exactly the missing costumes instead of the pass
         claiming a completion it did not reach. */
      var CLOSET_ITEM_DEADLINE_MS = 60000;
      var CLOSET_MAX_ATTEMPTS = 3;
      var attempts = {};
      function resetThumbRenderer() {
        if (!thumbRt) return;
        try { if (thumbRt.scene && thumbRt.scene.environment && thumbRt.scene.environment.dispose) thumbRt.scene.environment.dispose(); } catch (e) { /* best-effort */ }
        try { thumbRt.renderer.dispose(); } catch (e) { /* best-effort */ }
        try { if (thumbRt.renderer.forceContextLoss) thumbRt.renderer.forceContextLoss(); } catch (e) { /* best-effort */ }
        thumbRt = null;
      }
      function step() {
        if (closetGen.key !== key) { closetGen.running = false; closetEnsureThumbs(); return; }
        /* Paused only while the page is hidden or the main
           viewer is mid-conversion; the closet's own centre
           loads no longer stall the pass (they used to, which
           froze generation exactly while the user was trying
           costumes on). */
        if (document.hidden || S.busy) { setTimeout(step, 900); return; }
        var id;
        while (closetGen.queue.length) {
          id = closetGen.queue.shift();
          if (!closet.thumbs[genTitle + ":" + id]) break;
          id = undefined;
        }
        if (id === undefined) {
          closetGen.running = false;
          /* Pass finished: stamp the completion time only
             when nothing is left ungenerated (a failed costume
             stays in the pending list and the status stays
             uncompleted), then send the final status. The
             pass counts as done only then too: with costumes
             still missing it stays un-done, so the next kick
             (app open, character settle, closet open) starts
             a fresh pass whose queue holds exactly the missing
             ones — the queue builder skips every costume that
             already holds an image. */
          if (closetGen.statusTotalIds) {
            var stillPending = closetGen.statusTotalIds.some(function (tid) { return !closet.thumbs[genTitle + ":" + tid]; });
            if (!stillPending) {
              closetGen.done = true;
              closetGen.statusCompletedAt = new Date().toISOString();
            }
            closetReportGenerationStatus(true);
          } else {
            closetGen.done = true;
          }
          return;
        }
        processItem(id);
      }
      /* One costume's turn: cache read, then (on a miss) the
         session build and render. Every exit — success,
         failure, rejection, or the watchdog deadline above —
         funnels through settle()/itemFailed exactly once, and
         itemFailed always schedules the next step, so no
         single costume can end the pass by hanging or by
         throwing down an unhandled path. */
      function processItem(id) {
        var storeKey = genTitle + ":" + id;
        var tk = genIso ? "cthumb3|" + genTitle + "|" + genIso + "|" + id : null;
        var finished = false;
        var deadline = setTimeout(function () {
          if (finished) return;
          finished = true;
          resetThumbRenderer();
          itemFailed(id, new Error("衣装 " + id + " の画像生成がタイムアウトしました"));
        }, CLOSET_ITEM_DEADLINE_MS);
        function settle() {
          if (finished) return false;
          finished = true;
          clearTimeout(deadline);
          return true;
        }
        function itemFailed(failedId, err) {
          attempts[failedId] = (attempts[failedId] || 0) + 1;
          if (attempts[failedId] < CLOSET_MAX_ATTEMPTS && !closet.thumbs[genTitle + ":" + failedId]) {
            /* Retry later in this same pass, behind everything
               still waiting: one transient failure — or one
               wedged render — must not cost the costume its
               image while the rest of the set is still coming. */
            closetGen.queue.push(failedId);
          } else {
            closetGen.statusFailed++;
          }
          if (err && !logged) { logged = true; logError("クローゼットの画像生成", err); }
          closetReportGenerationStatus(false);
          setTimeout(step, 30);
        }
        var have = tk ? idbThumbGet(tk) : Promise.resolve(null);
        have.then(function (blob) {
          if (blob) {
            /* Stored image reused as-is: no session build, no
               render, no pacing delay — a fully cached set
               fills the rack as fast as the reads return, for
               every character. The next step is scheduled
               BEFORE the display update, and the update itself
               is guarded: a display-side error must never kill
               the pass and leave the rest of the set to be
               "generated at display time". */
            if (!settle()) return;
            closet.thumbs[storeKey] = blob;
            closetGen.statusCached++;
            /* Backfill: an image only this device holds is
               uploaded to the space assets, so the kept set
               completes space-side too (no-op when the space
               already holds it). */
            closetUploadThumb(id, blob);
            closetReportGenerationStatus(false);
            setTimeout(step, 0);
            if (closetGen.key === key) { try { closetApplyThumb(id); } catch (e) { /* display only */ } }
            return;
          }
          /* Not on this device: a kept space asset is reused
             as-is before any session is built — fetched into
             memory and into the local cache, counted with the
             cached images. Only a costume missing from both
             stores falls through to generation below. */
          return closetFetchServerThumb(id).then(function (serverBlob) {
            if (serverBlob) {
              if (!settle()) return;
              closet.thumbs[storeKey] = serverBlob;
              closetGen.statusCached++;
              if (tk) idbThumbPut(tk, serverBlob).catch(function () { /* cache is best-effort */ });
              closetReportGenerationStatus(false);
              setTimeout(step, 0);
              if (closetGen.key === key) { try { closetApplyThumb(id); } catch (e) { /* display only */ } }
              return;
            }
            return generateItem();
          });
        }).then(null, function (e) {
          /* Rejections from the chain above (the server-thumb
             fetch and generateItem itself) land here: the
             two-argument .then on `have` never saw them, so a
             failure there used to escape as an unhandled
             rejection and the item hung until the watchdog.
             generateItem is declared INSIDE processItem on
             purpose: it closes over this item's id / storeKey /
             tk / settle / itemFailed. It previously sat outside
             as a sibling, where every one of those names was
             undefined and any costume missing from both caches
             died with a ReferenceError instead of generating. */
          if (!settle()) return;
          itemFailed(id, e || null);
        });
        function generateItem() {
          /* Ayane's costumes build from Ayane; a costume she
             cannot wear builds from the character who can (the
             pass's wearer map) — closetRenderThumb hides THAT
             character's body by her own stem and frames the
             render on the shared Ayane-basis frame, so the
             result is the same composition as every other
             rack image and is shared under the costume's own
             key like the rest. */
          var wearerKey = closetGen.wearerById[id] || "ayane";
          var build = (seed && seed.char && seed.char.outfit_id === id)
            ? Promise.resolve(seed) : closetBuildSessionFor(wearerKey, id);
          return build.then(function (built) {
            return closetRenderThumb(built, closet.thumbFrame);
          }).then(function (blob2) {
            if (!settle()) return;
            if (blob2) {
              closet.thumbs[storeKey] = blob2;
              closetGen.statusGenerated++;
              if (tk) idbThumbPut(tk, blob2).catch(function () { /* cache is best-effort */ });
              /* Keep the newly generated image as a space
                 asset too, so it never needs generating again
                 (fire-and-forget; see closetUploadThumb). */
              closetUploadThumb(id, blob2);
              closetReportGenerationStatus(false);
              setTimeout(step, 30);
              if (closetGen.key === key) { try { closetApplyThumb(id); } catch (e) { /* display only */ } }
            } else {
              itemFailed(id, null);
            }
          }, function (e) {
            if (!settle()) return;
            itemFailed(id, e);
          });
        }
      }
      /* Preparation, all before the first queue step: wipe
         the retired per-character images once, settle the
         shared front reference (the renders rotate by it),
         learn Ayane's wardrobe, then learn every other DOAX
         character's wardrobe to find the costumes Ayane
         cannot wear. The shared set is the union of all
         wardrobes: Ayane's costumes render from Ayane, the
         uncovered ones from a character who can wear them —
         and the uncovered numbers are reported to the
         server-side storage so Muse can read them back
         (closetReportUncovered). Finally Ayane's own seed
         render runs first and fixes the shared frame
         (closet.thumbFrame), so every later render —
         Ayane's and the wearers' alike — is framed on
         Ayane's 207 basis at one size and height. */
      /* Preparation watchdog: the chain below is long (purge,
         front reference, one session build per character, the
         seed render); if any link never settles, the queue
         never starts and the pass would sit "running" forever,
         blocking every later kick exactly like a wedged item
         did. On deadline the pass is unstuck and the memoized
         front / Ayane-207 promises are dropped, so the retry
         the next kick starts does not wait on the same dead
         promise; a prep chain that settles only after its
         deadline is ignored (prepTimedOut) instead of
         starting a second queue walk over the retry's. */
      var prepSettled = false, prepTimedOut = false;
      var prepDeadline = setTimeout(function () {
        if (prepSettled || closetGen.key !== key || !closetGen.running) return;
        prepTimedOut = true;
        closetGen.running = false;
        closetFront.key = null; closetFront.promise = null;
        closetAyane207.key = null; closetAyane207.promise = null;
        if (!logged) { logged = true; logError("クローゼットの画像生成", new Error("画像生成の準備がタイムアウトしました")); }
      }, 180000);
      closetPurgeOldThumbs().then(function () {
        return closetFrontYaw();
      }).then(function () {
        return closetBuildSessionFor("ayane", -1);
      }).then(function (built) {
        if (closetGen.key !== key) { closetGen.running = false; closetEnsureThumbs(); return null; }
        seed = built;
        var ayaneIds = ((built.char && built.char.outfits) || []).map(function (pair) { return pair[0]; });
        if (!ayaneIds.length) { closetGen.running = false; return null; }
        var ayaneSet = {};
        var wearerById = {};
        ayaneIds.forEach(function (id) { ayaneSet[id] = true; wearerById[id] = "ayane"; });
        var unionIds = ayaneIds.slice();
        /* One default-outfit session per remaining character,
           in roster order, purely to read her wardrobe list:
           the first wearer found for each uncovered costume
           is the character its rack image renders from. A
           character whose session fails to build is skipped —
           her exclusive costumes then stay undiscovered this
           pass and are retried with the next ISO's pass. */
        var chain = Promise.resolve();
        DOAX_CHARS.forEach(function (c) {
          if (c.key === "ayane") return;
          chain = chain.then(function () {
            if (closetGen.key !== key) return;
            return closetBuildSessionFor(c.key, -1).then(function (other) {
              ((other.char && other.char.outfits) || []).forEach(function (pair) {
                var oid = pair[0];
                if (!(oid in wearerById)) { wearerById[oid] = c.key; unionIds.push(oid); }
              });
            }).catch(function () { /* skip this character's catalog */ });
          });
        });
        return chain.then(function () {
          if (closetGen.key !== key) { closetGen.running = false; closetEnsureThumbs(); return null; }
          unionIds.sort(function (a, b) { return a - b; });
          closetGen.wearerById = wearerById;
          /* The shared, Muse-readable form of the formerly
             number-only costumes: every union costume Ayane
             cannot wear, with the character who can. */
          var uncovered = unionIds.filter(function (id) { return !ayaneSet[id]; }).map(function (id) {
            var wk = wearerById[id];
            var wc = DOAX_CHARS.filter(function (c) { return c.key === wk; })[0];
            return { costumeId: id, wearerKey: wk, wearerName: wc ? wc.name : wk };
          });
          closetReportUncovered(genIso, uncovered);
          /* The generation target set is now known: start
             reporting progress to the server-side status (the
             seed render below counts as the first generated
             image when it succeeds). */
          closetGen.statusTotalIds = unionIds.slice();
          closetReportGenerationStatus(true);
          /* Load the space assets' index (costume number ->
             URL) before the first item runs, so the pass can
             reuse kept images and backfill the ones the space
             lacks. Best-effort: any failure leaves an empty
             index and the pass runs on the local cache alone. */
          var assetBridge = serverLogBridge();
          var assetsReady = (assetBridge && assetBridge.listClosetImages && genIso)
            ? assetBridge.listClosetImages(genIso).then(function (items) {
                var map = {};
                (items || []).forEach(function (it) { if (it && it.url) map[it.costumeId] = it.url; });
                closetGen.serverAssets = map;
              }).catch(function () { closetGen.serverAssets = {}; })
            : Promise.resolve();
          return assetsReady.then(function () {
          /* Ayane's seed render first: it captures the one
             fixed frame every costume of the pass renders at
             (closetRenderThumb stores it when no frame is
             passed), on Ayane's 207 basis. Its image is kept
             like any other — in memory and in the on-device
             store — unless one is already held. */
          return closetRenderThumb(seed, null).then(function (seedBlob) {
            if (closetGen.key !== key) { closetGen.running = false; closetEnsureThumbs(); return null; }
            var seedId = seed.char && seed.char.outfit_id;
            if (seedBlob && seedId !== null && seedId !== undefined && !closet.thumbs[genTitle + ":" + seedId]) {
              closet.thumbs[genTitle + ":" + seedId] = seedBlob;
              closetGen.statusGenerated++;
              if (genIso) idbThumbPut("cthumb3|" + genTitle + "|" + genIso + "|" + seedId, seedBlob).catch(function () { /* cache is best-effort */ });
              try { closetApplyThumb(seedId); } catch (e) { /* display only */ }
            }
            /* The seed costume never enters the queue (its
               image is already held), so backfill it here. */
            if (seedBlob && seedId !== null && seedId !== undefined) closetUploadThumb(seedId, seedBlob);
            closetReportGenerationStatus(true);
            return { ids: unionIds };
          });
          });
        });
      }).then(function (prep) {
        prepSettled = true;
        clearTimeout(prepDeadline);
        if (!prep || prepTimedOut) return;
        var ids = prep.ids;
        /* Work order: the focus costume first — the one the
           main viewer wears, which is where the closet opens —
           then outward by number distance, so the images around
           the centre are ready long before the far ends of the
           list. (The pass used to walk strictly from costume
           #1, which left the centre of a long list waiting
           behind every earlier costume's session build.)
           Costumes already holding an image are skipped, and
           closetBoostThumb reorders the live queue as the user
           flicks. */
        var fi = ids.indexOf(focusId);
        if (fi < 0) fi = 0;
        var queue = [];
        function enqueue(id) {
          if (id === null || id === undefined) return;
          if (closet.thumbs[genTitle + ":" + id]) return;
          if (queue.indexOf(id) >= 0) return;
          queue.push(id);
        }
        for (var d = 0; d < ids.length; d++) {
          if (fi + d < ids.length) enqueue(ids[fi + d]);
          if (d > 0 && fi - d >= 0) enqueue(ids[fi - d]);
        }
        closetGen.queue = queue;
        setTimeout(step, 0);
      }).catch(function (e) {
        /* Preparation failed (e.g. Ayane's session could not
           be built): leave the pass neither running nor done,
           so the next kick (a character view settling, the
           closet opening) retries instead of the set staying
           ungenerated until the ISO changes. */
        prepSettled = true;
        clearTimeout(prepDeadline);
        if (prepTimedOut) return;
        if (!logged) { logged = true; logError("クローゼットの画像生成", e); }
        if (closetGen.key === key) closetGen.running = false;
      });
    }

    /* ================= boot ================= */
    window.addEventListener("pagehide", function () { saveTitleState(S.title); });
    window.addEventListener("unhandledrejection", function (e) {
      var r = e && e.reason;
      if (r) { logError("未処理のエラー", r); setStatus("エラー: " + errMsg(r)); }
    });
    /* Uncaught exceptions (e.g. one escaping a click handler) never
       reached the log before — only promise rejections were hooked —
       so a control could die with no trace anywhere. Route them to
       the same log the user reads back. Resource-load error events
       carry no `error` and are ignored. */
    window.addEventListener("error", function (e) {
      var r = e && e.error;
      if (r) { logError("未処理のエラー", r); setStatus("エラー: " + errMsg(r)); }
    });
    /* Returning to the app resumes an unfinished rack-image
       pass. The generation kicks otherwise happen when a
       character view settles (updateControlStates) and when
       the closet opens (openCloset); a pass that ended with
       costumes still missing — or was unstuck by one of the
       generation watchdogs — is only picked up again by a
       kick, and becoming visible again is the "app opened"
       moment on a phone. closetEnsureThumbs itself no-ops
       while a pass is running or fully done, and until a
       character view exists. */
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && S.title === "doax") closetEnsureThumbs();
    });
    function boot() {
      if (typeof THREE === "undefined" || !THREE.GLTFLoader || !THREE.OrbitControls || !P) {
        setStatus("3Dライブラリの読み込みに失敗しました。");
        return;
      }
      initViewer();
      applyDisplaySettings();
      setTitle(S.title, true);
      setStatus("端末内のDOAX・DOA2 Ultimate・DOA3・NINJA GAIDEN BlackのISOを選んでください。");
      updateControlStates();
      restoreHandles();
      refreshErrorLog();
    }
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 0); });
    } else {
      setTimeout(boot, 0);
    }
    
