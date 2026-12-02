package io.github.doaxviewer

import android.content.Context
import com.google.android.filament.*
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.cos
import kotlin.math.sin

/** Matte world-space platform with a procedural grid and real-time shadow reception. */
internal class StudioFloor(context: Context, private val engine: Engine, private val scene: Scene) {
    private val segments = 96
    private val entity = EntityManager.get().create()
    private val vertices = VertexBuffer.Builder().vertexCount(segments + 1).bufferCount(2)
        .attribute(VertexBuffer.VertexAttribute.POSITION, 0, VertexBuffer.AttributeType.FLOAT3)
        .attribute(VertexBuffer.VertexAttribute.TANGENTS, 1, VertexBuffer.AttributeType.FLOAT4).build(engine)
    private val indices = IndexBuffer.Builder().indexCount(segments * 3).bufferType(IndexBuffer.Builder.IndexType.USHORT).build(engine)
    private fun material(context: Context, name: String) = context.assets.open(name).use {
        val data = it.readBytes()
        Material.Builder().payload(ByteBuffer.wrap(data), data.size).build(engine)
    }

    private val stage = material(context, "stage.filamat")

    init {
        val count = segments + 1
        fun buffer(size: Int) = ByteBuffer.allocateDirect(size).order(ByteOrder.nativeOrder())
        val points = buffer(count * 12).asFloatBuffer()
        points.put(floatArrayOf(0f,0f,0f))
        repeat(segments) { i ->
            val angle = 2.0 * Math.PI * i / segments
            points.put(floatArrayOf(3.4f*cos(angle).toFloat(), 0f, 3.4f*sin(angle).toFloat()))
        }
        points.rewind()
        vertices.setBufferAt(engine, 0, points)
        val tangents = buffer(count * 16).asFloatBuffer()
        repeat(count) { tangents.put(floatArrayOf(-0.7071068f, 0f, 0f, 0.7071068f)) }
        tangents.rewind()
        vertices.setBufferAt(engine, 1, tangents)
        val order = buffer(segments * 6).asShortBuffer()
        repeat(segments) { i ->
            order.put(0.toShort()); order.put((1 + (i+1) % segments).toShort()); order.put((1+i).toShort())
        }
        order.rewind()
        indices.setBuffer(engine, order)
        RenderableManager.Builder(1).boundingBox(Box(0f,0f,0f,3.4f,0.01f,3.4f))
            .geometry(0, RenderableManager.PrimitiveType.TRIANGLES, vertices, indices)
            .material(0, stage.defaultInstance)
            .castShadows(false).receiveShadows(true).build(engine, entity)
        if (!engine.transformManager.hasComponent(entity)) engine.transformManager.create(entity)
        scene.addEntity(entity)
    }

    fun setGrid(visible: Boolean) { stage.defaultInstance.setParameter("grid", if (visible) 1f else 0f) }

    fun setHeight(y: Float) {
        val matrix = FloatArray(16)
        android.opengl.Matrix.setIdentityM(matrix, 0)
        android.opengl.Matrix.translateM(matrix, 0, 0f, y, -4f)
        engine.transformManager.setTransform(engine.transformManager.getInstance(entity), matrix)
    }
    fun close() {
        scene.removeEntity(entity)
        engine.destroyEntity(entity)
        EntityManager.get().destroy(entity)
        engine.destroyMaterial(stage)
        engine.destroyVertexBuffer(vertices)
        engine.destroyIndexBuffer(indices)
    }
}
