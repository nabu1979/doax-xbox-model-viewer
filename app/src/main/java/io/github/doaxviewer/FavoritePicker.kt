package io.github.doaxviewer

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.*

internal fun <T> chooseFavorite(
    activity: Activity, title: String, hint: String, preferenceKey: String,
    items: List<T>, current: Int, idOf: (T) -> Int,
    isPaired: ((T) -> Boolean)? = null, select: (T) -> Unit
) {
    val dialog = AlertDialog.Builder(activity).setTitle(title).setNegativeButton("閉じる", null).create()
    dialog.setView(favoritePage(activity, hint, preferenceKey, items, current, idOf,
        isPaired = isPaired, dismiss = dialog::dismiss, select = select))
    dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
    dialog.show()
}

internal fun <T> favoritePage(
    activity: Activity, hint: String, preferenceKey: String, items: List<T>, current: Int, idOf: (T) -> Int,
    favoriteIds: (T) -> List<Int> = { listOf(idOf(it)) },
    selectFiltered: ((T, Set<String>) -> Unit)? = null,
    isPaired: ((T) -> Boolean)? = null, dismiss: () -> Unit, select: (T) -> Unit
): View {
    val prefs = activity.getSharedPreferences("favorites", Context.MODE_PRIVATE)
    val favorites = prefs.getStringSet(preferenceKey, emptySet()).orEmpty().toMutableSet()
    val layout = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), 0, dp(16), 0)
    }
    val query = EditText(activity).apply { this.hint = hint; setSingleLine() }
    fun filter(label: String, description: String) = ToggleButton(activity).apply {
        textOn = label; textOff = label; text = label
        contentDescription = description
        styleChoice(this)
        minWidth = dp(44)
    }
    val only = filter("★", "お気に入りのみ")
    val empty = TextView(activity).apply {
        gravity = Gravity.CENTER
        setPadding(0, dp(12), 0, dp(12))
    }
    val list = ListView(activity)
    val filters = LinearLayout(activity)
    val pairs = if (isPaired != null && items.any(isPaired)) filter("ペア単体", "相方と同時開始する単体のみ") else null
    pairs?.let { filters.addView(it, LinearLayout.LayoutParams(-2, -2).apply { rightMargin = filters.dp(4) }) }
    if (items.size > 6) layout.addView(query)
    filters.addView(only)
    layout.addView(filters)
    layout.addView(empty)
    layout.addView(list)
    list.emptyView = empty
    val adapter = object : BaseAdapter() {
        var matches = items
        fun update() {
            val term = query.text.toString().trim()
            matches = items.filter {
                (pairs?.isChecked != true || isPaired?.invoke(it) == true) &&
                        (!only.isChecked || favoriteIds(it).any { id -> id.toString() in favorites }) &&
                        it.toString().contains(term, ignoreCase = true)
            }
            empty.text = if (only.isChecked && favorites.isEmpty()) "お気に入りはまだありません"
                         else "該当する項目がありません"
            notifyDataSetChanged()
        }

        override fun getCount() = matches.size
        override fun getItem(position: Int) = matches[position]
        override fun getItemId(position: Int) = idOf(getItem(position)).toLong()
        override fun hasStableIds() = true
        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
            val row = convertView as? LinearLayout ?: LinearLayout(activity).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(RadioButton(activity), LinearLayout.LayoutParams(0, -2, 1f))
                addView(ToggleButton(activity).apply {
                    textOn = "★"
                    textOff = "☆"
                    textSize = 22f
                    setPadding(0, 0, 0, 0)
                }, LinearLayout.LayoutParams(dp(48), dp(48)))
            }
            val item = getItem(position)
            val id = idOf(item)
            val key = id.toString()
            val label = item.toString()
            (row.getChildAt(0) as RadioButton).apply {
                text = label
                isChecked = id == current
                minHeight = dp(48)
                setOnClickListener {
                    dismiss()
                    if (only.isChecked && selectFiltered != null) selectFiltered(item, favorites) else select(item)
                }
            }
            (row.getChildAt(1) as ToggleButton).apply {
                isChecked = favoriteIds(item).any { it.toString() in favorites }
                text = if (isChecked) textOn else textOff
                contentDescription = "$label のお気に入り"
                setOnClickListener {
                    if (isChecked) favorites.add(key) else favoriteIds(item).forEach { favorites.remove(it.toString()) }
                    prefs.edit().putStringSet(preferenceKey, favorites.toSet()).apply()
                    update()
                }
            }
            return row
        }
    }
    list.adapter = adapter
    pairs?.setOnCheckedChangeListener { _, _ -> adapter.update() }
    only.setOnCheckedChangeListener { _, _ -> adapter.update() }
    query.addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = adapter.update()
        override fun afterTextChanged(s: Editable?) {}
    })
    adapter.update()
    adapter.matches.indexOfFirst { idOf(it) == current }.takeIf { it >= 0 }?.let(list::setSelection)
    return layout
}
