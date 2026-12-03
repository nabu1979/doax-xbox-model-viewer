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
    favoriteIds: (T) -> List<Int> = { listOf(idOf(it)) },
    selectFiltered: ((T, Set<String>) -> Unit)? = null,
    isGrouped: ((T) -> Boolean)? = null, isPaired: ((T) -> Boolean)? = null, select: (T) -> Unit
) {
    val prefs = activity.getSharedPreferences("favorites", Context.MODE_PRIVATE)
    val favorites = prefs.getStringSet(preferenceKey, emptySet()).orEmpty().toMutableSet()
    val layout = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), 0, dp(16), 0)
    }
    val query = EditText(activity).apply { this.hint = hint; setSingleLine() }
    val only = CheckBox(activity).apply { text = "お気に入りのみ" }
    val empty = TextView(activity).apply {
        gravity = Gravity.CENTER
        setPadding(0, dp(12), 0, dp(12))
    }
    val list = ListView(activity)
    val groups = if (isGrouped != null && items.any(isGrouped)) CheckBox(activity).apply {
        text = "連結モーションを表示"
        isChecked = items.any { idOf(it) == current && isGrouped(it) }
        layout.addView(this)
    } else null
    val pairs = if (isPaired != null && items.any(isPaired)) CheckBox(activity).apply {
        text = "相方と同時開始する単体のみ"
        visibility = if (groups?.isChecked == true) View.GONE else View.VISIBLE
        layout.addView(this)
    } else null
    layout.addView(query)
    layout.addView(only)
    layout.addView(empty)
    layout.addView(list)
    list.emptyView = empty
    val dialog = AlertDialog.Builder(activity).setTitle(title)
        .setView(layout).setNegativeButton("閉じる", null).create()

    val adapter = object : BaseAdapter() {
        var matches = items
        fun update() {
            val term = query.text.toString().trim()
            matches = items.filter {
                (groups == null || isGrouped?.invoke(it) == groups.isChecked) &&
                        (groups?.isChecked == true || pairs?.isChecked != true || isPaired?.invoke(it) == true) &&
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
                    dialog.dismiss()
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
    groups?.setOnCheckedChangeListener { _, checked ->
        pairs?.visibility = if (checked) View.GONE else View.VISIBLE
        adapter.update()
    }
    pairs?.setOnCheckedChangeListener { _, _ -> adapter.update() }
    only.setOnCheckedChangeListener { _, _ -> adapter.update() }
    query.addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = adapter.update()
        override fun afterTextChanged(s: Editable?) {}
    })
    adapter.update()
    adapter.matches.indexOfFirst { idOf(it) == current }.takeIf { it >= 0 }?.let(list::setSelection)
    dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
    dialog.show()
}
