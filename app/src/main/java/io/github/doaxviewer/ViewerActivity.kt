package io.github.doaxviewer

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.graphics.Canvas
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.Choreographer
import android.view.TextureView
import android.view.View
import android.widget.*
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import com.google.android.filament.ColorGrading
import com.google.android.filament.Renderer
import com.google.android.filament.android.UiHelper
import com.google.android.filament.View.Dithering
import com.google.android.filament.View.BlendMode
import com.google.android.filament.ToneMapper
import com.google.android.filament.IndirectLight
import com.google.android.filament.LightManager
import com.google.android.filament.View.ShadowType
import com.google.android.filament.Camera
import com.google.android.filament.utils.ModelViewer
import com.google.android.filament.utils.Utils
import java.io.File
import java.io.FileNotFoundException
import org.json.JSONObject
import java.util.concurrent.Executors

class ViewerActivity : Activity(), Choreographer.FrameCallback {
    private val modelCacheRevision by lazy { packageManager.getPackageInfo(packageName, 0).lastUpdateTime.toString() }
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var viewer: ModelViewer
    private lateinit var viewport: FrameLayout
    private lateinit var surface: TextureView
    private val orbit = OrbitCamera()
    private var needsInitialFit = false
    private var projectionDirty = true
    private lateinit var dock: View
    private var sideDock = false
    private lateinit var studioCamera: Camera
    private lateinit var panel: LinearLayout
    private lateinit var grading: ColorGrading
    private lateinit var floor: StudioFloor
    private val baseTransform = FloatArray(16)
    private val modelTransform get() = baseTransform
    private var backdrop = Backdrop.DARK
    private var finish = Finish.TEXTURE
    private var shadows = true
    private var grid = true
    private var contact: GroundContact? = null
    private val materialDepthWrites = mutableMapOf<Long, Boolean>()
    private var rotating = false
    private var pendingImage: File? = null
    private var capturing = false
    private lateinit var resetView: ImageButton
    private lateinit var capture: Button
    private var requestedTitle: String? = null
    private lateinit var save: Button
    private lateinit var picker: Button
    private lateinit var titlePicker: Button
    private var activeCharacterLabels: List<String> = emptyList()
    private var fighterEdition = ""
    private var fightingOutfits = emptyList<Outfit>()
    private var fighterKey = "kasumi"
    private var fightingCharacters = emptyList<String>()
    private var fightingOutfit = 0
    private lateinit var outfitPicker: Button
    private var hairGroups = emptyList<HairGroup>()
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

    private val knownTitles = listOf("DOAX", "DOA2 Ultimate Disc 2", "DOA3 Japan 3.1")

    private fun titleLabel(title: String) = when (title) {
        "DOA2 Ultimate Disc 2" -> "DOA2U"
        "DOA3 Japan 3.1" -> "DOA3"
        else -> title
    }

