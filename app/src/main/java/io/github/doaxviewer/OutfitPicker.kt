package io.github.doaxviewer

import android.app.Activity
import android.app.AlertDialog
import android.text.Editable
import android.text.TextWatcher
import android.view.WindowManager
import android.widget.*

data class Outfit(val id: Int, val title: String) {
    override fun toString() = "%03d  %s".format(id, title)
}

fun chooseOutfit(activity: Activity, outfits: List<Outfit>, current: Int, select: (Int) -> Unit) {
    val layout = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    val query = EditText(activity).apply {
        hint = "衣装名・番号で検索"
        setSingleLine()
    }
    layout.addView(query)
    val list = ListView(activity)
    layout.addView(list)
    val dialog = AlertDialog.Builder(activity).setTitle("衣装を選ぶ（${outfits.size}着）")
        .setView(layout).setNegativeButton("閉じる", null).create()
    fun showMatches(text: String) {
        val matches = outfits.filter { it.toString().contains(text.trim(), ignoreCase = true) }
        list.adapter = ArrayAdapter(activity, android.R.layout.simple_list_item_single_choice, matches)
        list.choiceMode = ListView.CHOICE_MODE_SINGLE
        val index = matches.indexOfFirst { it.id == current }
        if (index >= 0) {
            list.setItemChecked(index, true)
            if (text.isBlank()) list.setSelection(index)
        }
    }
    list.setOnItemClickListener { parent, _, index, _ ->
        val outfit = parent.getItemAtPosition(index) as Outfit
        dialog.dismiss()
        select(outfit.id)
    }
    query.addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = showMatches(s.toString())
        override fun afterTextChanged(s: Editable?) {}
    })
    showMatches("")
    dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
    dialog.show()
}
