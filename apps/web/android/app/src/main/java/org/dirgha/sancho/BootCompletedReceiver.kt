package org.dirgha.sancho

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootCompletedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if (!ReminderAlarms.canScheduleExact(context)) return
        val now = System.currentTimeMillis()
        ReminderAlarms.load(context).forEach { (id, dueAtMs) ->
            if (dueAtMs <= now) ReminderAlarms.remove(context, id) else ReminderAlarms.schedule(context, id, dueAtMs)
        }
    }
}
