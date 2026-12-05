package io.github.doaxviewer

import com.google.android.filament.Box
import com.google.android.filament.RenderableManager
import com.google.android.filament.gltfio.FilamentAsset
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.json.JSONObject

/** Submit one matrix palette per skin to Filament, including its wireframe renderables. */
internal class FilamentSkinPlayer(asset: FilamentAsset, private val manager: RenderableManager,
                                  layout: List<Layout>, jointCount: Int) {
    data class Layout(val joints: IntArray, val nodes: MutableList<String> = mutableListOf())

    private class Palette(val layout: Layout, val targets: IntArray) {
        val matrices = ByteBuffer.allocateDirect(layout.joints.size * 64).order(ByteOrder.nativeOrder()).asFloatBuffer()
    }

    private val palettes = layout.map { skin ->
        require(skin.joints.all { it in 0 until jointCount } && skin.joints.size in 1..256)
        val targets = skin.nodes.map { name ->
            manager.getInstance(asset.getFirstEntityByName(name)).also { require(it != 0) { "Missing skin target $name" } }
        }.toIntArray()
        Palette(skin, targets)
    }

    // The GLB stores mesh-local bind positions. Filament fits directional shadows to
    // renderable bounds, even though setBonesAsMatrices moves vertices outside them.
    private val casterBounds = Box()
    private var halfSize = 0f

    fun updateCasterBounds(pose: GroundContact) {
        val center = casterBounds.center
        val radius = pose.radius
        if (halfSize > 0f && radius + maxOf(kotlin.math.abs(pose.centerX - center[0]),
                kotlin.math.abs(pose.centerY - center[1]), kotlin.math.abs(pose.centerZ - center[2])) <= halfSize) return
        halfSize = radius * 1.1f
        casterBounds.setCenter(pose.centerX, pose.centerY, pose.centerZ)
        casterBounds.setHalfExtent(halfSize, halfSize, halfSize)
        for (palette in palettes) for (instance in palette.targets) manager.setAxisAlignedBoundingBox(instance, casterBounds)
    }

    fun apply(packet: FloatArray) {
        for (p in palettes) {
            val matrices = p.matrices
            matrices.clear()
            for (joint in p.layout.joints) matrices.put(packet, 16 * joint, 16)
            matrices.flip()
            for (target in p.targets) manager.setBonesAsMatrices(target, matrices, p.layout.joints.size, 0)
        }
    }

    companion object {
        fun layout(doc: JSONObject): List<Layout> {
            val skins = doc.optJSONArray("skins") ?: return emptyList()
            val nodes = doc.getJSONArray("nodes")
            val layout = List(skins.length()) { index ->
                val ids = skins.getJSONObject(index).getJSONArray("joints")
                Layout(IntArray(ids.length()) { i ->
                    nodes.getJSONObject(ids.getInt(i)).getString("name").removePrefix("joint_").toInt()
                })
            }
            // Viewer-generated meshes and joint nodes are siblings with identity inverse binds.
            // Their common scene transform cancels from the skin matrices.
            for (i in 0 until nodes.length()) {
                val node = nodes.getJSONObject(i)
                if (!node.has("skin")) continue
                require(node.has("mesh") && listOf("matrix", "rotation", "translation", "scale").none(node::has))
                val name = "${node.getString("name")}_node_$i"
                node.put("name", name)
                layout[node.getInt("skin")].nodes.add(name)
            }
            return layout
        }
    }
}
