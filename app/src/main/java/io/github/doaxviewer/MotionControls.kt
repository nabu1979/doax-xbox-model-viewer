package io.github.doaxviewer

import android.content.Context
import android.view.View
import android.widget.*
import org.json.JSONObject

data class Motion(val slot: Int, val frames: Int) {
    override fun toString() = "モーション %03d".format(slot)
}

class MotionControls(context: Context, val select: (Motion) -> Unit, val seek: (Int) -> Unit,
                     val toggle: () -> Unit) : LinearLayout(context) {
    private val picker = Spinner(context)
    private val play = ImageButton(context)
    private val bar = SeekBar(context)
    private val counter = TextView(context)
    private var motions = emptyList<Motion>()
    var motion: Motion? = null
        private set

    init {
        orientation = VERTICAL
        val top = LinearLayout(context).apply {
            isBaselineAligned = false
            gravity = android.view.Gravity.CENTER_VERTICAL
        }
        picker.minimumHeight = dp(CONTROL_HEIGHT_DP)
        picker.contentDescription = "モーション選択"
        top.addView(picker, LayoutParams(0, -2, 1f))
        playing(false)
        play.setPadding(dp(8), dp(4), dp(8), dp(4))
        play.setOnClickListener { toggle() }
        top.addView(play, LayoutParams(dp(48), dp(CONTROL_HEIGHT_DP)))
        addView(top)
        val bottom = LinearLayout(context)
        bottom.gravity = android.view.Gravity.CENTER_VERTICAL
        bar.minimumHeight = dp(24)
        bar.contentDescription = "フレーム"
        bottom.addView(bar, LayoutParams(0, -2, 1f))
        bottom.addView(counter)
        addView(bottom)
        picker.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onNothingSelected(parent: AdapterView<*>?) {}
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                val next = motions.getOrNull(position) ?: return
                if (motion != next) { activate(next); select(next) }
            }
        }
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
        motions = (0 until clips.length()).map {
            val row = clips.getJSONArray(it)
            Motion(row.getInt(0), row.getInt(1))
        }
        val index = motions.indexOfFirst { it.slot == slot }
        activate(motions[index])
        picker.adapter = ArrayAdapter(context, android.R.layout.simple_spinner_item, motions).apply {
            setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
        picker.setSelection(index, false)
        showFrame(tick)
        visibility = VISIBLE
    }

    private fun activate(next: Motion) {
        motion = next
        bar.max = next.frames - 1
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
