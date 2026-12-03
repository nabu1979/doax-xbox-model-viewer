package io.github.doaxviewer

import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.CountDownLatch
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

private fun writeClip(file: File, motion: Motion) {
    ZipOutputStream(file.outputStream()).use { archive ->
        fun entry(name: String, bytes: ByteArray) {
            archive.putNextEntry(ZipEntry(name))
            archive.write(bytes)
            archive.closeEntry()
        }
        val header = ByteBuffer.allocate(20).order(ByteOrder.LITTLE_ENDIAN)
        header.putInt(0x31505644).putInt(motion.slot).putInt(motion.frames).putInt(1).putInt(2)
        entry("header", header.array())
        for (first in 0 until motion.frames step 2) {
            val n = minOf(2, motion.frames - first)
            val data = ByteBuffer.allocate(68 * n).order(ByteOrder.LITTLE_ENDIAN)
            repeat(n) { tick -> repeat(17) { data.putFloat((1000*motion.slot + 17*(first+tick) + it).toFloat()) } }
            entry((first / 2).toString(), data.array())
        }
    }
}

fun main() {
    val dir = Files.createTempDirectory("viewer-engine-test").toFile()
    val worker = Executors.newSingleThreadExecutor()
    val posts = LinkedBlockingQueue<() -> Unit>()
    val calls = mutableListOf<Int>()
    val blocked = CountDownLatch(1)
    val started = CountDownLatch(1)
    val engine = MotionEngine(dir, 1, worker, { posts.add(it) },
        { packet -> PoseBounds(packet[0], 0f, 0f, packet[1], packet[2]) }) { m, file, cancel ->
        synchronized(calls) { calls.add(m.slot) }
        if (m.slot == 2) {
            started.countDown()
            blocked.await(5, TimeUnit.SECONDS)
        }
        if (cancel.get()) false else { writeClip(file, m); true }
    }
    fun checkFrame(m: Motion, frame: Int) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (true) {
            val got = engine.frame(m, frame)
            if (got != null) {
                check(got.size == 17 && got.indices.all { got[it] == (1000*m.slot + 17*frame + it).toFloat() })
                check(engine.bounds == PoseBounds(got[0], 0f, 0f, got[1], got[2]))
                break
            }
            check(System.nanoTime() < deadline)
            posts.poll(20, TimeUnit.MILLISECONDS)?.invoke()
        }
    }
    try {
        val a = Motion(1, 11)
        for (tick in listOf(0, 10, 5, 0, 10)) checkFrame(a, tick)
        engine.warmNext(Motion(2, 9))
        check(started.await(5, TimeUnit.SECONDS))
        val b = Motion(3, 7)
        engine.warm(b)
        blocked.countDown()
        checkFrame(b, 6)
        checkFrame(a, 2)
        check(synchronized(calls) { calls.toList() } == listOf(1, 2, 3))
    } finally {
        engine.close()
        blocked.countDown()
        worker.shutdown()
        worker.awaitTermination(5, TimeUnit.SECONDS)
        while (true) (posts.poll() ?: break).invoke()
        check(dir.walk().none { it.isFile })
        dir.deleteRecursively()
    }
    println("PASS frame indexing, reverse seek, clip reuse, superseded conversion and cleanup")
}
