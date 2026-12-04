package io.github.doaxviewer

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.widget.ImageButton

/** A short visible tab inside a larger touch target along the panel edge. */
internal class MenuHandle(context: Context, private val sideDock: Boolean) : ImageButton(context) {
    companion object {
        const val FACE_DP = 26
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
        paint.color = if (isPressed || isFocused) 0xf15c5d64.toInt() else 0xe637383f.toInt()
        canvas.drawRoundRect(.5f, .5f, 83.5f, 25.5f, 8f, 8f, paint)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 1f
        paint.color = if (isFocused) 0xffe2e3e7.toInt() else 0x708b8c94
        canvas.drawRoundRect(.5f, .5f, 83.5f, 25.5f, 8f, 8f, paint)
        val tip = if (expanded) 16f else 10f
        val ends = 26f - tip
        chevron.rewind()
        chevron.moveTo(36f, ends)
        chevron.lineTo(42f, tip)
        chevron.lineTo(48f, ends)
        paint.strokeWidth = 2f
        paint.color = 0xfff2f2f4.toInt()
        canvas.drawPath(chevron, paint)
        paint.color = 0xffacadb4.toInt()
        canvas.drawLine(63f, 13f, 75f, 13f, paint)
        canvas.restoreToCount(save)
    }
}
