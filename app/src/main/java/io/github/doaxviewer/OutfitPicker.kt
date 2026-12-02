package io.github.doaxviewer

data class Outfit(val id: Int, val title: String) {
    override fun toString() = "%03d  %s".format(id, title)
}
