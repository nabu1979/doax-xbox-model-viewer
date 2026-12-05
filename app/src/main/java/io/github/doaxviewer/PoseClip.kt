package io.github.doaxviewer

import java.io.DataInputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.zip.CRC32
import java.util.zip.ZipFile

internal data class PoseBounds(val x: Float, val y: Float, val z: Float, val height: Float, val radius: Float)

/** Lossless frame packets. Each independently compressed page can be sought in either direction. */
internal class PoseClip(val file: File, slot: Int, val frames: Int, val joints: Int) {
    val stride = Math.addExact(Math.multiplyExact(joints, 64), 4)
    val pageFrames: Int
    val pages: Int

    init {
        require(joints > 0 && frames > 0)
        ZipFile(file).use { zip ->
            val entry = requireNotNull(zip.getEntry("header"))
            require(entry.size == 20L)
            val header = ByteBuffer.wrap(zip.getInputStream(entry).use { it.readBytes() }).order(ByteOrder.LITTLE_ENDIAN)
            require(header.int == 0x31505644 && header.int == slot && header.int == frames && header.int == joints)
            pageFrames = header.int
            require(pageFrames in 1..32)
            pages = 1 + (frames - 1) / pageFrames
            require(zip.size() == pages + 1)
        }
    }

    fun readPage(index: Int): FloatBuffer {
        require(index in 0 until pages)
        val bytes = ByteArray(Math.multiplyExact(minOf(frames - index * pageFrames, pageFrames), stride))
        ZipFile(file).use { zip ->
            val entry = requireNotNull(zip.getEntry(index.toString()))
            require(entry.size == bytes.size.toLong())
            DataInputStream(zip.getInputStream(entry)).use { it.readFully(bytes) }
            require(CRC32().apply { update(bytes) }.value == entry.crc)
        }
        return ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().asReadOnlyBuffer()
    }

    fun readFrame(page: FloatBuffer, tick: Int, destination: FloatArray) {
        require(tick in 0 until frames && destination.size == stride / 4)
        page.position((tick % pageFrames) * destination.size)
        page.get(destination)
    }
}
