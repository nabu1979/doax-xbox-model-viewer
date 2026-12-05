package io.github.doaxviewer

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Display-only companions to the skinned preview. The exporter's GLB never enters this path. */
internal object PreviewStyles {
    const val wirePrefix = "viewer_edges_"
    private const val variants = "KHR_materials_variants"
    private const val unlit = "KHR_materials_unlit"

    private fun obj(vararg fields: Pair<String, Any>): JSONObject =
        JSONObject().apply { for ((name, value) in fields) put(name, value) }

    data class Preview(val buffer: ByteBuffer, val contact: GroundContact, val skins: List<FilamentSkinPlayer.Layout>,
                       val cloth: List<ClothLighting.Face>)

    fun prepare(bytes: ByteArray): Preview {
        val source = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        val jsonSize = source.getInt(12)
        val doc = JSONObject(String(bytes, 20, jsonSize, Charsets.UTF_8))
        val start = 28 + jsonSize
        val contact = GroundContact.read(doc, source, start)
        val binary = ByteArrayOutputStream(bytes.size).apply { write(bytes, start, bytes.size - start) }
        val views = doc.getJSONArray("bufferViews")
        val accessors = doc.getJSONArray("accessors")
        val materials = doc.getJSONArray("materials")
        val materialCount = materials.length()

        fun append(data: ByteArray): Int {
            while (binary.size() % 4 != 0) binary.write(0)
            val offset = binary.size()
            binary.write(data)
            views.put(obj("buffer" to 0, "byteOffset" to offset, "byteLength" to data.size))
            return views.length() - 1
        }
        // Preserve cutout hair and fabric silhouettes in clay mode using only the original alpha.
        val images = doc.getJSONArray("images")
        val textures = doc.getJSONArray("textures")
        for (i in 0 until materialCount) {
            val clay = JSONObject(materials.getJSONObject(i).toString())
            val pbr = clay.getJSONObject("pbrMetallicRoughness")
            pbr.put("baseColorFactor", JSONArray(listOf(0.58, 0.55, 0.52, 1.0)))
            val texture = pbr.remove("baseColorTexture") as? JSONObject
            if (texture != null && clay.optString("alphaMode") != "OPAQUE") {
                val image = images.getJSONObject(textures.getJSONObject(texture.getInt("index")).getInt("source"))
                val view = views.getJSONObject(image.getInt("bufferView"))
                val bitmap = BitmapFactory.decodeByteArray(bytes, start + view.optInt("byteOffset"), view.getInt("byteLength"))
                val pixels = IntArray(bitmap.width * bitmap.height)
                bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
                for (p in pixels.indices) pixels[p] = pixels[p] or 0x00ffffff
                val mask = Bitmap.createBitmap(pixels, bitmap.width, bitmap.height, Bitmap.Config.ARGB_8888)
                bitmap.recycle()
                val png = ByteArrayOutputStream()
                check(mask.compress(Bitmap.CompressFormat.PNG, 100, png))
                mask.recycle()
                images.put(obj("bufferView" to append(png.toByteArray()), "mimeType" to "image/png"))
                textures.put(obj("source" to images.length() - 1))
                pbr.put("baseColorTexture", obj("index" to textures.length() - 1))
            }
            materials.put(clay)
        }
        val wireMaterial = materials.length()
        materials.put(obj("extensions" to obj(unlit to obj()), "name" to "viewer_ink"))
        doc.put("extensionsUsed", JSONArray(listOf(variants, unlit)))
        doc.put("extensions", obj(variants to obj("variants" to JSONArray(listOf(obj("name" to "texture"), obj("name" to "clay"))))))
        val nodes = doc.getJSONArray("nodes")
        val meshes = doc.getJSONArray("meshes")
        val cloth = mutableListOf<ClothLighting.Face>()
        val clothImages = mutableMapOf<Int, ByteArray>()
        val children = nodes.getJSONObject(0).getJSONArray("children")
        for (i in 0 until nodes.length()) {
            val node = nodes.getJSONObject(i)
            if (!node.has("mesh")) continue
            val mesh = meshes.getJSONObject(node.getInt("mesh"))
            val surfaces = mesh.getJSONArray("primitives")
            val lines = JSONArray()
            for (j in 0 until surfaces.length()) {
                val primitive = surfaces.getJSONObject(j)
                val material = primitive.getInt("material")
                val corners = primitive.optJSONObject("extras")?.optJSONArray("clothLighting")
                if (corners != null) {
                    require(corners.length() == 3)
                    val attrs = primitive.getJSONObject("attributes")
                    val color = accessors.getJSONObject(attrs.getInt("COLOR_0"))
                    val count = color.getInt("count")
                    val offset = start + views.getJSONObject(color.getInt("bufferView")).optInt("byteOffset")
                    val mask = ByteBuffer.allocate(12 * count).order(ByteOrder.LITTLE_ENDIAN)
                    val initial = FloatArray(3)
                    val bones = List(3) { corner ->
                        val inputs = corners.getJSONArray(corner)
                        val vertex = inputs.getInt(0)
                        require(vertex in 0 until count)
                        mask.putFloat(12 * vertex + 4 * corner, 1f)
                        initial[corner] = source.getFloat(offset + 12 * vertex)
                        val normal = inputs.getJSONArray(2)
                        ClothLighting.Corner(inputs.getInt(1), FloatArray(3) { normal.getDouble(it).toFloat() })
                    }
                    attrs.put("COLOR_0", accessors.length())
                    accessors.put(obj("bufferView" to append(mask.array()), "componentType" to 5126,
                        "type" to "VEC3", "count" to count))
                    val texture = materials.getJSONObject(material).getJSONObject("pbrMetallicRoughness")
                        .getJSONObject("baseColorTexture").getInt("index")
                    val png = clothImages.getOrPut(texture) {
                        val image = images.getJSONObject(textures.getJSONObject(texture).getInt("source"))
                        val view = views.getJSONObject(image.getInt("bufferView"))
                        val from = start + view.optInt("byteOffset")
                        bytes.copyOfRange(from, from + view.getInt("byteLength"))
                    }
                    val name = "${node.getString("name")}_node_$i"
                    cloth.add(ClothLighting.Face(name, j, texture, png, bones, initial))
                }
                fun mapping(id: Int, variant: Int) = obj("material" to id, "variants" to JSONArray(listOf(variant)))
                primitive.put("extensions", obj(variants to obj("mappings" to JSONArray(listOf(
                    mapping(material, 0), mapping(materialCount + material, 1))))))
                val indices = accessors.getJSONObject(primitive.getInt("indices"))
                check(indices.getInt("componentType") == 5123 && indices.getInt("count") % 3 == 0)
                val view = views.getJSONObject(indices.getInt("bufferView"))
                source.position(start + view.optInt("byteOffset") + indices.optInt("byteOffset"))
                val pairs = LinkedHashSet<Long>()
                fun edge(a: Int, b: Int) {
                    if (a != b) pairs.add((minOf(a, b).toLong() shl 16) or maxOf(a, b).toLong())
                }
                repeat(indices.getInt("count") / 3) {
                    val a = source.short.toInt() and 65535
                    val b = source.short.toInt() and 65535
                    val c = source.short.toInt() and 65535
                    edge(a, b); edge(b, c); edge(c, a)
                }
                if (pairs.isEmpty()) continue
                val packed = ByteBuffer.allocate(pairs.size * 4).order(ByteOrder.LITTLE_ENDIAN)
                for (pair in pairs) { packed.putShort((pair shr 16).toShort()); packed.putShort(pair.toShort()) }
                accessors.put(obj("bufferView" to append(packed.array()), "componentType" to 5123,
                    "count" to pairs.size * 2, "type" to "SCALAR"))
                val attrs = JSONObject(primitive.getJSONObject("attributes").toString())
                attrs.remove("COLOR_0")
                attrs.remove("NORMAL")
                attrs.remove("TEXCOORD_0")
                val line = obj("attributes" to attrs, "material" to wireMaterial,
                    "indices" to accessors.length() - 1, "mode" to 1)
                primitive.optJSONArray("targets")?.let { line.put("targets", it) }
                lines.put(line)
            }
            if (lines.length() > 0) {
                val edgeNode = obj("name" to wirePrefix + i, "mesh" to meshes.length())
                if (node.has("skin")) {
                    children.put(nodes.length())
                    edgeNode.put("skin", node.getInt("skin"))
                } else {
                    // The edge mesh inherits the solid mesh's local and parent transforms.
                    val attached = node.optJSONArray("children") ?: JSONArray().also { node.put("children", it) }
                    attached.put(nodes.length())
                }
                nodes.put(edgeNode)
                val wireMesh = obj("primitives" to lines)
                mesh.optJSONArray("weights")?.let { wireMesh.put("weights", it) }
                meshes.put(wireMesh)
            }
        }
        val skins = FilamentSkinPlayer.layout(doc)
        while (binary.size() % 4 != 0) binary.write(0)
        doc.getJSONArray("buffers").getJSONObject(0).put("byteLength", binary.size())
        // Android escapes the slash in MIME types; gltfio compares the raw JSON token.
        val json = doc.toString().replace("\\/", "/").toByteArray()
        val aligned = (json.size + 3) and -4
        val size = 28 + aligned + binary.size()
        val buffer = ByteBuffer.allocateDirect(size).order(ByteOrder.LITTLE_ENDIAN).apply {
            putInt(0x46546c67); putInt(2); putInt(size); putInt(aligned); putInt(0x4e4f534a); put(json)
            repeat(aligned - json.size) { put(32.toByte()) }
            putInt(binary.size()); putInt(0x004e4942); put(binary.toByteArray()); flip()
        }
        return Preview(buffer, contact, skins, cloth)
    }
}