    private fun showTitlePicker() {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(12), 0, dp(12), 0) }
        val dialog = AlertDialog.Builder(this).setTitle("タイトル / データ").setView(box)
            .setNegativeButton("閉じる", null).create()
        for (title in knownTitles) {
            val current = iso?.takeIf { fighterEdition.ifEmpty { "DOAX" } == title }
            val uri = current ?: discPrefs.getString("title.$title", null)?.let(Uri::parse)
            val row = LinearLayout(this)
            fun browse() { dialog.dismiss(); openDisc(title) }
            val label = titleLabel(title)
            val choose = if (uri == null) Button(this).apply {
                text = "$label　未設定"
                setTextColor(0xffa5a5a5.toInt())
                setOnClickListener { browse() }
            } else RadioButton(this).apply {
                text = label
                isChecked = current != null
                setOnClickListener {
                    dialog.dismiss()
                    if (current == null) load(uri, selectingDisc = true)
                }
            }
            row.addView(choose, LinearLayout.LayoutParams(0, -2, 1f))
            row.addView(Button(this).apply {
                text = if (uri == null) "選択" else "変更"
                contentDescription = "$label のISOを$text"
                setOnClickListener { browse() }
            })
            box.addView(row)
        }
        dialog.show()
    }

    private fun bindCharacters(names: List<String>, index: Int) {
        activeCharacterLabels = names
        picker.text = names[index]
        picker.contentDescription = "キャラクター · ${names[index]}"
    }

    private fun chooseCharacter() {
        val grid = GridLayout(this).apply { columnCount = 2; setPadding(dp(12), 0, dp(12), 0) }
        val dialog = AlertDialog.Builder(this).setTitle("キャラクター").setView(ScrollView(this).apply { addView(grid) })
            .setNegativeButton("閉じる", null).create()
        activeCharacterLabels.forEachIndexed { index, label ->
            val fighting = fighterEdition.isNotEmpty()
            grid.addView(RadioButton(this).apply {
                text = label
                isChecked = if (fighting) fightingCharacters[index] == fighterKey else index == selected
                minHeight = dp(48)
                setOnClickListener {
                    dialog.dismiss()
                    val uri = iso ?: return@setOnClickListener
                    if (fighting) {
                        if (fightingCharacters[index] != fighterKey) load(uri, fighter = fightingCharacters[index])
                    } else if (index != selected) {
                        selected = index
                        outfitId = -1
                        wardrobe = emptyList()
                        load(uri)
                    }
                }
            }, GridLayout.LayoutParams(GridLayout.spec(GridLayout.UNDEFINED), GridLayout.spec(GridLayout.UNDEFINED, 1f))
                .apply { width = 0 })
        }
        dialog.show()
    }

    private fun rememberDisc(uri: Uri): Boolean {
        if (contentResolver.persistedUriPermissions.none { it.uri == uri && it.isReadPermission }) return false
        val key = "title." + fighterEdition.ifEmpty { "DOAX" }
        val old = discPrefs.getString(key, null)
        discPrefs.edit().remove("pendingUri").putString("uri", uri.toString()).putString(key, uri.toString()).apply()
        if (old != null && old != uri.toString()) releaseReadGrant(Uri.parse(old))
        return true
    }

    private fun forgetDisc(uri: Uri) {
        val edit = discPrefs.edit()
        for (key in listOf("uri", "pendingUri") + knownTitles.map { "title.$it" }) {
            if (discPrefs.getString(key, null) == uri.toString()) edit.remove(key)
        }
        edit.apply()
        releaseReadGrant(uri)
    }

    private lateinit var controls: MotionControls
    private var playback: PyObject? = null
    private var motionEngine: MotionEngine? = null
    private var clothLighting: ClothLighting? = null
    private var skinPlayer: FilamentSkinPlayer? = null
    private var waitingSince = 0L
    private var prepareNotice = false
    private var pendingSince = 0L
    private var prefetchedAfter = -1
    private var chestInstances = IntArray(0)
    private var eyelidInstances = IntArray(0)
    private var blinkTimeline: BlinkTimeline? = null
    private val eyelidWeight = floatArrayOf(0f)
    private val morphWeights = FloatArray(2)
    private var displayedSlot = -1
    private var displayedTick = 0
    private var requestedTick = 0
    private var playing = false
    private var saving = false
    private var clock = 0L
    private lateinit var timeline: MotionTimeline
    private val playPrefs by lazy { getSharedPreferences("playback", MODE_PRIVATE) }
    private var atEnd = false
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
        requestedTitle = state?.getString("requestedTitle")
        selected = state?.getInt("selected") ?: 0
        outfitId = state?.getInt("outfit", -1) ?: -1
        val initialDisc = state?.getString("iso")?.let(Uri::parse) ?: startupDisc()
        pendingSave = state?.getString("pending")?.let { File(cacheDir, it) }
        val prefs = getSharedPreferences("display", MODE_PRIVATE)
        val oldBackdrop = if (prefs.getInt("backdrop", -1) == 2) Backdrop.LIGHT else Backdrop.DARK
        backdrop = Backdrop.values().firstOrNull { it.name == prefs.getString("backgroundName", null) } ?: oldBackdrop
        grid = prefs.getBoolean("grid", true)
        shadows = prefs.getBoolean("shadows", true)
        finish = Finish.values().getOrNull(state?.getInt("finish") ?: 0) ?: Finish.TEXTURE
        rotating = state?.getBoolean("rotating") ?: false
        pendingImage = state?.getString("image")?.let { File(cacheDir, it) }
        sideDock = resources.configuration.orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE
        val layout = FrameLayout(this)
        surface = TextureView(this).apply { contentDescription = "3Dモデル" }
        viewport = FrameLayout(this).apply { addView(surface, FrameLayout.LayoutParams(-1, -1)) }
        val controls = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(if (sideDock) 2 else MenuHandle.FACE_DP + 2), dp(16), dp(3))
        }
        panel = controls
        picker = Button(this).apply {
            text = "キャラクター"
            isEnabled = false
            styleButton(this)
            setOnClickListener { chooseCharacter() }
        }
        val selection = LinearLayout(this).apply {
            gravity = android.view.Gravity.CENTER_VERTICAL
            isBaselineAligned = false
        }
        titlePicker = Button(this).apply {
            contentDescription = "タイトル / データ"
            text = "タイトル"
            isSingleLine = true
            setOnClickListener { showTitlePicker() }
        }
        styleButton(titlePicker)
        selection.addView(titlePicker, LinearLayout.LayoutParams(0, -2, .25f))
        selection.addView(picker, LinearLayout.LayoutParams(0, -2, .38f))
        outfitPicker = Button(this).apply {
            text = "衣装を選ぶ"
            isSingleLine = true
            ellipsize = android.text.TextUtils.TruncateAt.END
            isEnabled = false
            isAllCaps = false
            setOnClickListener {
                if (playing) freeze()
                orbit.cancel()
                val fighting = fighterEdition.isNotEmpty()
                val outfits = if (fighting) fightingOutfits else wardrobe
                val current = if (fighting) fightingOutfit else outfitId
                if (fighting && hairGroups.isNotEmpty()) {
                    chooseGarment()
                    return@setOnClickListener
                }
                chooseFavorite(this@ViewerActivity, "衣装を選ぶ（${outfits.size}着）", "衣装名・番号で検索",
                    "${favoriteKey()}/outfits", outfits.sortedBy(Outfit::id), current, Outfit::id) { outfit ->
                    if (outfit.id != current) iso?.let {
                        if (!fighting) outfitId = outfit.id
                        load(it, displayedSlot, displayedTick, keepView = true, fighterCostume = outfit.id, fighter = fighterKey)
                    }
                }
            }
        }
        styleButton(outfitPicker)
        selection.addView(outfitPicker, LinearLayout.LayoutParams(0, -2, .37f))
        controls.addView(selection)
        this.controls = MotionControls(this, ::openMotionPicker, ::seekTo, ::togglePlayback) {
            atEnd = false
            if (playing) startClock(false)
        }
        controls.addView(this.controls)
        val buttons = LinearLayout(this)
        resetView = ImageButton(this).apply {
            setImageResource(R.drawable.ic_view_reset)
            fill(0xff32393c.toInt())
            setPadding(dp(6), dp(6), dp(6), dp(6))
            minimumHeight = dp(CONTROL_HEIGHT_DP)
            contentDescription = "視点リセット"
            isEnabled = false
            setOnClickListener { resetCamera() }
        }
        capture = Button(this).apply {
            text = "スクショ"; contentDescription = "スクリーンショットを保存"; isEnabled = false
            setOnClickListener { captureImage() }
        }
        save = Button(this).apply { text = "GLB"; contentDescription = "GLBを保存"; isEnabled = false; setOnClickListener { chooseDestination() } }
        val display = Button(this).apply { text = "表示"; setOnClickListener { openDisplay() } }
        for (button in listOf(display, resetView, capture, save)) {
            if (button is Button) styleButton(button, primary = button === save)
            val weight = when (button) { save -> 1.5f; resetView -> .7f; else -> 1f }
            buttons.addView(button, LinearLayout.LayoutParams(0, -2, weight).apply {
                if (button !== display) leftMargin = dp(3)
            })
        }
        controls.addView(buttons)
        status = object : TextView(this) {
            override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) {
                super.onTextChanged(text, start, before, count)
                visibility = if (text.isNullOrEmpty()) View.GONE else View.VISIBLE
            }
        }.apply { text = "端末内のDOAX・DOA2 Ultimate・DOA3のISOを選んでください。"; setPadding(dp(4),dp(4),0,dp(2)) }
        controls.addView(status)
        layout.addView(viewport, FrameLayout.LayoutParams(-1,-1))
        dock = if (sideDock) ScrollView(this).apply { addView(controls) } else controls
        val dockBounds = if (sideDock) FrameLayout.LayoutParams(dp(276),-1,android.view.Gravity.RIGHT)
            else FrameLayout.LayoutParams(-1,-2,android.view.Gravity.BOTTOM)
        layout.addView(dock, dockBounds)
        val handle = MenuHandle(this, sideDock)
        val handleBounds = if (sideDock) FrameLayout.LayoutParams(dp(48), dp(84), Gravity.RIGHT or Gravity.CENTER_VERTICAL)
            else FrameLayout.LayoutParams(dp(84), dp(48), Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL)
        layout.addView(handle, handleBounds)
        fun placeHandle() {
            if (sideDock) handle.translationX = if (handle.expanded) -dock.width.toFloat() else 0f
            else handle.translationY = if (handle.expanded) (dp(MenuHandle.FACE_DP) - dock.height).toFloat() else 0f
        }
        fun setMenuVisible(visible: Boolean) {
            dock.visibility = if (visible) View.VISIBLE else View.INVISIBLE
            handle.expanded = visible
            placeHandle()
        }
        dock.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> placeHandle() }
        setMenuVisible(state?.getBoolean("menuVisible", true) ?: true)
        handle.setOnClickListener { setMenuVisible(!handle.expanded) }
        setContentView(layout)
        val helper = UiHelper(UiHelper.ContextErrorPolicy.DONT_CHECK).apply { isOpaque = false }
        // Release our camera before ModelViewer's detach listener destroys the engine.
        surface.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) {}
            override fun onViewDetachedFromWindow(v: View) {
                val entity = studioCamera.entity
                viewer.view.camera = viewer.camera
                viewer.engine.destroyCameraComponent(entity)
                viewer.engine.entityManager.destroy(entity)
            }
        })
        viewer = ModelViewer(surface, uiHelper = helper)
        studioCamera = viewer.engine.createCamera(viewer.engine.entityManager.create()).apply {
            setExposure(viewer.camera.aperture, viewer.camera.shutterSpeed, viewer.camera.sensitivity)
        }
        // ModelViewer updates its internal manipulator camera in render().
        viewer.view.camera = studioCamera
        viewer.view.blendMode = BlendMode.TRANSLUCENT
        // Keep zero-alpha pixels clear when Android composites the exact sRGB background.
        viewer.view.dithering = Dithering.NONE
        viewer.renderer.clearOptions = Renderer.ClearOptions().apply {
            clear = true
            clearColor = floatArrayOf(0f, 0f, 0f, 0f)
        }
        viewer.view.setShadowType(ShadowType.VSM)
        // gltfio decodes baseColor textures to linear light. Encode the lit result for the SDR display.
        grading = ColorGrading.Builder().toneMapper(ToneMapper.Linear()).build(viewer.engine)
        viewer.view.colorGrading = grading
        viewer.view.isPostProcessingEnabled = true
        floor = StudioFloor(this, viewer.engine, viewer.scene)
        applyBackground()
        viewer.view.setShadowingEnabled(shadows)
        viewer.scene.indirectLight = IndirectLight.Builder()
            .irradiance(1, floatArrayOf(0.9f,0.9f,0.9f)).intensity(30000f).build(viewer.engine)
        val lightOptions = LightManager.ShadowOptions().apply { mapSize = 512; blurWidth = 5f }
        LightManager.Builder(LightManager.Type.DIRECTIONAL).direction(-0.45f,-0.85f,0.65f)
            .intensity(100_000f).castShadows(true).shadowOptions(lightOptions).build(viewer.engine, viewer.light)
        surface.addOnLayoutChangeListener { _, l, t, r, b, ol, ot, or, ob ->
            if (r-l != or-ol || b-t != ob-ot) {
                projectionDirty = true
                refreshView()
            }
        }
        surface.setOnTouchListener(OrbitTouch(orbit, ::refreshView))
        if (initialDisc != null) {
            load(initialDisc, state?.getInt("slot", -1) ?: -1, state?.getInt("tick") ?: 0,
                selectingDisc = true, fighterCostume = state?.getInt("fighterCostume") ?: 0,
                fighter = state?.getString("fighter") ?: "kasumi")
        } else if (state == null) {
            showTitlePicker()
        }
    }

    private fun openDisplay() {
        val prefs = getSharedPreferences("display", MODE_PRIVATE)
        showDisplayOptions(this, backdrop, finish, shadows, grid, rotating,
            { backdrop = it; prefs.edit().putString("backgroundName", it.name).apply(); applyBackground() },
            { finish = it; applyFinish() },
            { shadows = it; prefs.edit().putBoolean("shadows", it).apply()
                viewer.view.setShadowingEnabled(it); updateFloorVisibility(); refreshView() },
            { grid = it; prefs.edit().putBoolean("grid", it).apply(); updateFloorVisibility(); refreshView() },
            { rotating = it; refreshView() })
    }

    private fun applyBackground() {
        panel.background = GradientDrawable().apply {
            setColor(backdrop.panel)
            if (!sideDock) {
                val r = dp(12).toFloat()
                cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
            }
        }
        (panel.parent as? ScrollView)?.setBackgroundColor(backdrop.panel)
        window.navigationBarColor = backdrop.panel
        window.statusBarColor = backdrop.color
        window.decorView.systemUiVisibility = if (backdrop == Backdrop.LIGHT) View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR else 0
        viewport.background = backdrop.drawable(viewport)
        refreshView()
    }

    private fun updateFloorVisibility() {
        floor.setVisible(contact != null && grid, contact != null && shadows)
    }

    private fun applyFinish() {
        val asset = viewer.asset ?: return
        asset.instance.applyMaterialVariant(if (finish == Finish.TEXTURE) 0 else 1)
        clothLighting?.bind(finish != Finish.TEXTURE)
        val rm = viewer.engine.renderableManager
        for (entity in asset.renderableEntities) {
            val instance = rm.getInstance(entity)
            val wire = asset.getName(entity)?.startsWith(PreviewStyles.wirePrefix) == true
            rm.setLayerMask(instance, 0xff, if (!wire || finish == Finish.WIRE) 1 else 0)
            // Filament removes hidden layers from the shadow pass too. Keep solid geometry
            // in the scene, suppressing only its camera color/depth writes in edge view.
            rm.setCastShadows(instance, !wire)
            rm.setReceiveShadows(instance, false)
            if (wire) {
                rm.getMaterialInstanceAt(instance, 0).setParameter("baseColorFactor", 1f, 1f, 1f, 1f)
            } else {
                for (primitive in 0 until rm.getPrimitiveCount(instance)) {
                    val material = rm.getMaterialInstanceAt(instance, primitive)
                    val depth = materialDepthWrites.getOrPut(material.nativeObject) { material.isDepthWriteEnabled }
                    material.setColorWrite(finish != Finish.WIRE)
                    material.setDepthWrite(finish != Finish.WIRE && depth)
                }
            }
        }
        refreshView()
    }

    private fun updateCameraProjection() {
        val width = surface.width
        val height = surface.height
        orbit.width = (width - if (sideDock) dock.width else 0).coerceAtLeast(1)
        orbit.height = (height - if (sideDock) 0 else dock.height).coerceAtLeast(1)
        val near = viewer.cameraNear.toDouble()
        val units = 2 * near * kotlin.math.tan(Math.toRadians(OrbitCamera.FOV) / 2) / orbit.height
        val left = -.5 * orbit.width * units
        val top = .5 * orbit.height * units
        // Keep the camera framing stable when the user hides the dock.
        studioCamera.setProjection(Camera.Projection.PERSPECTIVE, left, left+width*units,
            top-height*units, top, near, viewer.cameraFar.toDouble())
    }

    private fun resetCamera() {
        val bounds = contact
        if (bounds != null) {
            val scale = baseTransform[0]
            orbit.reset((scale*bounds.centerX + baseTransform[12]).toDouble(),
                (scale*bounds.centerY + baseTransform[13]).toDouble(),
                (scale*bounds.centerZ + baseTransform[14]).toDouble(), (scale*bounds.radius).toDouble())
        }
        refreshView()
    }

    private fun placeFloor(pose: GroundContact) {
        skinPlayer?.updateCasterBounds(pose)
        floor.place(pose, modelTransform, baseTransform[5])
    }

    private fun positionModel() {
        val asset = viewer.asset ?: return
        viewer.engine.transformManager.apply { setTransform(getInstance(asset.root), modelTransform) }
        contact?.let(::placeFloor)
    }

    private fun poseFilename(extension: String): String {
        val key = when (fighterEdition) {
            "DOA2 Ultimate Disc 2" -> "doa2u-$fighterKey"
            "DOA3 Japan 3.1" -> "doa3-$fighterKey"
            else -> keys[selected]
        }
        val outfit = if (fighterEdition.isEmpty()) outfitId else fightingOutfit
        return "%s-w%03d-m%03d-f%04d.%s".format(key, outfit, displayedSlot, displayedTick + 1, extension)
    }

    private fun captureImage() {
        if (capturing || pendingImage != null || !surface.isAvailable) return
        val foreground = surface.bitmap ?: return
        val bitmap = Bitmap.createBitmap(foreground.width, foreground.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        viewport.background.draw(canvas)
        canvas.drawBitmap(foreground, null, android.graphics.Rect(0, 0, bitmap.width, bitmap.height), null)
        foreground.recycle()
        val label = poseFilename("png")
        capturing = true
        worker.execute {
            var file: File? = null
            val result = runCatching {
                File.createTempFile("view-", ".png", cacheDir).also { target ->
                    file = target
                    target.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
                }
            }
            bitmap.recycle()
            runOnUiThread {
                capturing = false
                if (isDestroyed || isFinishing) { file?.delete(); return@runOnUiThread }
                result.onSuccess {
                    pendingImage = it
                    startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "image/png"
                        putExtra(Intent.EXTRA_TITLE, label)
                    }, 3)
                }.onFailure { file?.delete(); status.text = "画像を作成できません。 " + it.localizedMessage }
            }
        }
    }

    private fun openDisc(title: String) {
        requestedTitle = title
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }, 1)
    }

    private fun validateSelection(uri: Uri, expected: String) {
        titlePicker.isEnabled = false
        status.text = "ISOのタイトルを確認中…"
        motionEngine?.cancelBuild()
        val version = generation
        worker.execute {
            val result = runCatching {
                synchronized(Python::class.java) {
                    if (!Python.isStarted()) Python.start(AndroidPlatform(applicationContext))
                }
                val descriptor = contentResolver.openFileDescriptor(uri, "r") ?: throw FileNotFoundException("ISOを開けません。")
                val actual = descriptor.use { Python.getInstance().getModule("viewer_session").callAttr("identify_title", it.fd).toString() }
                require(actual == expected) { "${titleLabel(expected)} のISOを選んでください（選択中：${titleLabel(actual)}）。" }
            }
            runOnUiThread {
                if (!isDestroyed && generation == version) {
                    titlePicker.isEnabled = true
                    result.onSuccess { stageDisc(uri); load(uri, selectingDisc = true) }
                        .onFailure { status.text = it.localizedMessage ?: "ISOを確認できません。" }
                }
            }
        }
    }

    private fun chooseDestination() {
        val session = playback ?: return
        if (!save.isEnabled || saving) return
        freeze()
        val slot = displayedSlot
        val tick = displayedTick
        val filename = poseFilename("glb")
        motionEngine?.cancelBuild()
        val savedBlink = eyelidWeight[0]
        val version = generation
        saving = true
        save.isEnabled = false
        status.text = "停止位置のGLBを作成中…"
        worker.execute {
            var file: File? = null
            val result = runCatching {
                val target = File.createTempFile("pose-", ".glb", cacheDir)
                file = target
                session.callAttr("save", slot, tick, target.absolutePath, savedBlink)
                target
            }
            runOnUiThread {
                if (version != generation || isDestroyed) { file?.delete(); return@runOnUiThread }
                result.onSuccess { target ->
                    pendingSave = target
                    startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "model/gltf-binary"
                        putExtra(Intent.EXTRA_TITLE, filename)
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
        if (request == 3) {
            val file = pendingImage ?: return
            pendingImage = null
            if (result != RESULT_OK || uri == null) { file.delete(); return }
            worker.execute {
                val outcome = runCatching {
                    file.inputStream().use { input ->
                        checkNotNull(contentResolver.openOutputStream(uri, "wt")).use { input.copyTo(it) }
                    }
                }
                file.delete()
                runOnUiThread { if (!isDestroyed) status.text = outcome.fold(
                    { "スクリーンショットを保存しました。" }, { "画像の保存に失敗しました。 " + it.localizedMessage }) }
            }
            return
        }
        if (result != RESULT_OK || uri == null) {
            if (request == 1) requestedTitle = null
            if (request == 2) {
                pendingSave?.delete()
                pendingSave = null
                saving = false
                status.text = ""
                updateSave()
            }
            return
        }
        when (request) {
            1 -> {
                val expected = requestedTitle
                requestedTitle = null
                if (expected == null) {
                    stageDisc(uri)
                    load(uri, selectingDisc = true)
                } else validateSelection(uri, expected)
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
        pendingSince = 0L
        if (prepareNotice) {
            status.text = ""
            prepareNotice = false
        }
        waitingSince = 0L
        prefetchedAfter = -1
        controls.motions.firstOrNull { it.slot == displayedSlot }?.let(controls::showClip)
        requestedTick = displayedTick
        controls.showFrame(displayedTick)
    }

    private fun seekTo(tick: Int) {
        val selection = controls.motion
        freeze()
        selection?.let(controls::showClip)
        atEnd = false
        requestedTick = tick
        dispatchPose()
        updateSave()
    }

    private fun favoriteKey() = if (fighterEdition.isEmpty()) "doax/${keys[selected]}" else "$fighterEdition/$fighterKey"

    private data class HairGroup(val base: Int, val styles: List<Outfit>) {
        val title get() = if (base == 0) "初期衣装" else "衣装%02d".format(base)
        override fun toString() = title
    }

    private fun currentHairGroup() = hairGroups.firstOrNull { group -> group.styles.any { it.id == fightingOutfit } }

    private fun selectLook(modelId: Int) {
        if (modelId != fightingOutfit) iso?.let {
            load(it, displayedSlot, displayedTick, keepView = true, fighterCostume = modelId, fighter = fighterKey)
        }
    }

    private fun chooseGarment() {
        val key = "${favoriteKey()}/outfits"
        val current = currentHairGroup()?.styles?.firstOrNull { it.id == fightingOutfit }
        fun preferred(group: HairGroup) = group.styles.firstOrNull { it.title == current?.title }
            ?: group.styles.firstOrNull { it.id.toString() in getSharedPreferences("favorites", MODE_PRIVATE).getStringSet(key, emptySet()).orEmpty() } ?: group.styles.first()
        val group = currentHairGroup() ?: return
        val styles = group.styles
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val dialog = AlertDialog.Builder(this).setTitle(if (styles.size > 1) "衣装・髪型" else "衣装")
            .setView(layout).setNegativeButton("閉じる", null).create()
        val tabs = RadioGroup(this).apply { orientation = RadioGroup.HORIZONTAL; setPadding(dp(16), 0, dp(16), 0) }
        if (styles.size > 1) layout.addView(tabs)
        val page = FrameLayout(this)
        layout.addView(page)
        fun garments() = favoritePage(this, "衣装番号で検索", key,
            hairGroups.sortedBy(HairGroup::base), fightingOutfit, { preferred(it).id }, { group -> group.styles.map { it.id } },
            selectFiltered = { group, starred ->
                val style = preferred(group).takeIf { it.id.toString() in starred }
                    ?: group.styles.first { it.id.toString() in starred }
                selectLook(style.id)
            }, dismiss = dialog::dismiss) {
            selectLook(preferred(it).id)
        }
        fun show(hair: Boolean) {
            page.removeAllViews()
            page.addView(if (hair) favoritePage(this, "髪型・番号で検索", key, styles, fightingOutfit,
                Outfit::id, dismiss = dialog::dismiss) { selectLook(it.id) } else garments())
        }
        if (styles.size > 1) {
            for ((index, label) in listOf("衣装", "髪型").withIndex()) {
                tabs.addView(RadioButton(this).apply {
                    id = View.generateViewId()
                    text = label
                    buttonDrawable = null
                    gravity = Gravity.CENTER
                    styleChoice(this)
                    isChecked = index == 0
                    setOnClickListener { show(index == 1) }
                }, RadioGroup.LayoutParams(0, -2, 1f).apply { if (index > 0) leftMargin = dp(4) })
            }
        }
        show(false)
        dialog.window?.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        dialog.show()
    }

    private fun openMotionPicker() {
        val current = controls.motion ?: return
        chooseFavorite(this, "モーションを選ぶ", "モーション番号で検索",
            "${favoriteKey()}/motions", controls.motions, current.slot, Motion::slot,
            isPaired = { it.partnerSlot != null }) { next ->
            if (next != controls.motion) {
                controls.showClip(next)
                seekTo(0)
            }
        }
    }

    private fun startClock(restart: Boolean) {
        val continuous = playPrefs.getBoolean("continuous", false)
        val selected = controls.motion!!
        val playlist = controls.motions
        val current = if (restart && continuous) playlist.first() else selected
        timeline = MotionTimeline(playlist, current, if (restart) 0 else displayedTick,
            continuous, playPrefs.getBoolean("loop", true), playPrefs.getBoolean("slow", false))
        waitingSince = 0L
        prefetchedAfter = -1
        clock = System.nanoTime()
        atEnd = false
    }

    private fun togglePlayback() {
        if (playing) {
            freeze()
        } else {
            if (displayedSlot != controls.motion?.slot || displayedTick != requestedTick) return
            playing = true
            startClock(atEnd)
            controls.playing(true)
        }
        updateSave()
    }

    private fun dispatchPose(motion: Motion? = controls.motion, time: Long = System.nanoTime()) {
        val engine = motionEngine ?: return
        if (motion == null || saving) return
        val tick = requestedTick
        if (motion.slot == displayedSlot && tick == displayedTick && waitingSince == 0L) return
        try {
            val packet = engine.frame(motion, tick)
            if (packet == null) {
                if (playing && waitingSince == 0L) waitingSince = time
                if (pendingSince == 0L) pendingSince = time
                if (!prepareNotice && time - pendingSince >= 200_000_000L) {
                    status.text = "モーションを準備中…"
                    prepareNotice = true
                }
                return
            }
            pendingSince = 0L
            if (prepareNotice) {
                status.text = ""
                prepareNotice = false
            }
            if (waitingSince != 0L) {
                clock += time - waitingSince
                waitingSince = 0L
            }
            checkNotNull(skinPlayer).apply(packet)
            clothLighting?.apply(packet)
            val weight = packet.last()
            applyChestWeight(weight)
            contact?.let { it.update(packet, weight, engine.bounds); placeFloor(it) }
            displayedSlot = motion.slot
            displayedTick = tick
            controls.showClip(motion)
            controls.showFrame(tick)
            refreshView()
            if (playing && prefetchedAfter != motion.slot) {
                timeline.successor(motion)?.takeIf { it.slot != motion.slot }?.let(engine::warmNext)
                prefetchedAfter = motion.slot
            }
        } catch (e: Exception) {
            freeze()
            requestedTick = -1
            status.text = "モーションの準備に失敗しました。 " + e.localizedMessage
        }
        updateSave()
    }

    private fun applyChestWeight(weight: Float) {
        morphWeights[0] = maxOf(0f, weight)
        morphWeights[1] = maxOf(0f, -weight)
        val manager = viewer.engine.renderableManager
        for (instance in chestInstances) manager.setMorphWeights(instance, morphWeights, 0)
    }

    private data class Loaded(val session: PyObject, val info: JSONObject, val preview: PreviewStyles.Preview,
                              val slot: Int, val tick: Int)

    private fun load(uri: Uri, savedSlot: Int = -1, savedTick: Int = 0,
                     selectingDisc: Boolean = false, notice: String? = null, keepView: Boolean = false,
                     poseSession: PyObject? = null, fighterCostume: Int = -1, fighter: String = "kasumi") {
        val previousDisc = iso ?: discPrefs.getString("uri", null)?.let(Uri::parse)
        val previousSlot = displayedSlot
        val previousTick = displayedTick
        val previousCostume = fightingOutfit
        val previousKey = fighterKey
        val previousFighter = playback?.takeIf { poseSession == null && fighterEdition.isNotEmpty() && previousDisc == uri &&
            (fighter != previousKey || fighterCostume != fightingOutfit) }
        loadingDisc = uri
        val version = ++generation
        val key = keys[selected]
        freeze()
        playback = null
        blinkTimeline = null
        eyelidWeight[0] = 0f
        motionEngine?.close()
        motionEngine = null
        skinPlayer = null
        saving = pendingSave != null
        save.isEnabled = false
        resetView.isEnabled = false
        capture.isEnabled = false
        picker.isEnabled = false
        outfitPicker.isEnabled = false
        titlePicker.isEnabled = false
        val requestedOutfit = outfitId
        controls.visibility = View.GONE
        contact = null
        updateFloorVisibility()
        materialDepthWrites.clear()
        discardModel()
        status.text = if (poseSession == null) "ISOを読み込み中…" else "停止姿勢を作成中…"
        worker.execute {
            val outcome = runCatching {
                synchronized(Python::class.java) {
                    if (!Python.isStarted()) Python.start(AndroidPlatform(applicationContext))
                }
                val session = poseSession ?: run {
                    val descriptor = contentResolver.openFileDescriptor(uri, "r") ?: throw FileNotFoundException("ISOを開けません。")
                    descriptor.use { Python.getInstance().getModule("viewer_session")
                        .callAttr("open_session", it.fd, key, requestedOutfit, fighterCostume, fighter) }
                }
                val initial = JSONObject(session.callAttr("info").toString())
                val clips = initial.getJSONArray("clips")
                val restore = savedSlot >= 0 && (0 until clips.length()).any { i ->
                    val row = clips.getJSONArray(i)
                    row.getInt(0) == savedSlot && savedTick in 0 until row.getInt(1)
                }
                val slot = if (restore) savedSlot else initial.getInt("slot")
                val tick = if (restore) savedTick else initial.getInt("tick")
                val previewMethod = if (initial.has("edition")) "live_preview" else "preview"
                val bytes = session.callAttr(previewMethod, slot, tick, File(cacheDir, "model-previews").absolutePath,
                    modelCacheRevision).toJava(ByteArray::class.java)
                Loaded(session, JSONObject(session.callAttr("info").toString()),
                    PreviewStyles.prepare(bytes), slot, tick)
            }
            runOnUiThread {
                if (version != generation || isDestroyed) return@runOnUiThread
                loadingDisc = null
                titlePicker.isEnabled = true
                outcome.mapCatching { loaded ->
                    viewer.loadModelGlb(loaded.preview.buffer)
                    val asset = checkNotNull(viewer.asset) { "Filamentでモデルを開けません。" }
                    val jointCount = loaded.info.getInt("joints")
                    skinPlayer = FilamentSkinPlayer(asset, viewer.engine.renderableManager, loaded.preview.skins, jointCount)
                    clothLighting = loaded.preview.cloth.takeIf { it.isNotEmpty() }?.let {
                        ClothLighting(this, viewer.engine, asset, it)
                    }
                    fighterEdition = loaded.info.optString("edition")
                    if (!keepView) {
                        val bounds = loaded.preview.contact
                        val fit = loaded.info.optJSONArray("fit")
                        val scale = fit?.getDouble(3)?.toFloat() ?: (1f / bounds.radius)
                        val center = if (fit == null) floatArrayOf(bounds.centerX, bounds.centerY, bounds.centerZ)
                            else FloatArray(3) { fit.getDouble(it).toFloat() }
                        for (i in 0..2) {
                            baseTransform[i*5] = scale
                            baseTransform[12+i] = -scale * center[i]
                        }
                        baseTransform[14] -= 4f
                        baseTransform[15] = 1f
                        needsInitialFit = true
                        projectionDirty = true
                    }
                    contact = loaded.preview.contact
                    positionModel()
                    updateFloorVisibility()
                    viewer.engine.renderableManager.apply {
                        val instances = asset.renderableEntities.map { getInstance(it) }
                        for (instance in instances) setCulling(instance, false)
                        chestInstances = instances.filter { getMorphTargetCount(it) == 2 }.toIntArray()
                        eyelidInstances = instances.filter { getMorphTargetCount(it) == 1 }.toIntArray()
                        check(fighterEdition.isNotEmpty() || eyelidInstances.isNotEmpty()) { "まぶたの形状を読み込めません。" }
                    }
                    blinkTimeline = loaded.info.optJSONArray("blinks")?.let { scripts ->
                        BlinkTimeline((0 until scripts.length()).map { i ->
                            val script = scripts.getJSONObject(i)
                            val samples = script.getJSONArray("weights")
                            BlinkTimeline.Script(FloatArray(samples.length()) { samples.getDouble(it).toFloat() },
                                script.getInt("activeTicks"))
                        })
                    }
                    applyChestWeight(loaded.preview.contact.initialWeight)
                    viewer.animator?.updateBoneMatrices()
                    applyFinish()
                    displayedSlot = loaded.slot
                    displayedTick = loaded.tick
                    requestedTick = loaded.tick
                    atEnd = false
                    val modelSession = loaded.session
                    playback = modelSession
                    motionEngine = MotionEngine(cacheDir, jointCount, worker, { task -> runOnUiThread { task() } },
                                                loaded.preview.contact.forPlaybackBounds()) { m, file, cancel ->
                        Python.getInstance().getModule("motion_bake").callAttr("compile_clip", modelSession, m.slot,
                            m.frames, jointCount, file.absolutePath, cancel).toBoolean()
                    }
                    val fighting = fighterEdition.isNotEmpty()
                    val rows = loaded.info.getJSONArray("outfits")
                    val outfits = (0 until rows.length()).map { i ->
                        val row = rows.getJSONArray(i)
                        Outfit(row.getInt(0), row.getString(1))
                    }
                    val current = loaded.info.getInt("outfit")
                    if (fighting) {
                        val roster = loaded.info.getJSONArray("characters")
                        fightingCharacters = (0 until roster.length()).map { roster.getJSONArray(it).getString(0) }
                        fighterKey = loaded.info.getString("character")
                        bindCharacters((0 until roster.length()).map { roster.getJSONArray(it).getString(1) },
                            fightingCharacters.indexOf(fighterKey))
                        fightingOutfits = outfits
                        fightingOutfit = current
                    } else {
                        bindCharacters(labels, selected)
                        wardrobe = outfits
                        outfitId = current
                    }
                    val groups = loaded.info.optJSONArray("hairGroups")
                    hairGroups = if (fighting && groups != null) (0 until groups.length()).map { i ->
                        val group = groups.getJSONArray(i)
                        val entries = group.getJSONArray(1)
                        HairGroup(group.getInt(0), (0 until entries.length()).map { j ->
                            val entry = entries.getJSONArray(j)
                            Outfit(entry.getInt(0), entry.getString(1))
                        })
                    } else emptyList()
                    val group = currentHairGroup()?.takeIf { fighting }
                    val item = group?.title ?: outfits.first { it.id == current }.title
                    outfitPicker.text = if (group != null && group.styles.size > 1) "衣装・髪型" else item.replace(Regex("^衣装(\\d+)$"), "衣装 $1")
                    outfitPicker.contentDescription = if (group != null && group.styles.size > 1)
                        "$item · ${group.styles.first { it.id == current }.title} · 衣装・髪型" else "衣装 · $item"
                    picker.isEnabled = true
                    resetView.isEnabled = true
                    capture.isEnabled = true
                    outfitPicker.isEnabled = true
                    titlePicker.text = titleLabel(fighterEdition.ifEmpty { "DOAX" })
                    titlePicker.visibility = View.VISIBLE
                    titlePicker.isEnabled = true
                    controls.bind(loaded.info, loaded.slot, loaded.tick)
                    controls.motion?.let { motionEngine?.warm(it) }
                    refreshView()
                    updateSave()
                    iso = uri
                    val retained = !selectingDisc || rememberDisc(uri)
                    status.text = notice ?: if (retained) ""
                        else "この保存先の許可は一時的です。次回の自動読込には端末内のISOを選んでください。"
                }.onFailure { error ->
                    discardModel()
                    contact = null
                    updateFloorVisibility()
                    playback = null
                    motionEngine?.close()
                    motionEngine = null
                    skinPlayer = null
                    if (previousFighter != null) {
                        load(uri, previousSlot, previousTick, keepView = true, poseSession = previousFighter,
                            fighterCostume = previousCostume, fighter = previousKey, notice = "選択を開けなかったため、元のモデルを表示しています。")
                    } else if (selectingDisc && previousDisc != null && previousDisc != uri) {
                        forgetDisc(uri)
                        iso = null
                        load(previousDisc, previousSlot, previousTick, selectingDisc = true, fighterCostume = previousCostume, fighter = previousKey,
                            notice = "選んだISOを開けなかったため、元のISOを表示しています。")
                    } else {
                        if (selectingDisc || error is FileNotFoundException || error is SecurityException) {
                            forgetDisc(uri)
                            iso = null
                        }
                        titlePicker.text = "タイトル"
                        outfitPicker.isEnabled = fighterEdition.isEmpty() && iso != null && wardrobe.isNotEmpty()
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
        out.putBoolean("menuVisible", dock.visibility == View.VISIBLE)
        out.putString("requestedTitle", requestedTitle)
        out.putInt("selected", selected)
        out.putInt("outfit", outfitId)
        out.putString("fighter", if (loadingDisc == null || loadingDisc == iso) fighterKey else "kasumi")
        out.putInt("fighterCostume", if (loadingDisc == null || loadingDisc == iso) fightingOutfit else 0)
        out.putString("iso", (loadingDisc ?: iso)?.toString())
        out.putString("pending", pendingSave?.name)
        out.putString("image", pendingImage?.name)
        out.putInt("finish", finish.ordinal)
        out.putBoolean("rotating", rotating)
        out.putInt("slot", if (playback != null) displayedSlot else -1)
        out.putInt("tick", displayedTick)
    }

    override fun onResume() { super.onResume(); refreshView(); Choreographer.getInstance().postFrameCallback(this) }
    override fun onPause() {
        if (playing) freeze()
        orbit.cancel()
        blinkTimeline?.suspendClock()
        Choreographer.getInstance().removeFrameCallback(this)
        super.onPause()
    }
    override fun doFrame(time: Long) {
        if (playing) {
            val next = timeline.position((if (waitingSince != 0L) waitingSince else time) - clock)
            requestedTick = next.tick
            if (next.ended && displayedSlot == next.motion.slot && displayedTick == next.tick) {
                freeze()
                atEnd = true
                updateSave()
            } else {
                dispatchPose(next.motion, time)
            }
        } else if (requestedTick >= 0) {
            dispatchPose()
        }
        // A new model is framed after the controls and status line finish measuring.
        // Reloading a costume keeps both the orbit and the character's world transform.
        val measured = surface.width > 0 && surface.height > 0 && !viewport.isLayoutRequested && !panel.isLayoutRequested
        if (projectionDirty && measured) {
            updateCameraProjection()
            projectionDirty = false
        }
        if (needsInitialFit && contact != null && measured) {
            resetCamera()
            needsInitialFit = false
        }
        val cameraMoving = orbit.advance(time, rotating && playback != null && hasWindowFocus())
        if (cameraMoving) refreshView()
        if (playing || cameraMoving || orbit.touching || time - lastRender >= 30_000_000L) {
            if (viewer.asset != null && viewer.progress < 1f) refreshView()
            val blink = if (playback != null) blinkTimeline?.weightAt(time) ?: 0f else 0f
            if (blink != eyelidWeight[0] && playback != null) {
                eyelidWeight[0] = blink
                val manager = viewer.engine.renderableManager
                for (instance in eyelidInstances) manager.setMorphWeights(instance, eyelidWeight, 0)
                contact?.let { it.setBlink(blink); placeFloor(it) }
                refreshView()
            }
            if (renderFrames > 0) {
                studioCamera.lookAt(orbit.eyeX, orbit.eyeY, orbit.eyeZ, orbit.x, orbit.y, orbit.z, 0.0, 1.0, 0.0)
                viewer.render(time)
                lastRender = time
                renderFrames--
            }
        }
        Choreographer.getInstance().postFrameCallback(this)
    }
    private fun discardModel() {
        viewer.destroyModel()
        clothLighting?.close()
        clothLighting = null
    }

    override fun onDestroy() {
        ++generation
        motionEngine?.close()
        worker.shutdown()
        if (isFinishing) { pendingSave?.delete(); pendingImage?.delete() }
        if (surface.isAttachedToWindow) {
            floor.close()
            viewer.view.colorGrading = null
            discardModel()
            viewer.engine.destroyColorGrading(grading)
        }
        super.onDestroy()
    }
}
