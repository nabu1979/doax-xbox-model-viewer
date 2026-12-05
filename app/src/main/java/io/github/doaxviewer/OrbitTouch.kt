package io.github.doaxviewer

import android.view.MotionEvent
import android.view.View
import kotlin.math.hypot
import kotlin.math.ln

internal class OrbitTouch(private val camera: OrbitCamera, private val redraw: () -> Unit) : View.OnTouchListener {
    private var first = -1
    private var second = -1
    private var x = 0.0
    private var y = 0.0
    private var span = 0.0
    private var pairLift = -1L

    private fun sample(event: MotionEvent, apply: Boolean) {
        val a = event.findPointerIndex(first)
        if (a < 0) return
        val b = event.findPointerIndex(second)
        val x0 = event.getX(a).toDouble()
        val y0 = event.getY(a).toDouble()
        val x1 = if (b >= 0) event.getX(b).toDouble() else x0
        val y1 = if (b >= 0) event.getY(b).toDouble() else y0
        val cx = (x0+x1)*.5
        val cy = (y0+y1)*.5
        val separation = hypot(x1-x0, y1-y0)
        if (apply && (cx != x || cy != y || separation != span)) {
            if (pairLift >= 0) {
                camera.begin(pairLift)
                pairLift = -1
            }
            val zoom = if (span >= 1 && separation >= 1) ln(span / separation) else 0.0
            camera.move(cx-x, cy-y, zoom, b >= 0, event.eventTime)
        }
        x = cx
        y = cy
        span = separation
    }

    private fun bind(event: MotionEvent, omit: Int = -1) {
        val keep = (0 until event.pointerCount).filter { it != omit }.map(event::getPointerId)
        first = keep.firstOrNull() ?: -1
        second = keep.getOrNull(1) ?: -1
        sample(event, false)
    }

    override fun onTouch(v: View, e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                v.parent?.requestDisallowInterceptTouchEvent(true)
                pairLift = -1
                camera.begin(e.eventTime)
                bind(e)
            }
            MotionEvent.ACTION_POINTER_DOWN -> if (e.pointerCount == 2) {
                pairLift = -1
                camera.begin(e.eventTime)
                bind(e)
            }
            MotionEvent.ACTION_MOVE -> sample(e, true)
            MotionEvent.ACTION_POINTER_UP -> if (e.getPointerId(e.actionIndex) in listOf(first,second)) {
                sample(e, true)
                bind(e, e.actionIndex)
                if (second == -1) pairLift = e.eventTime else camera.begin(e.eventTime)
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (e.actionMasked == MotionEvent.ACTION_CANCEL) camera.cancel()
                else {
                    sample(e, true)
                    camera.end(e.eventTime)
                }
                first = -1
                second = -1
                pairLift = -1
                v.parent?.requestDisallowInterceptTouchEvent(false)
            }
        }
        redraw()
        return true
    }
}
