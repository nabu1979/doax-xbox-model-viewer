package io.github.doaxviewer

import android.content.Context
import android.view.View
import android.widget.*
import org.json.JSONObject

class MotionControls(context: Context, openPicker: () -> Unit, val seek: (Int) -> Unit,
                     val toggle: () -> Unit, optionChanged: () -> Unit) : LinearLayout(context) {
    private val picker = Button(context)
    private val play = ImageButton(context)
    private val bar = SeekBar(context)
    private val counter = TextView(context)
    var motions = emptyList<Motion>()
        private set
    var motion: Motion? = null
        private set

    init {
        orientation = VERTICAL
        val top = LinearLayout(context).apply {
            isBaselineAligned = false
            gravity = android.view.Gravity.CENTER_VERTICAL
        }
        styleButton(picker)
        picker.setOnClickListener { openPicker() }
        picker.contentDescription = "モーション選択"
        top.addView(picker, LayoutParams(0, -2, 1f))
        playing(false)
        play.setPadding(dp(8), dp(4), dp(8), dp(4))
        play.setOnClickListener { toggle() }
        top.addView(play, LayoutParams(dp(48), dp(CONTROL_HEIGHT_DP)))
        addView(top)
        val bottom = LinearLayout(context)
        bottom.gravity = android.view.Gravity.CENTER_VERTICAL
        val prefs = context.getSharedPreferences("playback", Context.MODE_PRIVATE)
        for ((key, label) in listOf("loop" to "ループ", "continuous" to "連続", "slow" to "0.5x")) {
            val chip = ToggleButton(context).apply {
                textOn = label
                textOff = label
                textSize = 12f
                styleButton(this)
                setPadding(dp(3), 0, dp(3), 0)
                isChecked = prefs.getBoolean(key, key == "loop")
                fun tint() {
                    fill(if (isChecked) 0xff9ce4ce.toInt() else 0xff32393c.toInt())
                    setTextColor(if (isChecked) 0xff112d29.toInt() else android.graphics.Color.WHITE)
                }
                tint()
                setOnCheckedChangeListener { _, checked ->
                    prefs.edit().putBoolean(key, checked).apply()
                    tint()
                    optionChanged()
                }
            }
            bottom.addView(chip, LayoutParams(-2, dp(CONTROL_HEIGHT_DP)).apply { rightMargin = dp(2) })
        }
        bar.minimumHeight = dp(24)
        bar.contentDescription = "フレーム"
        bottom.addView(bar, LayoutParams(0, -2, 1f))
        bottom.addView(counter)
        addView(bottom)
        bar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onStartTrackingTouch(v: SeekBar) {}
            override fun onStopTrackingTouch(v: SeekBar) {}
            override fun onProgressChanged(v: SeekBar, progress: Int, fromUser: Boolean) {
                if (fromUser) seek(progress)
            }
        })
        visibility = GONE
    }

    fun bind(info: JSONObject, slot: Int, tick: Int) {
        val clips = info.getJSONArray("clips")
        val commonBase = info.optInt("commonMotionBase", Int.MAX_VALUE)
        val tagBase = info.optInt("tagMotionBase", Int.MAX_VALUE)
        val tagSlots = info.optInt("tagSlots", 1)
        val partners = info.optJSONObject("tagPartners")
        val paired = info.optJSONObject("pairedTags")
        motions = (0 until clips.length()).map {
            val row = clips.getJSONArray(it)
            val key = row.getInt(0)
            Motion(key, row.getInt(1), commonSlot = if (key in commonBase until tagBase) key - commonBase else null,
                tagSlot = if (key >= tagBase) (key - tagBase) % tagSlots else null,
                partner = if (key >= tagBase) partners?.getString(((key - tagBase) / tagSlots).toString()) else null,
                partnerSlot = if (paired?.has(key.toString()) == true) paired.getInt(key.toString()) else null)
        }.sortedWith(compareBy(Motion::displayNumber, Motion::slot))
        val index = motions.indexOfFirst { it.slot == slot }
        activate(motions[index])
        showFrame(tick)
        visibility = VISIBLE
    }

    private fun activate(next: Motion) {
        motion = next
        picker.text = next.toString()
        bar.max = next.frames - 1
    }
    fun showClip(next: Motion) {
        if (motion == next) return
        activate(next)
    }

    fun playing(value: Boolean) {
        play.setImageResource(if (value) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play)
        play.contentDescription = if (value) "一時停止" else "再生"
        play.isSelected = value
        play.setColorFilter(if (value) 0xff132e2a.toInt() else android.graphics.Color.WHITE)
        play.fill(if (value) 0xff9ce4ce.toInt() else 0xff32393c.toInt())
    }
    fun showFrame(tick: Int) {
        bar.progress = tick
        counter.text = "${tick+1} / ${motion?.frames}"
    }
}
