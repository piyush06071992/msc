package com.minervastudycircle.examguard;

import android.content.Context;
import android.content.SharedPreferences;

// Guard state, set by the Minerva app (ControlReceiver): on until the exam end time, paused while the
// invigilator fixes Wi-Fi. Nothing is ever on outside an exam.
final class Guard {
    static final String MAIN = "com.minervastudycircle.academy";
    static final long MAX_MS = 6L * 3600 * 1000;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("guard", Context.MODE_PRIVATE); }

    static boolean active(Context c) {
        SharedPreferences p = prefs(c);
        long now = System.currentTimeMillis();
        return now < p.getLong("end", 0) && now >= p.getLong("pauseUntil", 0);
    }

    static boolean armed(Context c) { return System.currentTimeMillis() < prefs(c).getLong("end", 0); }
}
