package io.github.doaxviewer

import android.content.Context
import android.graphics.Rect
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityManager

/** Fade the existing dock without changing the shape of the rendering surface. */
internal class IdlePanel(private val dock: View, private val canHide: () -> Boolean) {
    private val accessibility = dock.context.getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager
    private var hidden = false
    private var touching = false
    private var revealOnly = false
    private val hide = Runnable {
        if (!touching && canHide() && dock.hasWindowFocus() && !accessibility.isTouchExplorationEnabled) {
            hidden = true
            dock.animate().alpha(0f).setDuration(220).start()
        }
    }

    fun show() {
        dock.removeCallbacks(hide)
        dock.animate().cancel()
        dock.alpha = 1f
        hidden = false
    }

    fun schedule() {
        dock.removeCallbacks(hide)
        if (!touching && dock.hasWindowFocus()) dock.postDelayed(hide, 4000L)
    }

    fun touch(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val area = Rect()
                val location = IntArray(2)
                dock.getLocationOnScreen(location)
                area.set(location[0],location[1],location[0]+dock.width,location[1]+dock.height)
                revealOnly = hidden && area.contains(event.rawX.toInt(), event.rawY.toInt())
                touching = true
                show()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                touching = false
                val consume = revealOnly
                revealOnly = false
                schedule()
                return consume
            }
        }
        return revealOnly
    }

    fun suspend() {
        touching = false
        revealOnly = false
        show()
    }
}
