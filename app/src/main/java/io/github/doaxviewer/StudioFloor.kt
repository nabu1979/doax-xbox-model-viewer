package io.github.doaxviewer

import android.content.Context
import android.opengl.Matrix
import com.google.android.filament.*
import java.nio.ByteBuffer
import java.nio.ByteOrder

internal class StudioFloor(private val context: Context, private val engine: Engine, private val scene: Scene) {
    private fun buffer(bytes: Int) = ByteBuffer.allocateDirect(bytes).order(ByteOrder.nativeOrder())
    private fun material(name: String) = context.assets.open("$name.filamat").use {
        val data = it.readBytes()
        Material.Builder().payload(ByteBuffer.wrap(data), data.size).build(engine)
    }

    private val lattice = material("grid")
    private val shadow = material("stage")
    private val indices = IndexBuffer.Builder().indexCount(6)
        .bufferType(IndexBuffer.Builder.IndexType.USHORT).build(engine).also {
            val order = buffer(12).asShortBuffer()
            order.put(shortArrayOf(0, 1, 2, 2, 1, 3)).rewind()
            it.setBuffer(engine, order)
        }

    private fun quad(): VertexBuffer {
        val stride = 36
        val vertices = VertexBuffer.Builder().vertexCount(4).bufferCount(1)
            .attribute(VertexBuffer.VertexAttribute.POSITION, 0, VertexBuffer.AttributeType.FLOAT3, 0, stride)
            .attribute(VertexBuffer.VertexAttribute.TANGENTS, 0, VertexBuffer.AttributeType.FLOAT4, 12, stride)
            .attribute(VertexBuffer.VertexAttribute.UV0, 0, VertexBuffer.AttributeType.FLOAT2, 28, stride)
            .build(engine)
        val data = buffer(4 * stride).asFloatBuffer()
        for (v in 0..1) for (u in 0..1) {
            val x = 2f*u - 1f
            val z = 2f*v - 1f
            data.put(floatArrayOf(x, 0f, z))
            data.put(floatArrayOf(-0.7071068f, 0f, 0f, 0.7071068f, u.toFloat(), v.toFloat()))
        }
        data.rewind()
        vertices.setBufferAt(engine, 0, data)
        return vertices
    }

    private val plane = quad()
    private fun entity(vertices: VertexBuffer, material: Material, priority: Int, receives: Boolean): Int {
        val id = EntityManager.get().create()
        RenderableManager.Builder(1).boundingBox(Box(0f,0f,0f,1f,1f,1f))
            .geometry(0, RenderableManager.PrimitiveType.TRIANGLES, vertices, indices)
            .material(0, material.defaultInstance).priority(priority).culling(false)
            .castShadows(false).receiveShadows(receives).build(engine, id)
        if (!engine.transformManager.hasComponent(id)) engine.transformManager.create(id)
        return id
    }

    private val gridEntity = entity(plane, lattice, 2, false)
    private val shadowEntity = entity(plane, shadow, 3, true)
    private val transform = FloatArray(16)
    fun setVisible(grid: Boolean, shadows: Boolean) {
        if (grid) scene.addEntity(gridEntity) else scene.removeEntity(gridEntity)
        if (shadows) scene.addEntity(shadowEntity) else scene.removeEntity(shadowEntity)
    }

    fun place(contact: GroundContact, model: FloatArray, scale: Float) {
        // Only the model's yaw and uniform scale change the XZ center.
        val x = model[12] + model[0]*contact.centerX + model[8]*contact.centerZ
        val z = model[14] + model[2]*contact.centerX + model[10]*contact.centerZ
        val y = model[13] + scale*contact.height
        fun placeQuad(entity: Int, halfWidth: Float) {
            Matrix.setIdentityM(transform, 0)
            Matrix.translateM(transform, 0, x, y, z)
            Matrix.scaleM(transform, 0, halfWidth, 1f, halfWidth)
            engine.transformManager.setTransform(engine.transformManager.getInstance(entity), transform)
        }
        val radius = scale * contact.radius
        placeQuad(gridEntity, 2f * radius)
        // Include the displacement from the oblique key light, outside the visible grid.
        placeQuad(shadowEntity, 4f * radius)
    }

    fun close() {
        for (id in intArrayOf(gridEntity, shadowEntity)) {
            scene.removeEntity(id)
            engine.destroyEntity(id)
            EntityManager.get().destroy(id)
        }
        for (mat in arrayOf(lattice, shadow)) engine.destroyMaterial(mat)
        engine.destroyVertexBuffer(plane)
        engine.destroyIndexBuffer(indices)
    }
}
