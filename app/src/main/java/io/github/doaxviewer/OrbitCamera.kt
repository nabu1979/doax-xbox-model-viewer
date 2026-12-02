package io.github.doaxviewer

import kotlin.math.*

/** Orbit, logarithmic distance and screen-plane translation in the displayed model's coordinates. */
internal class OrbitCamera {
    var width = 1
    var height = 1
    var radius = 1.0
        private set
    var distance = 3.0
        private set
    var yaw = 0.0
        private set
    var pitch = 0.0
        private set
    var x = 0.0
        private set
    var y = 0.0
        private set
    var z = -4.0
        private set
    var touching = false
        private set
    private val velocity = DoubleArray(5)
    private var trackingVelocity = false
    private var lastInput = 0L
    private var lastFrame = 0L
    val eyeX get() = x + distance * sin(yaw) * cos(pitch)
    val eyeY get() = y + distance * sin(pitch)
    val eyeZ get() = z + distance * cos(yaw) * cos(pitch)

    fun reset(cx: Double, cy: Double, cz: Double, r: Double) {
        cancel()
        x = cx
        y = cy
        z = cz
        radius = r.coerceAtLeast(.0001)
        val vertical = Math.toRadians(FOV)
        val aperture = min(vertical, vertical * width / height)
        distance = (1.02 * radius / sin(aperture / 2)).coerceIn(1.6 * radius, 8 * radius)
        // The original front view faces +Z. Its screen-right points towards world -X.
        yaw = atan2(-.85, -1.0)
        pitch = atan2(.5, hypot(.85, 1.0))
    }

    fun cancel() {
        touching = false
        velocity.fill(0.0)
        trackingVelocity = false
        lastFrame = 0L
    }

    fun begin(ms: Long) {
        cancel()
        touching = true
        lastInput = ms
    }

    fun end(ms: Long) {
        if (ms - lastInput > 90) velocity.fill(0.0)
        touching = false
        lastFrame = 0L
    }

    fun move(dx: Double, dy: Double, logRatio: Double, twoFingers: Boolean, ms: Long) {
        if (dx == 0.0 && dy == 0.0 && logRatio == 0.0) return
        val radiansPerPixel = 2 * PI / height
        val a = if (twoFingers) 0.0 else -dx * radiansPerPixel
        val b = if (twoFingers) 0.0 else dy * radiansPerPixel
        val u = if (twoFingers) dx else 0.0
        val v = if (twoFingers) dy else 0.0
        val dt = (ms - lastInput).coerceAtLeast(4) * .001
        val deltas = doubleArrayOf(a, b, logRatio, u, v)
        // Smooth only the release velocity. The pose below consumes the complete touch delta.
        val gain = if (trackingVelocity) 1.0 - exp(-dt/.025) else 1.0
        for (i in velocity.indices) velocity[i] += gain * (deltas[i]/dt - velocity[i])
        trackingVelocity = true
        apply(a, b, logRatio, u, v)
        lastInput = ms
    }

    private fun apply(a: Double, b: Double, zoom: Double, panX: Double, panY: Double) {
        yaw = (yaw + a) % (2 * PI)
        val limit = PI / 2 - .005
        pitch = (pitch + b).coerceIn(-limit, limit)
        distance = (distance * exp(zoom)).coerceIn(radius * .08, radius * 32)
        val pixels = 2 * distance * tan(Math.toRadians(FOV) / 2) / height
        val right = -panX * pixels
        val up = panY * pixels
        x += right*cos(yaw) - up*sin(yaw)*sin(pitch)
        y += up*cos(pitch)
        z += -right*sin(yaw) - up*cos(yaw)*sin(pitch)
    }

    fun advance(now: Long, autoRotate: Boolean): Boolean {
        val previous = lastFrame
        lastFrame = now
        if (previous == 0L || touching || now <= previous) return false
        val dt = (now - previous) * 1e-9
        if (velocity.any { it != 0.0 }) {
            val decay = exp(-DRAG * dt)
            val travel = (1.0 - decay) / DRAG
            apply(velocity[0]*travel, velocity[1]*travel, velocity[2]*travel,
                velocity[3]*travel, velocity[4]*travel)
            val scale = 2 * PI / height
            for (i in velocity.indices) {
                velocity[i] *= decay
                val threshold = when (i) { 0,1 -> scale; 2 -> .001; else -> 1.0 }
                if (abs(velocity[i]) < threshold) velocity[i] = 0.0
            }
            return true
        }
        if (autoRotate) yaw = (yaw + 2 * PI * dt / 27.0) % (2 * PI)
        return autoRotate
    }

    companion object {
        const val FOV = 42.0
        private val DRAG = -60 * ln(.92)
    }
}
