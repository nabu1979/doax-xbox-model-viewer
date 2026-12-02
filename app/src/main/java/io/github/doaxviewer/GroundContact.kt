package io.github.doaxviewer

import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.FloatBuffer

/** Lowest indexed vertex after the same linear blend skinning as the preview shader.
 * The per-influence products are prepared once per outfit; updating a pose only needs
 * the height row of each joint matrix. The viewer root adds uniform scale and yaw.
 */
internal class GroundContact private constructor(private val ends: IntArray, private val rows: IntArray,
        private val points: FloatArray, private val heights: FloatArray) {
    var initialHeight = 0f
        private set

    fun lowest(matrices: FloatBuffer): Float {
        for (i in heights.indices step 4) {
            val j = i * 4
            for (k in 0..3) heights[i + k] = matrices.get(j + 4*k + 1)
        }
        var lowest = Float.POSITIVE_INFINITY
        var term = 0
        for (end in ends) {
            var y = 0f
            while (term < end) {
                val row = rows[term]
                val p = term * 4
                y += heights[row] * points[p] + heights[row+1] * points[p+1] +
                        heights[row+2] * points[p+2] + heights[row+3] * points[p+3]
                term++
            }
            lowest = minOf(y, lowest)
        }
        return lowest
    }

    companion object {
        fun read(doc: JSONObject, data: ByteBuffer, bin: Int): GroundContact {
            val accessors = doc.getJSONArray("accessors")
            val views = doc.getJSONArray("bufferViews")
            fun offset(id: Int): Int {
                val a = accessors.getJSONObject(id)
                return bin + views.getJSONObject(a.getInt("bufferView")).optInt("byteOffset") + a.optInt("byteOffset")
            }
            val meshes = doc.getJSONArray("meshes")
            val ends = ArrayList<Int>()
            val rows = ArrayList<Int>()
            val points = ArrayList<Float>()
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
                val p = offset(pos)
                val w = offset(attrs.getInt("WEIGHTS_0"))
                val joints = offset(attrs.getInt("JOINTS_0"))
                for (v in used.indices) {
                    if (!used[v]) continue
                    var total = 0f
                    for (k in 0..3) total += data.getFloat(w + 4*(v*4+k))
                    for (k in 0..3) {
                        val idx = v*4 + k
                        val weight = data.getFloat(w + 4*idx) / total
                        if (weight == 0f) continue
                        rows.add((data.getShort(joints + 2*idx).toInt() and 65535) * 4)
                        for (axis in 0..2) points.add(weight * data.getFloat(p + 4*(3*v+axis)))
                        points.add(weight)
                    }
                    ends.add(rows.size)
                }
            }
            val bones = doc.getJSONArray("skins").getJSONObject(0).getJSONArray("joints")
            val nodes = doc.getJSONArray("nodes")
            val initial = FloatBuffer.allocate(bones.length() * 16)
            for (i in 0 until bones.length()) {
                val matrix = nodes.getJSONObject(bones.getInt(i)).getJSONArray("matrix")
                for (k in 0..15) initial.put(matrix.getDouble(k).toFloat())
            }
            return GroundContact(ends.toIntArray(), rows.toIntArray(), points.toFloatArray(), FloatArray(bones.length()*4)).apply {
                initialHeight = lowest(initial)
            }
        }
    }
}
