package app.jrydesk.android;

import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.inputmethodservice.InputMethodService;
import android.os.Build;
import android.view.View;
import android.view.inputmethod.InputConnection;
import android.widget.TextView;

/**
 * An input method that types what it is told, so that composing is tested through the system and not only through our own
 * text field. It runs in the process of the test package, away from the app, like a real one. In Java, because that
 * process has no Kotlin library.
 */
public class TestKeyboard extends InputMethodService {
    static final String ACTION = "app.jrydesk.android.test.TYPE";
    static final String ID = "app.jrydesk.android.test/app.jrydesk.android.TestKeyboard";

    private final BroadcastReceiver orders = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            InputConnection c = getCurrentInputConnection();
            String op = intent.getStringExtra("op");
            String text = intent.getStringExtra("text");
            if (c == null || op == null || text == null) return;
            switch (op) {
                case "compose" -> c.setComposingText(text, 1);
                case "commit" -> c.commitText(text, 1);
                case "finish" -> c.finishComposingText();
                case "delete" -> c.deleteSurroundingText(Integer.parseInt(text), 0);
                // The way of keyboards that finish, take back and write anew.
                case "replace" -> {
                    c.beginBatchEdit();
                    c.finishComposingText();
                    c.deleteSurroundingText(intent.getIntExtra("back", 0), 0);
                    c.commitText(text, 1);
                    c.endBatchEdit();
                }
                default -> throw new IllegalArgumentException(op);
            }
        }
    };

    @Override
    @SuppressLint("UnspecifiedRegisterReceiverFlag")
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(orders, new IntentFilter(ACTION), Context.RECEIVER_EXPORTED);
        else registerReceiver(orders, new IntentFilter(ACTION));
    }

    @Override
    public void onDestroy() {
        unregisterReceiver(orders);
        super.onDestroy();
    }

    @Override
    public View onCreateInputView() {
        TextView view = new TextView(this);
        view.setText("test");
        view.setHeight(600);
        return view;
    }
}
