package io.github.doaxviewer

import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.FloatBuffer

/** Bounds of the indexed, skinned vertices in the current pose, including the outfit. */
internal class GroundContact private constructor(private val ends: IntArray, private val rows: IntArray,
        private val points: FloatArray, private val morphTerms: IntArray,
        private val positive: FloatArray, private val negative: FloatArray,
        private val lidTerms: IntArray, private val lidDelta: FloatArray,
        val initialWeight: Float, boneCount: Int) {
    private val posed = points.copyOf()
    private val bones = FloatArray(boneCount * 16)
    private val positions = FloatArray(3 * ends.size)
    var centerX = 0f
        private set
    var centerY = 0f
        private set
    var centerZ = 0f
        private set
    var height = 0f
        private set
    var radius = 0f
        private set

    private var blink = 0f

    fun forPlaybackBounds(): (FloatArray) -> PoseBounds {
        val copy = GroundContact(ends, rows, points, morphTerms, positive, negative, lidTerms, lidDelta,
                                 initialWeight, bones.size / 16)
        return { packet ->
            copy.update(packet, packet.last())
            PoseBounds(copy.centerX, copy.centerY, copy.centerZ, copy.height, copy.radius)
        }
    }

    fun update(matrices: FloatArray, weight: Float, prepared: PoseBounds? = null) {
        val delta = if (weight >= 0f) positive else negative
        val amount = kotlin.math.abs(weight)
        for (i in morphTerms.indices) {
            val start = 4 * morphTerms[i]
            for (k in 0..2) posed[start+k] = points[start+k] + amount * delta[3*i+k]
        }
        matrices.copyInto(bones, endIndex = bones.size)
        if (prepared == null || blink != 0f) {
            measure()
        } else {
            centerX = prepared.x
            centerY = prepared.y
            centerZ = prepared.z
            height = prepared.height
            radius = prepared.radius
        }
    }

    fun setBlink(amount: Float) {
        blink = amount
        for (i in lidTerms.indices) {
            val start = 4 * lidTerms[i]
            for (k in 0..2) posed[start+k] = points[start+k] + amount * lidDelta[3*i+k]
        }
        measure()
    }

    private fun measure() {
        var minX = Float.POSITIVE_INFINITY
        var minY = Float.POSITIVE_INFINITY
        var minZ = Float.POSITIVE_INFINITY
        var maxX = Float.NEGATIVE_INFINITY
        var maxY = Float.NEGATIVE_INFINITY
        var maxZ = Float.NEGATIVE_INFINITY
        var term = 0
        for (i in ends.indices) {
            var x = 0f
            var y = 0f
            var z = 0f
            while (term < ends[i]) {
                val row = rows[term]
                for (k in 0..3) {
                    val value = posed[term*4 + k]
                    val m = row + 4*k
                    x += bones[m] * value
                    y += bones[m+1] * value
                    z += bones[m+2] * value
                }
                term++
            }
            positions[3*i] = x
            positions[3*i+1] = y
            positions[3*i+2] = z
            minX = minOf(minX, x)
            minY = minOf(minY, y)
            minZ = minOf(minZ, z)
            maxX = maxOf(maxX, x)
            maxY = maxOf(maxY, y)
            maxZ = maxOf(maxZ, z)
        }
        height = minY
        centerX = (minX + maxX) * 0.5f
        centerY = (minY + maxY) * 0.5f
        centerZ = (minZ + maxZ) * 0.5f
        var squared = 0f
        for (i in positions.indices step 3) {
            val x = positions[i] - centerX
            val y = positions[i+1] - centerY
            val z = positions[i+2] - centerZ
            squared = maxOf(squared, x*x + y*y + z*z)
        }
        radius = kotlin.math.sqrt(squared)
    }

    companion object {
        // The two fighting-game exporters emit rigid meshes with a matrix or a translation.
        private fun rigidMatrices(doc: JSONObject): FloatBuffer {
            val nodes = doc.getJSONArray("nodes")
            val result = FloatBuffer.allocate(doc.getJSONArray("meshes").length() * 16)
            val identity = FloatArray(16).apply { android.opengl.Matrix.setIdentityM(this, 0) }
            fun visit(index: Int, parent: FloatArray) {
                val node = nodes.getJSONObject(index)
                val local = identity.copyOf()
                node.optJSONArray("matrix")?.let { m -> for (i in local.indices) local[i] = m.getDouble(i).toFloat() }
                node.optJSONArray("translation")?.let { v -> for (i in 0..2) local[12+i] = v.getDouble(i).toFloat() }
                val world = FloatArray(16)
                android.opengl.Matrix.multiplyMM(world, 0, parent, 0, local, 0)
                if (node.has("mesh")) {
                    result.position(16 * node.getInt("mesh"))
                    result.put(world)
                }
                node.optJSONArray("children")?.let { kids ->
                    for (i in 0 until kids.length()) visit(kids.getInt(i), world)
                }
            }
            val roots = doc.getJSONArray("scenes").getJSONObject(doc.optInt("scene")).getJSONArray("nodes")
            for (i in 0 until roots.length()) visit(roots.getInt(i), identity)
            return result
        }

        fun read(doc: JSONObject, data: ByteBuffer, bin: Int): GroundContact {
            val accessors = doc.getJSONArray("accessors")
            val views = doc.getJSONArray("bufferViews")
            fun offset(id: Int): Int {
                val a = accessors.getJSONObject(id)
                return bin + views.getJSONObject(a.getInt("bufferView")).optInt("byteOffset") + a.optInt("byteOffset")
            }
            val meshes = doc.getJSONArray("meshes")
            val nodes = doc.getJSONArray("nodes")
            val skins = doc.optJSONArray("skins")
            val palettes = Array(skins?.length() ?: 0) { skin ->
                val joints = checkNotNull(skins).getJSONObject(skin).getJSONArray("joints")
                IntArray(joints.length()) { j ->
                    nodes.getJSONObject(joints.getInt(j)).getString("name").removePrefix("joint_").toInt()
                }
            }
            val meshSkins = IntArray(meshes.length())
            val jointNodes = mutableMapOf<Int,JSONObject>()
            for (i in 0 until nodes.length()) {
                val node = nodes.getJSONObject(i)
                if (skins != null && node.has("mesh")) meshSkins[node.getInt("mesh")] = node.getInt("skin")
                val name = node.optString("name")
                if (name.startsWith("joint_")) jointNodes[name.removePrefix("joint_").toInt()] = node
            }
            val ends = ArrayList<Int>()
            val rows = ArrayList<Int>()
            val points = ArrayList<Float>()
            val morphTerms = ArrayList<Int>()
            val lidTerms = ArrayList<Int>()
            val lidDelta = ArrayList<Float>()
            val positive = ArrayList<Float>()
            val negative = ArrayList<Float>()
            var initialWeight = 0f
            for (i in 0 until meshes.length()) {
                val primitives = meshes.getJSONObject(i).getJSONArray("primitives")
                // The preview shares the vertex attributes across all material subsets of a mesh.
                val attrs = primitives.getJSONObject(0).getJSONObject("attributes")
                val pos = attrs.getInt("POSITION")
                val used = BooleanArray(accessors.getJSONObject(pos).getInt("count"))
                for (j in 0 until primitives.length()) {
                    val index = primitives.getJSONObject(j).getInt("indices")
                    val base = offset(index)
                    repeat(accessors.getJSONObject(index).getInt("count")) { k ->
                        used[data.getShort(base + 2*k).toInt() and 65535] = true
                    }
                }
                val mesh = meshes.getJSONObject(i)
                val targets = primitives.getJSONObject(0).optJSONArray("targets")
                val deltas = targets?.let { t -> IntArray(t.length()) { offset(t.getJSONObject(it).getInt("POSITION")) } }
                mesh.optJSONArray("weights")?.takeIf { it.length() == 2 }?.let {
                    initialWeight = (it.getDouble(0) - it.getDouble(1)).toFloat()
                }
                val p = offset(pos)
                val w = if (skins == null) 0 else offset(attrs.getInt("WEIGHTS_0"))
                val joints = if (skins == null) 0 else offset(attrs.getInt("JOINTS_0"))
                for (v in used.indices) {
                    if (!used[v]) continue
                    if (skins == null) {
                        rows.add(i * 16)
                        for (axis in 0..2) points.add(data.getFloat(p + 4*(3*v+axis)))
                        points.add(1f)
                        ends.add(rows.size)
                        continue
                    }
                    var total = 0f
                    for (k in 0..3) total += data.getFloat(w + 4*(v*4+k))
                    for (k in 0..3) {
                        val idx = v*4 + k
                        val weight = data.getFloat(w + 4*idx) / total
                        if (weight == 0f) continue
                        if (deltas != null) {
                            val vertex = 12*v
                            if (deltas.any { d -> (0..2).any { data.getFloat(d + vertex + 4*it) != 0f } }) {
                                when (deltas.size) {
                                    1 -> {
                                        lidTerms.add(rows.size)
                                        for (axis in 0..2) lidDelta.add(weight * data.getFloat(deltas[0] + vertex + 4*axis))
                                    }
                                    2 -> {
                                        morphTerms.add(rows.size)
                                        for (axis in 0..2) {
                                            positive.add(weight * data.getFloat(deltas[0] + vertex + 4*axis))
                                            negative.add(weight * data.getFloat(deltas[1] + vertex + 4*axis))
                                        }
                                    }
                                    else -> error("Unsupported preview morphs")
                                }
                            }
                        }
                        val localJoint = data.getShort(joints + 2*idx).toInt() and 65535
                        rows.add(palettes[meshSkins[i]][localJoint] * 16)
                        for (axis in 0..2) points.add(weight * data.getFloat(p + 4*(3*v+axis)))
                        points.add(weight)
                    }
                    ends.add(rows.size)
                }
            }
            val initial = if (skins == null) rigidMatrices(doc) else FloatBuffer.allocate(jointNodes.size * 16)
            for (i in 0 until jointNodes.size) {
                val matrix = jointNodes.getValue(i).getJSONArray("matrix")
                for (k in 0..15) initial.put(matrix.getDouble(k).toFloat())
            }
            return GroundContact(ends.toIntArray(), rows.toIntArray(), points.toFloatArray(),
                morphTerms.toIntArray(), positive.toFloatArray(), negative.toFloatArray(),
                lidTerms.toIntArray(), lidDelta.toFloatArray(), initialWeight, initial.capacity() / 16).apply {
                initial.position(0)
                update(FloatArray(initial.remaining()).also { initial.get(it) }, initialWeight)
            }
        }
    }
}
