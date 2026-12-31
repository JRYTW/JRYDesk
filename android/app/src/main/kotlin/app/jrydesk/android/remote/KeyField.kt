package app.jrydesk.android.remote

import android.os.Build
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.Rect
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import app.jrydesk.core.KeyOp
import app.jrydesk.core.KeyboardBuffer

/**
 * Invisible text field that receives the on-screen keyboard, input methods included, and turns it into key operations.
 * `onOps` answers whether they became a key combination, which leaves no text behind.
 */
// Android 7 passes over a flag that it does not know.
@SuppressLint("ViewConstructor", "AppCompatCustomView", "InlinedApi")
class KeyField(context: Context, private val onOps: (List<KeyOp>) -> Boolean, private val onFocus: (Boolean) -> Unit) : EditText(context) {
    private val buffer = KeyboardBuffer()
    private var checkPending = false
    private var writing = false
    private val manager = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager

    init {
        alpha = 0f
        background = null
        setTextColor(Color.TRANSPARENT)
        isCursorVisible = false
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        // Plain text: with a password type, Chinese keyboards switch to Latin letters.
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or InputType.TYPE_TEXT_FLAG_MULTI_LINE
        imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI or EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        // Copy, paste and select belong to the computer, not to this field.
        customSelectionActionModeCallback = NoMenu
        customInsertionActionModeCallback = NoMenu
        isLongClickable = false
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable) = changed()
        })
        write(buffer.clear())
        reachable(false)
    }

    /** With a hardware keyboard the system gives the focus to the first view that takes it, and gives it back when it is cleared. */
    private fun reachable(on: Boolean) {
        isFocusable = on
        isFocusableInTouchMode = on
    }

    /** True while an input method is composing. */
    val isComposing get() = text?.let { BaseInputConnection.getComposingSpanStart(it) } ?: -1 >= 0

    private fun write(value: String) {
        writing = true
        setText(value)
        setSelection(value.length)
        writing = false
    }

    /** An input method may commit in several steps (finish, delete, insert). Looking once they are all done sends the result a single time. */
    private fun changed() {
        if (writing || checkPending) return
        checkPending = true
        post(look)
    }

    private val look = Runnable {
        checkPending = false
        check()
    }

    /** A key that is sent as a key must not overtake the text before it. */
    fun settle() {
        if (!checkPending || isComposing) return
        removeCallbacks(look)
        look.run()
    }

    private fun check() {
        val now = text.toString()
        if (isComposing) {
            if (!buffer.composing) buffer.compositionStart()
            return
        }
        if (buffer.composing) {
            send(buffer.compositionEnd(now))
            post { if (!isComposing) buffer.trim()?.let(::write) }
            return
        }
        val result = buffer.input(now)
        send(result.ops)
        result.reset?.let(::write)
    }

    private fun send(ops: List<KeyOp>) {
        // Otherwise the keyboard would take the letter of Ctrl+A for a part of the word before it.
        if (ops.isNotEmpty() && onOps(ops)) post { if (!isComposing) write(buffer.clear()) }
    }

    /** Composing can also end without a change of the text, when the keyboard only lets go of it. Nothing else tells about that. */
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        val connection = super.onCreateInputConnection(outAttrs) ?: return null
        return object : InputConnectionWrapper(connection, false) {
            override fun finishComposingText(): Boolean = super.finishComposingText().also { changed() }
        }
    }

    override fun onSelectionChanged(start: Int, end: Int) {
        super.onSelectionChanged(start, end)
        // Called by the constructor of the parent class, before anything here exists.
        @Suppress("SENSELESS_COMPARISON")
        if (buffer != null && buffer.composing && !isComposing) changed()
    }

    fun open() {
        write(buffer.clear())
        reachable(true)
        requestFocus()
        manager.showSoftInput(this, 0)
    }

    fun close() {
        if (!hasFocus()) return
        manager.hideSoftInputFromWindow(windowToken, 0)
        clearFocus()
    }

    override fun onFocusChanged(focused: Boolean, direction: Int, previous: Rect?) {
        super.onFocusChanged(focused, direction, previous)
        if (!focused) {
            write(buffer.clear())
            reachable(false)
        }
        onFocus(focused)
    }

    private object NoMenu : ActionMode.Callback {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu) = false
        override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = false
        override fun onActionItemClicked(mode: ActionMode, item: MenuItem) = false
        override fun onDestroyActionMode(mode: ActionMode) = Unit
    }
}
