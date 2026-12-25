package com.minervastudycircle.examguard;

import android.accessibilityservice.AccessibilityService;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityWindowInfo;
import java.util.List;

// Only while a Minerva exam is on: another app / Settings / home screen in front -> the exam comes back;
// notification panel / quick settings -> closed; another app next to the exam (split / pop-up) -> back to full.
// Outside exam time it does nothing.
public class GuardService extends AccessibilityService {
    private long lastBounce = 0, lastSplit = 0;

    private boolean isKeyboard(String pkg) {
        try {
            String ime = Settings.Secure.getString(getContentResolver(), Settings.Secure.DEFAULT_INPUT_METHOD);
            return ime != null && ime.startsWith(pkg + "/");
        } catch (Exception e) { return false; }
    }

    private boolean allowed(String pkg) {
        return pkg.isEmpty() || pkg.equals(Guard.MAIN) || pkg.equals("android")
            || pkg.equals("com.android.vpndialogs") || isKeyboard(pkg);
    }

    private void bringExamBack() {
        long now = System.currentTimeMillis();
        if (now - lastBounce < 600) return;
        lastBounce = now;
        try {
            Intent i = getPackageManager().getLaunchIntentForPackage(Guard.MAIN);
            if (i == null) return;
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            startActivity(i);
        } catch (Exception ignored) {}
    }

    private void closePanel() {
        if (Build.VERSION.SDK_INT >= 31) performGlobalAction(GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE);
        else performGlobalAction(GLOBAL_ACTION_BACK);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent e) {
        if (e == null || !Guard.active(this)) return;
        String pkg = e.getPackageName() == null ? "" : e.getPackageName().toString();
        String cls = e.getClassName() == null ? "" : e.getClassName().toString().toLowerCase();
        if (e.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            if (allowed(pkg)) { checkSplit(); return; }
            if (pkg.equals("com.android.systemui")) {
                // panel / quick settings / recents / user switcher; other system prompts (e.g. "Pin this app?") are left alone
                if (cls.contains("shade") || cls.contains("quicksettings") || cls.contains("qs") || cls.contains("recents") || cls.contains("userswitch")) closePanel();
                if (cls.contains("recents")) bringExamBack();
                return;
            }
            bringExamBack();   // any other app, Settings, home screen, browser
            return;
        }
        if (e.getEventType() == AccessibilityEvent.TYPE_WINDOWS_CHANGED) checkSplit();
    }

    private void checkSplit() {
        try {
            List<AccessibilityWindowInfo> ws = getWindows();
            boolean exam = false, other = false;
            for (AccessibilityWindowInfo w : ws) {
                if (w.getType() != AccessibilityWindowInfo.TYPE_APPLICATION || w.getRoot() == null) continue;
                CharSequence p = w.getRoot().getPackageName();
                if (p == null) continue;
                String s = p.toString();
                if (s.equals(Guard.MAIN)) exam = true;
                else if (!allowed(s) && !s.equals("com.android.systemui")) other = true;
            }
            if (exam && other) {
                long now = System.currentTimeMillis();
                if (now - lastSplit > 3000) { lastSplit = now; performGlobalAction(GLOBAL_ACTION_TOGGLE_SPLIT_SCREEN); }
                bringExamBack();
            }
        } catch (Exception ignored) {}
    }

    @Override public void onInterrupt() { }
}
