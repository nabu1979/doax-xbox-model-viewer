package io.github.doaxviewer

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.Choreographer
import android.view.TextureView
import android.view.View
import android.widget.*
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import com.google.android.filament.IndirectLight
import com.google.android.filament.Renderer
import com.google.android.filament.utils.Manipulator
import com.google.android.filament.utils.ModelViewer
import com.google.android.filament.utils.Utils
import java.io.File
import java.io.FileNotFoundException
import org.json.JSONObject
import java.nio.ByteOrder
import java.nio.ByteBuffer
import java.util.concurrent.Executors

class ViewerActivity : Activity(), Choreographer.FrameCallback {
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var viewer: ModelViewer
    private lateinit var source: Button
    private lateinit var save: Button
    private lateinit var picker: Spinner
    private lateinit var outfitPicker: Button
    private var wardrobe = emptyList<Outfit>()
    private var outfitId = -1
    private lateinit var status: TextView
    private val keys = listOf("hitomi", "ayane", "kasumi", "tina", "helena", "leifang", "lisa", "christie")
    private val labels = listOf("ヒトミ", "あやね", "かすみ", "ティナ", "エレナ", "レイファン", "リサ", "クリスティ")
    private var iso: Uri? = null
    private var loadingDisc: Uri? = null
    private val discPrefs by lazy { getSharedPreferences("disc", MODE_PRIVATE) }

    private fun startupDisc(): Uri? {
        val saved = discPrefs.getString("pendingUri", null) ?: discPrefs.getString("uri", null)
        if (saved != null) return Uri.parse(saved)
        if (discPrefs.getBoolean("checkedLegacyGrants", false)) return null
        // Version 0.3 retained read grants only for files selected as a game disc.
        val legacy = contentResolver.persistedUriPermissions.filter { it.isReadPermission }
            .maxByOrNull { it.persistedTime }?.uri
        discPrefs.edit().putBoolean("checkedLegacyGrants", true).putString("pendingUri", legacy?.toString()).apply()
        return legacy
    }

