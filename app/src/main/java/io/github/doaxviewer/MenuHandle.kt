package io.github.doaxviewer

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.widget.ImageButton

/** A short visible tab inside a larger touch target along the panel edge. */
internal class MenuHandle(context: Context, private val sideDock: Boolean) : ImageButton(context) {
    companion object {
        private const val FACE_DP = 20
    }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val chevron = Path()
    var expanded = true
        set(value) {
            field = value
            contentDescription = if (value) "メニューを非表示" else "メニューを表示"
            invalidate()
        }

    init {
        background = null
        isFocusable = true
    }

    override fun drawableStateChanged() {
        super.drawableStateChanged()
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val save = canvas.save()
        if (sideDock) {
            canvas.translate(0f, height.toFloat())
            canvas.rotate(-90f)
        }
        val w = (if (sideDock) height else width).toFloat()
        val h = (if (sideDock) width else height).toFloat()
        canvas.translate(0f, h - dp(FACE_DP))
        canvas.scale(w / 84f, dp(FACE_DP) / FACE_DP.toFloat())
        paint.style = Paint.Style.FILL
        paint.color = if (isPressed || isFocused) 0xdc53545b.toInt() else 0xa6414249.toInt()
        // The straight lower edge meets the panel. Keep only the two outer corners rounded.
        canvas.clipRect(6f, 0f, 78f, 20f)
        canvas.drawRoundRect(6f, 0f, 78f, 29f, 9f, 9f, paint)
        val tip = if (expanded) 13f else 7f
        val ends = 20f - tip
        chevron.rewind()
        chevron.moveTo(36f, ends)
        chevron.lineTo(42f, tip)
        chevron.lineTo(48f, ends)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 2f
        paint.color = 0xfffafafa.toInt()
        canvas.drawPath(chevron, paint)
        canvas.restoreToCount(save)
    }
}
