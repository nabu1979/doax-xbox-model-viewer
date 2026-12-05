package io.github.doaxviewer

import java.io.File
import java.nio.FloatBuffer
import java.util.LinkedHashMap
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Render-thread owner of one model's compiled clips. Compilation and disk reads run off-thread. */
internal class MotionEngine(
    private val dir: File,
    private val joints: Int,
    private val converter: Executor,
    private val post: (() -> Unit) -> Unit,
    private val measure: ((FloatArray) -> PoseBounds)? = null,
    private val bake: (Motion, File, AtomicBoolean) -> Boolean
) : AutoCloseable {
    private data class Build(val slot: Int, val cancelled: AtomicBoolean = AtomicBoolean())
    private data class Page(val slot: Int, val index: Int)
    private class ReadyPage(val frames: FloatBuffer, val bounds: Array<PoseBounds>?)
    private val reader = Executors.newSingleThreadExecutor()
    // This table belongs to the decoder thread. Bounds survive page eviction until the model's clip is released.
    private val measured = java.util.WeakHashMap<PoseClip, MutableMap<Int, Array<PoseBounds>>>()
    var bounds: PoseBounds? = null
        private set
    private val clips = LinkedHashMap<Int, PoseClip>(8, .75f, true)
    private val data = LinkedHashMap<Page, ReadyPage>(8, .75f, true)
    private val reads = mutableSetOf<Page>()
    private val failures = mutableMapOf<Int, Throwable>()
    private var build: Build? = null
    private var closed = false
    private var currentSlot = -1
    @Volatile private var wanted: Page? = null
    @Volatile private var nextSlot = -1
    private val packet = FloatArray(Math.addExact(Math.multiplyExact(joints, 16), 1))

    fun cancelBuild() {
        build?.cancelled?.set(true)
        build = null
    }

    private fun prepare(motion: Motion) {
        if (closed || clips.containsKey(motion.slot) || failures.containsKey(motion.slot) || build?.slot == motion.slot) return
        cancelBuild()
        val job = Build(motion.slot)
        build = job
        converter.execute {
            var file: File? = null
            val result = runCatching {
                check(!job.cancelled.get())
                val tmp = File.createTempFile("motion-", ".dvp", cacheFolder(dir))
                file = tmp
                check(bake(motion, tmp, job.cancelled) && !job.cancelled.get())
                PoseClip(tmp, motion.slot, motion.frames, joints)
            }
            post {
                if (closed || build !== job) {
                    file?.delete()
                } else {
                    build = null
                    result.onSuccess {
                        clips[motion.slot] = it
                        trim(motion.slot)
                        requestPage(it, Page(motion.slot, 0))
                    }.onFailure {
                        file?.delete()
                        failures[motion.slot] = it
                    }
                }
            }
        }
    }

    // Keep the active and newly prepared clips even when one long motion exceeds the cache budget.
    private fun trim(newSlot: Int) {
        var size = clips.values.sumOf { it.file.length() }
        val iter = clips.iterator()
        while ((size > 128L * 1024 * 1024 || clips.size > 16) && iter.hasNext()) {
            val (slot, clip) = iter.next()
            if (slot == currentSlot || slot == newSlot) continue
            size -= clip.file.length()
            iter.remove()
            clip.file.delete()
            data.keys.removeAll { it.slot == slot }
        }
    }

    private fun requestPage(clip: PoseClip, key: Page) {
        if (data.containsKey(key) || !reads.add(key)) return
        reader.execute {
            // A slider drag can request many distant pages before a disk read finishes.
            // Drop superseded requests before spending time on inflation and geometry.
            val now = wanted
            if (!(now?.slot == key.slot && (key == now || key.index == (now.index + 1) % clip.pages)) &&
                !(key.slot == nextSlot && key.index == 0)) {
                post { reads.remove(key) }
                return@execute
            }
            val result = runCatching {
                val frames = clip.readPage(key.index)
                val bounds = measure?.let { calculate ->
                    measured.getOrPut(clip) { mutableMapOf() }.getOrPut(key.index) {
                        val scratch = FloatArray(clip.stride / 4)
                        val first = key.index * clip.pageFrames
                        Array(minOf(clip.pageFrames, clip.frames - first)) { offset ->
                            clip.readFrame(frames, first + offset, scratch)
                            calculate(scratch)
                        }
                    }
                }
                ReadyPage(frames, bounds)
            }
            post {
                reads.remove(key)
                if (!closed && clips[key.slot] === clip) {
                    result.onSuccess {
                        data[key] = it
                        if (data.size > 8) data.remove(data.keys.first())
                    }.onFailure {
                        clips.remove(key.slot)
                        clip.file.delete()
                        data.keys.removeAll { p -> p.slot == key.slot }
                        failures[key.slot] = it
                    }
                }
            }
        }
    }

    fun warm(motion: Motion) {
        currentSlot = motion.slot
        wanted = Page(motion.slot, 0)
        prepare(motion)
    }

    fun warmNext(motion: Motion) {
        nextSlot = motion.slot
        if (build == null && !clips.containsKey(motion.slot)) prepare(motion)
    }

    /** Returns the reusable matrix and morph packet, or null while the requested clip/page loads. */
    fun frame(motion: Motion, tick: Int): FloatArray? {
        check(!closed)
        currentSlot = motion.slot
        failures.remove(motion.slot)?.let { throw it }
        val clip = clips[motion.slot] ?: run { prepare(motion); return null }
        val key = Page(motion.slot, tick / clip.pageFrames)
        wanted = key
        val page = data[key] ?: run { requestPage(clip, key); return null }
        clip.readFrame(page.frames, tick, packet)
        bounds = page.bounds?.get(tick % clip.pageFrames)
        requestPage(clip, Page(motion.slot, (key.index + 1) % clip.pages))
        return packet
    }

    companion object {
        private val openedFolders = mutableSetOf<File>()

        @Synchronized private fun cacheFolder(parent: File): File {
            val dir = File(parent, "motion-player")
            check(dir.isDirectory || dir.mkdirs())
            if (openedFolders.add(dir)) {
                // A terminated Android process cannot clean up its session-local motion files.
                dir.listFiles()?.filter { it.name.startsWith("motion-") && it.extension == "dvp" }?.forEach { it.delete() }
            }
            return dir
        }
    }

    override fun close() {
        closed = true
        cancelBuild()
        reader.shutdownNow()
        for (clip in clips.values) clip.file.delete()
        clips.clear()
        data.clear()
    }
}