    private fun releaseReadGrant(uri: Uri) {
        try { contentResolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        catch (_: SecurityException) { /* The provider may already have revoked the grant. */ }
    }

    private fun stageDisc(uri: Uri) {
        // Keep a newly selected document across process death during the first conversion.
        // The last working disc remains available until its replacement opens successfully.
        try { contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        catch (_: SecurityException) { return }
        discPrefs.edit().putString("pendingUri", uri.toString()).apply()
    }

    private fun rememberDisc(uri: Uri): Boolean {
        if (contentResolver.persistedUriPermissions.none { it.uri == uri && it.isReadPermission }) return false
        val old = discPrefs.getString("uri", null)
        discPrefs.edit().remove("pendingUri").putString("uri", uri.toString()).apply()
        if (old != null && old != uri.toString()) releaseReadGrant(Uri.parse(old))
        return true
    }

    private fun forgetDisc(uri: Uri) {
        val edit = discPrefs.edit()
        for (key in listOf("uri", "pendingUri")) {
            if (discPrefs.getString(key, null) == uri.toString()) edit.remove(key)
        }
        edit.apply()
        releaseReadGrant(uri)
    }

    private lateinit var controls: MotionControls
    private var playback: PyObject? = null
    private var joints = IntArray(0)
    private var displayedSlot = -1
    private var displayedTick = 0
    private var requestedTick = 0
    private var playing = false
    private var poseBusy = false
    private var saving = false
    private var revision = 0
    private var clock = 0L
    private var clockTick = 0
    private var renderFrames = 0
    private var lastRender = 0L

    private fun refreshView() { renderFrames = 6 }
    private var pendingSave: File? = null
    private var selected = 0
    private var generation = 0
    private fun dp(value: Int) = (resources.displayMetrics.density * value).toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        Utils.init()
        selected = state?.getInt("selected") ?: 0
        outfitId = state?.getInt("outfit", -1) ?: -1
        val initialDisc = state?.getString("iso")?.let(Uri::parse) ?: startupDisc()
        pendingSave = state?.getString("pending")?.let { File(cacheDir, it) }
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(244, 243, 239))
        }
        val surface = TextureView(this).apply { contentDescription = "3Dモデル" }
        val controls = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16),dp(6),dp(16),dp(8)) }
        picker = Spinner(this).apply {
            adapter = ArrayAdapter(this@ViewerActivity, android.R.layout.simple_spinner_dropdown_item, labels)
            contentDescription = "キャラクター"
            setSelection(selected)
        }
        val selection = LinearLayout(this).apply {
            gravity = android.view.Gravity.CENTER_VERTICAL
            isBaselineAligned = false
        }
        selection.addView(picker, LinearLayout.LayoutParams(0, -2, 0.40f))
        outfitPicker = Button(this).apply {
            text = "衣装を選ぶ"
            isEnabled = false
            isAllCaps = false
            setOnClickListener {
                if (playing) freeze()
                chooseOutfit(this@ViewerActivity, wardrobe, outfitId) { next ->
                    if (next != outfitId) {
                        outfitId = next
                        iso?.let { load(it, displayedSlot, displayedTick) }
                    }
                }
            }
        }
        selection.addView(outfitPicker, LinearLayout.LayoutParams(0, -2, 0.60f))
        controls.addView(selection)
        this.controls = MotionControls(this, { seekTo(0) }, ::seekTo, ::togglePlayback)
        controls.addView(this.controls)
        val buttons = LinearLayout(this)
        source = Button(this).apply {
            text = if (initialDisc == null) "ISOを選ぶ" else "設定"
            setOnClickListener {
                if (iso == null) openDisc()
                else AlertDialog.Builder(this@ViewerActivity).setTitle("設定")
                    .setItems(arrayOf("ISOを変更")) { _, _ -> openDisc() }
                    .setNegativeButton("閉じる", null).show()
            }
        }
        save = Button(this).apply { text = "GLBを保存"; isEnabled = false; setOnClickListener { chooseDestination() } }
        for (button in listOf(source,save)) buttons.addView(button, LinearLayout.LayoutParams(0, dp(50), 1f))
        controls.addView(buttons)
        status = TextView(this).apply { text = "端末内の北米版ISOを選んでください。"; setPadding(dp(4),dp(4),0,dp(2)) }
        controls.addView(status)
        layout.addView(surface, LinearLayout.LayoutParams(-1,0,1f))
        layout.addView(controls)
        setContentView(layout)
        val camera = Manipulator.Builder().targetPosition(0f,0f,-4f)
            .orbitHomePosition(0f,0f,-7.3f).viewport(1,1).build(Manipulator.Mode.ORBIT)
        viewer = ModelViewer(surface, manipulator = camera)
        viewer.view.setShadowingEnabled(false)
        viewer.view.isPostProcessingEnabled = false
        viewer.renderer.clearOptions = Renderer.ClearOptions().apply {
            clear = true
            clearColor = floatArrayOf(0.29f, 0.33f, 0.36f, 1f)
        }
        viewer.scene.indirectLight = IndirectLight.Builder()
            .irradiance(1, floatArrayOf(0.9f,0.9f,0.9f)).intensity(30000f).build(viewer.engine)
        viewer.engine.lightManager.apply {
            setDirection(getInstance(viewer.light), -0.45f,-0.7f,0.65f)
        }
        surface.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> refreshView() }
        surface.setOnTouchListener { _, event ->
            viewer.onTouchEvent(event)
            refreshView()
            true
        }
        picker.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onNothingSelected(parent: AdapterView<*>?) {}
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                if (position != selected) {
                    selected = position
                    outfitId = -1
                    wardrobe = emptyList()
                    iso?.let { load(it) }
                }
            }
        }
        if (initialDisc != null) {
            load(initialDisc, state?.getInt("slot", -1) ?: -1, state?.getInt("tick") ?: 0, selectingDisc = true)
        } else if (state == null) {
            openDisc()
        }
    }

    private fun openDisc() {
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }, 1)
    }

    private fun chooseDestination() {
        val session = playback ?: return
        if (!save.isEnabled || saving) return
        freeze()
        val slot = displayedSlot
        val tick = displayedTick
        val key = keys[selected]
        val savedOutfit = outfitId
        val version = generation
        saving = true
        save.isEnabled = false
        status.text = "停止位置のGLBを作成中…"
        worker.execute {
            var file: File? = null
            val result = runCatching {
                val target = File.createTempFile("pose-", ".glb", cacheDir)
                file = target
                session.callAttr("save", slot, tick, target.absolutePath)
                target
            }
            runOnUiThread {
                if (version != generation || isDestroyed) { file?.delete(); return@runOnUiThread }
                result.onSuccess { target ->
                    pendingSave = target
                    startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "model/gltf-binary"
                        putExtra(Intent.EXTRA_TITLE, "%s-w%03d-m%03d-f%04d.glb".format(key, savedOutfit, slot, tick+1))
                    }, 2)
                }.onFailure {
                    file?.delete()
                    saving = false
                    status.text = it.localizedMessage
                    updateSave()
                }
            }
        }
    }

    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        super.onActivityResult(request,result,data)
        val uri = data?.data
        if (result != RESULT_OK || uri == null) {
            if (request == 2) {
                pendingSave?.delete()
                pendingSave = null
                saving = false
                status.text = "ドラッグで回転 · ピンチでズーム"
                updateSave()
            }
            return
        }
        when (request) {
            1 -> {
                stageDisc(uri)
                load(uri, selectingDisc = true)
            }
            2 -> {
                val file = pendingSave ?: return
                pendingSave = null
                save.isEnabled = false
                val input = runCatching { file.inputStream() }.getOrElse {
                    status.text = "一時ファイルを読み取れません。ISOをもう一度選んでください。"
                    saving = false
                    updateSave()
                    return
                }
                val version = generation
                worker.execute {
                    val outcome = runCatching {
                        input.use { src ->
                            val target = contentResolver.openOutputStream(uri,"wt") ?: error("保存先を開けません。")
                            target.use { src.copyTo(it) }
                        }
                    }
                    file.delete()
                    runOnUiThread {
                        if (version == generation && !isDestroyed) {
                            status.text = outcome.fold({ "GLBを保存しました。" }, { "保存に失敗しました。 " + it.localizedMessage })
                            saving = false
                            updateSave()
                        }
                    }
                }
            }
        }
    }

    private fun updateSave() {
        save.isEnabled = playback != null && !saving && displayedSlot == controls.motion?.slot &&
                (playing || displayedTick == requestedTick)
    }

    private fun freeze() {
        playing = false
        controls.playing(false)
        revision++
        requestedTick = displayedTick
    }

    private fun seekTo(tick: Int) {
        freeze()
        requestedTick = tick
        dispatchPose()
        updateSave()
    }

    private fun togglePlayback() {
        if (playing) {
            freeze()
        } else {
            if (displayedSlot != controls.motion?.slot || displayedTick != requestedTick) return
            playing = true
            clockTick = displayedTick
            clock = System.nanoTime()
            controls.playing(true)
        }
        updateSave()
    }

    private fun dispatchPose() {
        val session = playback ?: return
        val motion = controls.motion ?: return
        val tick = requestedTick
        if (poseBusy || (motion.slot == displayedSlot && tick == displayedTick)) return
        poseBusy = true
        val version = generation
        val request = revision
        worker.execute {
            val result = runCatching {
                session.callAttr("matrices", motion.slot, tick).toJava(ByteArray::class.java)
            }
            runOnUiThread {
                if (version != generation || isDestroyed) return@runOnUiThread
                poseBusy = false
                if (request == revision) result.mapCatching { bytes ->
                    placeBones(bytes)
                    displayedSlot = motion.slot
                    displayedTick = tick
                    controls.showFrame(tick)
                    refreshView()
                }.onFailure {
                    freeze()
                    status.text = it.localizedMessage
                    // Leave the current rendered pose in place until the next explicit selection.
                    requestedTick = -1
                }
                updateSave()
            }
        }
    }

    private fun placeBones(bytes: ByteArray) {
        val data = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
        require(data.remaining() == joints.size * 16)
        val matrix = FloatArray(16)
        val tm = viewer.engine.transformManager
        tm.openLocalTransformTransaction()
        try {
            for (joint in joints) {
                data.get(matrix)
                tm.setTransform(joint, matrix)
            }
        } finally { tm.commitLocalTransformTransaction() }
        viewer.animator?.updateBoneMatrices()
    }

    private data class Loaded(val session: PyObject, val info: JSONObject, val buffer: ByteBuffer,
                              val slot: Int, val tick: Int)

    private fun load(uri: Uri, savedSlot: Int = -1, savedTick: Int = 0,
                     selectingDisc: Boolean = false, notice: String? = null) {
        val previousDisc = iso ?: discPrefs.getString("uri", null)?.let(Uri::parse)
        val previousSlot = displayedSlot
        val previousTick = displayedTick
        loadingDisc = uri
        val version = ++generation
        val key = keys[selected]
        freeze()
        playback = null
        poseBusy = false
        saving = pendingSave != null
        save.isEnabled = false
        source.isEnabled = false
        picker.isEnabled = false
        outfitPicker.isEnabled = false
        val requestedOutfit = outfitId
        controls.visibility = View.GONE
        viewer.destroyModel()
        status.text = labels[selected] + " をISOから変換中…"
        worker.execute {
            val outcome = runCatching {
                synchronized(Python::class.java) {
                    if (!Python.isStarted()) Python.start(AndroidPlatform(applicationContext))
                }
                val descriptor = contentResolver.openFileDescriptor(uri, "r") ?: throw FileNotFoundException("ISOを開けません。")
                val session = descriptor.use {
                    Python.getInstance().getModule("playback").callAttr("Playback", it.fd, key, requestedOutfit)
                }
                val initial = JSONObject(session.callAttr("info").toString())
                val slot = if (savedSlot >= 0) savedSlot else initial.getInt("slot")
                val tick = if (savedSlot >= 0) savedTick else initial.getInt("tick")
                val bytes = session.callAttr("preview", slot, tick).toJava(ByteArray::class.java)
                Loaded(session, JSONObject(session.callAttr("info").toString()),
                    ByteBuffer.allocateDirect(bytes.size).apply { put(bytes); flip() }, slot, tick)
            }
            runOnUiThread {
                if (version != generation || isDestroyed) return@runOnUiThread
                loadingDisc = null
                source.isEnabled = true
                picker.isEnabled = true
                outcome.mapCatching { loaded ->
                    viewer.loadModelGlb(loaded.buffer)
                    val asset = checkNotNull(viewer.asset) { "Filamentでモデルを開けません。" }
                    val tm = viewer.engine.transformManager
                    joints = IntArray(loaded.info.getInt("joints")) { i ->
                        tm.getInstance(asset.getFirstEntityByName("joint_" + i)).also { check(it != 0) }
                    }
                    val fit = loaded.info.getJSONArray("fit")
                    val scale = fit.getDouble(3).toFloat()
                    val matrix = FloatArray(16)
                    for (i in 0..2) {
                        matrix[i*5] = scale
                        matrix[12+i] = -scale * fit.getDouble(i).toFloat()
                    }
                    matrix[14] -= 4f
                    matrix[15] = 1f
                    tm.setTransform(tm.getInstance(asset.root), matrix)
                    viewer.engine.renderableManager.apply {
                        for (entity in asset.renderableEntities) setCulling(getInstance(entity), false)
                    }
                    viewer.animator?.updateBoneMatrices()
                    displayedSlot = loaded.slot
                    displayedTick = loaded.tick
                    requestedTick = loaded.tick
                    playback = loaded.session
                    val rows = loaded.info.getJSONArray("outfits")
                    wardrobe = (0 until rows.length()).map { i ->
                        val row = rows.getJSONArray(i)
                        Outfit(row.getInt(0), row.getString(1))
                    }
                    outfitId = loaded.info.getInt("outfit")
                    val outfit = wardrobe.first { it.id == outfitId }
                    outfitPicker.text = "衣装 · ${outfit.title}"
                    outfitPicker.isEnabled = true
                    controls.bind(loaded.info, loaded.slot, loaded.tick)
                    refreshView()
                    updateSave()
                    iso = uri
                    source.text = "設定"
                    val retained = !selectingDisc || rememberDisc(uri)
                    status.text = notice ?: if (retained) "ドラッグで回転 · ピンチでズーム"
                        else "この保存先の許可は一時的です。次回の自動読込には端末内のISOを選んでください。"
                }.onFailure { error ->
                    viewer.destroyModel()
                    playback = null
                    if (selectingDisc && previousDisc != null && previousDisc != uri) {
                        forgetDisc(uri)
                        iso = null
                        load(previousDisc, previousSlot, previousTick, selectingDisc = true,
                            notice = "選んだISOを開けなかったため、元のISOを表示しています。")
                    } else {
                        if (selectingDisc || error is FileNotFoundException || error is SecurityException) {
                            forgetDisc(uri)
                            iso = null
                        }
                        source.text = if (iso == null) "ISOを選ぶ" else "設定"
                        outfitPicker.isEnabled = iso != null && wardrobe.isNotEmpty()
                        outfitPicker.text = "衣装を選ぶ"
                        status.text = if (iso == null) "対応するISOを選び直してください。 " + error.localizedMessage
                            else error.localizedMessage ?: "読み込みに失敗しました。"
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putInt("selected", selected)
        out.putInt("outfit", outfitId)
        out.putString("iso", (loadingDisc ?: iso)?.toString())
        out.putString("pending", pendingSave?.name)
        out.putInt("slot", if (playback != null) displayedSlot else -1)
        out.putInt("tick", displayedTick)
    }

    override fun onResume() { super.onResume(); refreshView(); Choreographer.getInstance().postFrameCallback(this) }
    override fun onPause() { if (playing) freeze(); Choreographer.getInstance().removeFrameCallback(this); super.onPause() }
    override fun doFrame(time: Long) {
        if (playing) {
            val count = controls.motion!!.frames
            requestedTick = ((clockTick + (time-clock).coerceAtLeast(0L)*60/1_000_000_000) % count).toInt()
        }
        if (requestedTick >= 0) dispatchPose()
        if (viewer.asset != null && time - lastRender >= 30_000_000L) {
            if (viewer.progress < 1f) refreshView()
            if (renderFrames > 0) {
                viewer.render(time)
                lastRender = time
                renderFrames--
            }
        }
        Choreographer.getInstance().postFrameCallback(this)
    }
    override fun onDestroy() {
        ++generation
        worker.shutdown()
        if (isFinishing) pendingSave?.delete()
        super.onDestroy()
    }
}
