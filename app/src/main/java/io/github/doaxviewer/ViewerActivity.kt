package io.github.doaxviewer

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.Choreographer
import android.view.SurfaceView
import android.view.View
import android.widget.*
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import com.google.android.filament.IndirectLight
import com.google.android.filament.Renderer
import com.google.android.filament.utils.Manipulator
import com.google.android.filament.utils.ModelViewer
import com.google.android.filament.utils.Utils
import java.io.File
import java.nio.ByteBuffer
import java.util.concurrent.Executors

class ViewerActivity : Activity(), Choreographer.FrameCallback {
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var viewer: ModelViewer
    private lateinit var source: Button
    private lateinit var save: Button
    private lateinit var picker: Spinner
    private lateinit var status: TextView
    private val keys = listOf("hitomi", "ayane", "kasumi", "tina", "helena", "leifang", "lisa", "christie")
    private val labels = listOf("ヒトミ · Aries", "あやね · Nymph", "かすみ · Cyclamen", "ティナ · Sirius",
        "エレナ · Panache", "レイファン · Robin", "リサ · Brigit", "クリスティ · Lapis lazuli")
    private var iso: Uri? = null
    private var current: File? = null
    private var pendingSave: File? = null
    private var selected = 0
    private var generation = 0
    private fun dp(value: Int) = (resources.displayMetrics.density * value).toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        Utils.init()
        selected = state?.getInt("selected") ?: 0
        iso = state?.getString("iso")?.let(Uri::parse)
        pendingSave = state?.getString("pending")?.let { File(cacheDir, it) }
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(244, 243, 239))
        }
        val surface = SurfaceView(this)
        val controls = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16),dp(6),dp(16),dp(8)) }
        picker = Spinner(this).apply {
            adapter = ArrayAdapter(this@ViewerActivity, android.R.layout.simple_spinner_dropdown_item, labels)
            contentDescription = "キャラクターと衣装"
            setSelection(selected)
        }
        controls.addView(picker)
        val buttons = LinearLayout(this)
        source = Button(this).apply { text = "ISOを選ぶ"; setOnClickListener { openDisc() } }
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
        viewer.renderer.clearOptions = Renderer.ClearOptions().apply {
            clear = true
            clearColor = floatArrayOf(0.29f, 0.33f, 0.36f, 1f)
        }
        viewer.scene.indirectLight = IndirectLight.Builder()
            .irradiance(1, floatArrayOf(0.9f,0.9f,0.9f)).intensity(30000f).build(viewer.engine)
        viewer.engine.lightManager.apply {
            setDirection(getInstance(viewer.light), -0.45f,-0.7f,0.65f)
        }
        surface.setOnTouchListener { _, event -> viewer.onTouchEvent(event); true }
        picker.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onNothingSelected(parent: AdapterView<*>?) {}
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                if (position != selected) { selected = position; iso?.let(::load) }
            }
        }
        iso?.let(::load)
    }

    private fun openDisc() {
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }, 1)
    }

    private fun chooseDestination() {
        pendingSave = current ?: return
        startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "model/gltf-binary"
            putExtra(Intent.EXTRA_TITLE, keys[selected] + "-standing.glb")
        }, 2)
    }

    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        super.onActivityResult(request,result,data)
        val uri = data?.data
        if (result != RESULT_OK || uri == null) { if (request == 2) pendingSave = null; return }
        when (request) {
            1 -> {
                try { contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
                catch (_: SecurityException) { /* The temporary activity grant is sufficient. */ }
                iso = uri
                load(uri)
            }
            2 -> {
                val file = pendingSave ?: return
                pendingSave = null
                save.isEnabled = false
                val input = runCatching { file.inputStream() }.getOrElse {
                    status.text = "一時ファイルを読み取れません。ISOをもう一度選んでください。"
                    save.isEnabled = current != null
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
                    runOnUiThread {
                        if (version == generation && !isDestroyed) {
                            status.text = outcome.fold({ "GLBを保存しました。" }, { "保存に失敗しました。 " + it.localizedMessage })
                            save.isEnabled = current != null
                        }
                    }
                }
            }
        }
    }

    private fun load(uri: Uri) {
        val version = ++generation
        val key = keys[selected]
        val previous = current
        current = null
        save.isEnabled = false
        source.isEnabled = false
        picker.isEnabled = false
        viewer.destroyModel()
        status.text = labels[selected] + " をISOから変換中…"
        worker.execute {
            val file = File.createTempFile("standing-", ".glb", cacheDir)
            val outcome = runCatching {
                synchronized(Python::class.java) {
                    if (!Python.isStarted()) Python.start(AndroidPlatform(applicationContext))
                }
                val descriptor = contentResolver.openFileDescriptor(uri, "r") ?: error("ISOを開けません。")
                descriptor.use {
                    Python.getInstance().getModule("exporter").callAttr("export_fd", it.fd, key, file.absolutePath)
                }
                val bytes = file.readBytes()
                ByteBuffer.allocateDirect(bytes.size).apply { put(bytes); flip() }
            }
            runOnUiThread {
                if (version != generation || isDestroyed) { file.delete(); return@runOnUiThread }
                source.isEnabled = true
                picker.isEnabled = true
                val loaded = outcome.mapCatching { buffer ->
                    viewer.loadModelGlb(buffer)
                    checkNotNull(viewer.asset) { "Filamentでモデルを開けません。" }
                    viewer.transformToUnitCube()
                }
                loaded.onSuccess {
                    current = file
                    save.isEnabled = true
                    status.text = "ドラッグで回転 · ピンチでズーム"
                }.onFailure {
                    file.delete()
                    status.text = it.localizedMessage ?: "読み込みに失敗しました。"
                }
                if (previous != pendingSave) previous?.delete()
            }
        }
    }

    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putInt("selected", selected)
        out.putString("iso", iso?.toString())
        out.putString("pending", pendingSave?.name)
    }

    override fun onResume() { super.onResume(); Choreographer.getInstance().postFrameCallback(this) }
    override fun onPause() { Choreographer.getInstance().removeFrameCallback(this); super.onPause() }
    override fun doFrame(time: Long) {
        if (viewer.asset != null) viewer.render(time)
        Choreographer.getInstance().postFrameCallback(this)
    }
    override fun onDestroy() {
        ++generation
        worker.shutdown()
        if (current != pendingSave) current?.delete()
        super.onDestroy()
    }
}
