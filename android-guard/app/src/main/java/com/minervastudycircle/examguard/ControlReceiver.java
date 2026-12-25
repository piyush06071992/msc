package com.minervastudycircle.examguard;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

// From the Minerva app only (signature permission): ARM (v = exam end, phone time), PAUSE (v = ms), DISARM.
public class ControlReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        String a = i == null || i.getAction() == null ? "" : i.getAction();
        long now = System.currentTimeMillis(), v = i == null ? 0 : i.getLongExtra("v", 0);
        if (a.endsWith(".ARM")) Guard.prefs(c).edit().putLong("end", Math.min(v, now + Guard.MAX_MS)).remove("pauseUntil").apply();
        else if (a.endsWith(".PAUSE")) Guard.prefs(c).edit().putLong("pauseUntil", now + Math.max(0, Math.min(v, 180000))).apply();
        else if (a.endsWith(".DISARM")) Guard.prefs(c).edit().remove("end").remove("pauseUntil").apply();
    }
}
