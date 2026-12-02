package io.github.doaxviewer

import kotlin.random.Random

/** The face controller keeps time at 60 Hz even when the body's motion is stopped. */
internal class BlinkTimeline(private val scripts: List<Script>,
                             private val randomWord: () -> Int = { Random.nextInt(32768) }) {
    data class Script(val weights: FloatArray, val activeTicks: Int)

    private fun waitTicks(): Int = 60 + randomWord() * 540 / 32767
    private var nextStart = (waitTicks() - 1).toLong()
    private var start = 0L
    private var current: Script? = null
    private var lastTime: Long? = null
    private var elapsed = 0L

    fun suspendClock() { lastTime = null }

    fun weightAt(timeNanos: Long): Float {
        lastTime?.let { elapsed += (timeNanos - it).coerceAtLeast(0L) }
        lastTime = timeNanos
        val tick = elapsed / 1_000_000_000L * 60 + elapsed % 1_000_000_000L * 60 / 1_000_000_000L
        while (tick >= nextStart) {
            start = nextStart
            val wait = waitTicks()
            val script = scripts[randomWord() % scripts.size]
            current = script
            // Native idle countdown also advances between individual eye commands.
            nextStart = start + script.activeTicks + wait
        }
        val script = current ?: return 0f
        val offset = tick - start
        return if (offset < script.weights.size) script.weights[offset.toInt()] else 0f
    }
}
