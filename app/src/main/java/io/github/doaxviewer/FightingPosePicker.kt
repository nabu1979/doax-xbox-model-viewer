package io.github.doaxviewer

import android.app.Activity
import android.app.AlertDialog
import android.view.View
import android.widget.*

internal fun chooseFightingPose(activity: Activity, clips: List<Motion>, slot: Int, tick: Int,
                                apply: (Motion, Int) -> Unit) {
    val select = Spinner(activity)
    select.contentDescription = "モーション選択"
    select.adapter = ArrayAdapter(activity, android.R.layout.simple_spinner_dropdown_item, clips)
    select.setSelection(clips.indexOfFirst { it.slot == slot })
    val bar = SeekBar(activity).apply { contentDescription = "フレーム" }
    val counter = TextView(activity)
    fun show(frame: Int) {
        val clip = clips[select.selectedItemPosition]
        bar.max = clip.frames - 1
        bar.progress = frame
        counter.text = "フレーム  ${bar.progress + 1} / ${clip.frames}"
    }
    show(tick)
    var last = select.selectedItemPosition
    select.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
        override fun onNothingSelected(view: AdapterView<*>?) {}
        override fun onItemSelected(parent: AdapterView<*>?, view: View?, index: Int, id: Long) {
            if (index != last) { last = index; show(0) }
        }
    }
    bar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
        override fun onStartTrackingTouch(view: SeekBar) {}
        override fun onStopTrackingTouch(view: SeekBar) {}
        override fun onProgressChanged(view: SeekBar, value: Int, user: Boolean) {
            counter.text = "フレーム  ${value + 1} / ${clips[select.selectedItemPosition].frames}"
        }
    })
    val box = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        val pad = (20 * resources.displayMetrics.density).toInt()
        setPadding(pad, pad/2, pad, pad/2)
        addView(select); addView(counter); addView(bar)
    }
    AlertDialog.Builder(activity).setTitle("停止姿勢を選ぶ").setView(box)
        .setNegativeButton("キャンセル", null)
        .setPositiveButton("表示") { _, _ -> apply(clips[select.selectedItemPosition], bar.progress) }.show()
}
