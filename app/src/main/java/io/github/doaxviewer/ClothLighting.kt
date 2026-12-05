package io.github.doaxviewer

import android.content.Context
import android.graphics.BitmapFactory
import com.google.android.filament.Engine
import com.google.android.filament.Material
import com.google.android.filament.MaterialInstance
import com.google.android.filament.Texture
import com.google.android.filament.TextureSampler
import com.google.android.filament.gltfio.FilamentAsset
import java.nio.ByteBuffer
import kotlin.math.sqrt

/** Shade small Disc 2 cloth triangles where a source normal can have zero length. */
internal class ClothLighting(context: Context, private val engine: Engine, asset: FilamentAsset, faces: List<Face>) {
    data class Corner(val joint: Int, val normal: FloatArray)
    data class Face(val nodeName: String, val primitive: Int, val texture: Int, val image: ByteArray,
                    val corners: List<Corner>, val initial: FloatArray)
    private data class Draw(val instance: Int, val primitive: Int, val material: MaterialInstance,
                            val corners: List<Corner>)
    private val program = context.assets.open("cloth_corner.filamat").use {
        val bytes = it.readBytes()
        Material.Builder().payload(ByteBuffer.wrap(bytes), bytes.size).build(engine)
    }
    private val textures = mutableMapOf<Int, Texture>()
    private val draws = mutableListOf<Draw>()

    init {
        try {
            val sampler = TextureSampler(TextureSampler.MinFilter.LINEAR_MIPMAP_LINEAR,
                TextureSampler.MagFilter.LINEAR, TextureSampler.WrapMode.REPEAT)
            for (face in faces) {
                val entity = asset.getFirstEntityByName(face.nodeName)
                val handle = engine.renderableManager.getInstance(entity)
                require(handle != 0 && face.primitive < engine.renderableManager.getPrimitiveCount(handle))
                val texture = textures.getOrPut(face.texture) { upload(face.image) }
                val mi = program.createInstance()
                draws.add(Draw(handle, face.primitive, mi, face.corners))
                mi.setParameter("baseColor", texture, sampler)
                mi.setParameter("cornerLight", face.initial[0], face.initial[1], face.initial[2])
            }
        } catch (error: Throwable) {
            close()
            throw error
        }
    }

    private fun upload(png: ByteArray): Texture {
        val bitmap = requireNotNull(BitmapFactory.decodeByteArray(png, 0, png.size))
        val w = bitmap.width
        val h = bitmap.height
        val pixels = IntArray(w*h)
        try { bitmap.getPixels(pixels, 0, w, 0, 0, w, h) } finally { bitmap.recycle() }
        val rgba = ByteBuffer.allocateDirect(4*pixels.size)
        for (pixel in pixels) rgba.put((pixel ushr 16).toByte()).put((pixel ushr 8).toByte())
            .put(pixel.toByte()).put(255.toByte())
        rgba.flip()
        val levels = 32 - Integer.numberOfLeadingZeros(maxOf(w, h))
        val texture = Texture.Builder().width(w).height(h).levels(levels)
            .format(Texture.InternalFormat.SRGB8_A8).build(engine)
        try {
            texture.setImage(engine, 0, Texture.PixelBufferDescriptor(rgba, Texture.Format.RGBA, Texture.Type.UBYTE))
            texture.generateMipmaps(engine)
            return texture
        } catch (error: Throwable) {
            engine.destroyTexture(texture)
            throw error
        }
    }

    fun bind(clay: Boolean) {
        for (d in draws) {
            d.material.setParameter("clay", clay)
            engine.renderableManager.setMaterialInstanceAt(d.instance, d.primitive, d.material)
        }
    }

    fun apply(packet: FloatArray) {
        for (d in draws) d.material.setParameter("cornerLight", level(d.corners[0], packet),
            level(d.corners[1], packet), level(d.corners[2], packet))
    }

    fun close() {
        for (d in draws) engine.destroyMaterialInstance(d.material)
        for (t in textures.values) engine.destroyTexture(t)
        engine.destroyMaterial(program)
    }

    companion object {
        private val lightLength = sqrt(.45f*.45f + .85f*.85f + .65f*.65f)
        fun level(corner: Corner, packet: FloatArray): Float {
            val at = corner.joint * 16
            val n = corner.normal
            fun component(c: Int) = n[0]*packet[at+c] + n[1]*packet[at+4+c] + n[2]*packet[at+8+c]
            val cosine = (.45f*component(0) + .85f*component(1) - .65f*component(2)) / lightLength
            return .25f + .75f*cosine.coerceIn(0f, 1f)
        }
    }
}
