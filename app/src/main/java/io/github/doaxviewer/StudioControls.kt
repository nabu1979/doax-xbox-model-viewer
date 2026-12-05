package io.github.doaxviewer

import android.app.Activity
import android.app.AlertDialog
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.ColorDrawable
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.widget.*

internal enum class Backdrop(val label: String, val color: Int, val panel: Int, val alternate: Int = color) {
    DARK("ダーク", 0xff17181c.toInt(), 0xff202126.toInt()),
    LIGHT("ライト", 0xffe9e7e1.toInt(), 0xff55534c.toInt()),
    CHECKER("チェッカー", 0xffc9c9c9.toInt(), 0xff484848.toInt(), 0xffa8a8a8.toInt());

    fun drawable(view: View) = if (this == CHECKER) {
        val tile = Bitmap.createBitmap(24, 24, Bitmap.Config.ARGB_8888)
        tile.density = Bitmap.DENSITY_NONE
        val canvas = Canvas(tile)
        canvas.drawColor(color)
        val paint = Paint().apply { this.color = alternate }
        canvas.drawRect(12f, 0f, 24f, 12f, paint)
        canvas.drawRect(0f, 12f, 12f, 24f, paint)
        BitmapDrawable(view.resources, tile).apply {
            setTileModeXY(Shader.TileMode.REPEAT, Shader.TileMode.REPEAT)
            isFilterBitmap = false
        }
    } else ColorDrawable(color)
}
internal enum class Finish(val label: String) { TEXTURE("通常"), WIRE("ワイヤー"), CLAY("クレイ") }

internal fun View.dp(n: Int) = (resources.displayMetrics.density * n + 0.5f).toInt()

// Keep a 36 dp touch row around the 32 dp button face. Wrap taller text at large font scales.
internal const val CONTROL_HEIGHT_DP = 36

internal fun View.fill(color: Int, radius: Int = 8) {
    val shape = GradientDrawable().apply { setColor(color); cornerRadius = dp(radius).toFloat() }
    background = RippleDrawable(ColorStateList.valueOf(0x32888888), InsetDrawable(shape, 0, dp(2), 0, dp(2)), null)
}

internal fun styleButton(button: Button, primary: Boolean = false) = button.apply {
    isAllCaps = false
    minHeight = dp(CONTROL_HEIGHT_DP)
    minimumHeight = minHeight
    minWidth = 0
    minimumWidth = 0
    setPadding(dp(8), 0, dp(8), 0)
    setTextColor(ColorStateList(arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
        intArrayOf(0xffb0b6b7.toInt(), if (primary) 0xff112d29.toInt() else Color.WHITE)))
    fill(if (primary) 0xff9ce4ce.toInt() else 0xff32393c.toInt())
}

internal fun styleChoice(button: CompoundButton) = button.apply {
    styleButton(this)
    val states = arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf())
    backgroundTintList = ColorStateList(states, intArrayOf(0xff9ce4ce.toInt(), 0xff32393c.toInt()))
    setTextColor(ColorStateList(states, intArrayOf(0xff112d29.toInt(), Color.WHITE)))
}

internal fun showDisplayOptions(activity: Activity, backdrop: Backdrop, finish: Finish, shadows: Boolean,
        grid: Boolean, rotate: Boolean, onBackground: (Backdrop) -> Unit, onFinish: (Finish) -> Unit,
        onShadow: (Boolean) -> Unit, onGrid: (Boolean) -> Unit, onRotate: (Boolean) -> Unit) {
    val box = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20),dp(4),dp(20),dp(2)) }
    fun choices(title: String, labels: List<String>, selected: Int, action: (Int) -> Unit) {
        box.addView(TextView(activity).apply { text = title; textSize = 14f })
        val group = RadioGroup(activity).apply { orientation = RadioGroup.HORIZONTAL }
        labels.forEachIndexed { index, label ->
            group.addView(RadioButton(activity).apply {
                id = View.generateViewId()
                text = label
                minHeight = dp(CONTROL_HEIGHT_DP)
                minimumHeight = minHeight
                isChecked = selected == index
                setOnClickListener { action(index) }
            }, RadioGroup.LayoutParams(-2, -2, 1f))
        }
        box.addView(group)
    }
    choices("背景", Backdrop.values().map { it.label }, backdrop.ordinal) { onBackground(Backdrop.values()[it]) }
    choices("モデル表示", Finish.values().map { it.label }, finish.ordinal) { onFinish(Finish.values()[it]) }
    fun toggle(label: String, active: Boolean, change: (Boolean) -> Unit) {
        box.addView(Switch(activity).apply {
            minimumHeight = dp(CONTROL_HEIGHT_DP)
            text = label; isChecked = active; gravity = Gravity.CENTER_VERTICAL
            setOnCheckedChangeListener { _, value -> change(value) }
        }, -1, -2)
    }
    toggle("床の影", shadows, onShadow)
    toggle("床のグリッド", grid, onGrid)
    toggle("自動回転", rotate, onRotate)
    val dialog = AlertDialog.Builder(activity).setTitle("表示").setView(ScrollView(activity).apply { addView(box) })
        .setNegativeButton("閉じる", null).create()
    dialog.show()
}
