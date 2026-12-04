package io.github.doaxviewer

data class Motion(val slot: Int, val frames: Int, val commonSlot: Int? = null, val action: Int? = null,
                val tagSlot: Int? = null, val partner: String? = null, val partnerSlot: Int? = null,
                val switchesAtEnd: Boolean = false) {
    val displayNumber get() = tagSlot ?: action ?: commonSlot ?: slot
    val grouped get() = action != null
    override fun toString() = when {
        partnerSlot != null -> "タッグ単体 %03d（%s %03d と同時開始）".format(tagSlot, partner, partnerSlot)
        tagSlot != null -> "タッグ単体 %03d（相方：%s）".format(tagSlot, partner)
        switchesAtEnd -> "連結モーション %03d（切替先の先頭まで）".format(action)
        action != null -> "連結モーション %03d".format(action)
        commonSlot != null -> "共通モーション %03d".format(commonSlot)
        else -> "モーション %03d".format(slot)
    }
}

internal data class MotionPosition(val motion: Motion, val tick: Int, val ended: Boolean)

/** A clock over either one clip or the displayed playlist, in original (60 Hz) frame units. */
internal class MotionTimeline(clips: List<Motion>, current: Motion, tick: Int,
                              continuous: Boolean, private val loop: Boolean, slow: Boolean) {
    private val playlist = if (continuous) clips else listOf(current)
    private val fps = if (slow) 30L else 60L
    private val ends = LongArray(playlist.size)
    private val start: Long
    init {
        var total = 0L
        for (i in playlist.indices) {
            require(playlist[i].frames > 0)
            total += playlist[i].frames
            ends[i] = total
        }
        val index = playlist.indexOf(current)
        require(index >= 0 && tick in 0 until current.frames)
        start = ends[index] - current.frames + tick
    }

    fun successor(motion: Motion): Motion? {
        val i = playlist.indexOf(motion)
        if (i < 0) return null
        return playlist.getOrNull(i + 1) ?: playlist.first().takeIf { loop }
    }

    fun position(elapsedNanos: Long): MotionPosition {
        val elapsed = elapsedNanos.coerceAtLeast(0)
        val cursor = start + elapsed / 1_000_000_000L * fps + elapsed % 1_000_000_000L * fps / 1_000_000_000L
        val length = ends.last()
        val frame = if (loop) cursor % length else minOf(cursor, length - 1)
        val found = ends.binarySearch(frame + 1)
        val index = if (found >= 0) found else -found - 1
        val motion = playlist[index]
        return MotionPosition(motion, (frame - ends[index] + motion.frames).toInt(), !loop && cursor >= length)
    }
}
