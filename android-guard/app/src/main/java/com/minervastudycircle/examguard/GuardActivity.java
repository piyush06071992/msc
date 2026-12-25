package com.minervastudycircle.examguard;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

// The guard's own screen: is it on? Buttons for Accessibility, App info (Android 13+: Allow restricted settings)
// and removing the guard after the exam.
public class GuardActivity extends Activity {
    private TextView status;
    private Button remove;

    private boolean serviceOn() {
        try {
            String on = Settings.Secure.getString(getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            return on != null && on.toLowerCase().contains(getPackageName().toLowerCase() + "/");
        } catch (Exception e) { return false; }
    }

    private TextView text(String s, float size, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s); t.setTextSize(size); t.setTextColor(Color.parseColor("#1E293B"));
        if (bold) t.setTypeface(null, android.graphics.Typeface.BOLD);
        t.setPadding(0, 12, 0, 12);
        return t;
    }

    private Button button(String s, Runnable r) {
        Button b = new Button(this);
        b.setText(s); b.setAllCaps(false);
        b.setOnClickListener(v -> r.run());
        return b;
    }

    private void open(Intent i) { try { startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) {} }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setPadding(48, 64, 48, 48);
        l.setGravity(Gravity.CENTER_HORIZONTAL);
        l.addView(text("🛡️ Minerva Exam Guard", 24, true));
        status = text("", 18, true);
        l.addView(status);
        l.addView(text("1. Tap Accessibility → find Minerva Exam Guard (maybe under Installed / Downloaded apps) → On → Allow.\n\n"
            + "2. Greyed out or \"Restricted setting\"? Tap App info → ⋮ (top right) → Allow restricted settings, then step 1 again.\n\n"
            + "3. Open the Minerva app and start your exam. The guard works only during the exam.\n\n"
            + "After the exam: Remove Exam Guard, then turn Play Protect back on (Play Store → your photo → Play Protect → ⚙️).", 15, false));
        l.addView(button("⚙️ Open Accessibility", () -> open(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))));
        l.addView(button("ℹ️ Open App info", () -> open(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())))));
        remove = button("🗑️ Remove Exam Guard (after the exam)", () -> open(new Intent(Intent.ACTION_DELETE, Uri.parse("package:" + getPackageName()))));
        l.addView(remove);
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(Color.WHITE);
        sv.addView(l);
        setContentView(sv);
    }

    @Override
    protected void onResume() {
        super.onResume();
        boolean on = serviceOn(), exam = Guard.armed(this);
        status.setText(exam ? "🔒 Exam running: the guard is working" : on ? "✅ Ready: it turns on by itself in your exam" : "❌ Not on yet: do step 1");
        status.setTextColor(Color.parseColor(on ? "#15803D" : "#B91C1C"));
        remove.setEnabled(!exam);
    }
}
