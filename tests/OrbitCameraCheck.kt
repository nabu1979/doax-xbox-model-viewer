package io.github.doaxviewer

import kotlin.math.*

/** Run alongside OrbitCamera.kt with the standalone Kotlin compiler. */
private fun near(actual: Double, expected: Double, tolerance: Double = 1e-8) {
    check(abs(actual - expected) < tolerance) { "$actual / $expected" }
}

private fun camera(width: Int, height: Int) = OrbitCamera().apply {
    this.width = width
    this.height = height
    reset(2.0, 3.0, -4.0, 1.5)
}

private fun coast(hz: Int): Double {
    val c = camera(900, 900)
    c.begin(10)
    c.move(9.0, 0.0, 0.0, false, 110)
    c.end(110)
    c.advance(1, false)
    for (frame in 1..hz/2) c.advance(1 + (frame * 1e9 / hz).roundToLong(), false)
    return c.yaw
}

fun main() {
    for ((width,height) in listOf(400 to 800, 1600 to 900, 128 to 1080)) {
        val c = camera(width,height)
        val halfAngle = Math.toRadians(21.0) * min(1.0, width.toDouble()/height)
        near(c.distance, (1.53/sin(halfAngle)).coerceIn(2.4,12.0))
        near((c.eyeX-c.x)/(c.eyeZ-c.z), .85)
        near((c.eyeY-c.y)/(c.eyeZ-c.z), -.5)
        val start = c.yaw
        c.begin(100)
        c.move(height*.25, 0.0, 0.0, false, 150)
        near(c.yaw-start, -PI/2)
        val held = c.yaw
        c.advance(1, true)
        c.advance(100_000_001, true)
        near(c.yaw,held)
        c.end(150)
        c.advance(200_000_000, false)
        c.advance(216_666_667, false)
        val first = c.yaw-held
        c.advance(233_333_334, false)
        near((c.yaw-held-first)/first, .92)

        c.reset(2.0, 3.0, -4.0, 1.5)
        val distance = c.distance
        c.begin(500)
        c.move(30.0,10.0,ln(.5),true,550)
        near(c.distance, distance*.5)
        check(c.x != 2.0 && c.y != 3.0)
        c.reset(-1.0,5.0,2.0,2.0)
        near(c.x,-1.0)
        near(c.y,5.0)
        near(c.z,2.0)
        val heading = c.yaw
        c.advance(1,true)
        c.advance(6_750_000_001,true)
        near(c.yaw-heading,PI/2)
        c.advance(27_000_000_001,true)
        near(Math.IEEEremainder(c.yaw-heading,2*PI),0.0)
    }
    near(coast(30),coast(60))
    near(coast(60),coast(120))
    println("Orbit camera checks passed")
}
