package org.dirgha.sancho

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject

@CapacitorPlugin(
    name = "SanchoAlarms",
    permissions = [Permission(alias = "notifications", strings = [android.Manifest.permission.POST_NOTIFICATIONS])],
)
class SanchoAlarmPlugin : Plugin() {
    @PluginMethod
    fun scheduleReminder(call: PluginCall) {
        val id = call.getString("id")
        val dueAtMs = call.getLong("dueAtMs")
        if (id.isNullOrBlank() || !ID_PATTERN.matches(id) || dueAtMs == null || dueAtMs <= 0) {
            call.reject("invalid_reminder")
            return
        }
        if (dueAtMs <= System.currentTimeMillis()) {
            call.reject("due_time_must_be_in_the_future")
            return
        }
        val saved = ReminderAlarms.save(context, id, dueAtMs)
        if (!ReminderAlarms.canScheduleExact(context)) {
            call.resolve(JSObject().apply {
                put("scheduled", false)
                put("exact", false)
                put("reason", "exact_alarm_permission_required")
                put("saved", saved)
            })
            return
        }
        val scheduled = ReminderAlarms.schedule(context, id, dueAtMs)
        call.resolve(JSObject().apply {
            put("scheduled", scheduled)
            put("exact", scheduled)
            put("reason", if (scheduled) null else "alarm_manager_rejected")
            put("notificationsGranted", notificationPermissionGranted())
        })
    }

    @PluginMethod
    fun cancelReminder(call: PluginCall) {
        val id = call.getString("id")
        if (id.isNullOrBlank() || !ID_PATTERN.matches(id)) {
            call.reject("invalid_reminder")
            return
        }
        ReminderAlarms.cancel(context, id)
        call.resolve()
    }

    @PluginMethod
    fun clearAllReminders(call: PluginCall) {
        ReminderAlarms.clear(context)
        call.resolve()
    }

    @PluginMethod
    fun readiness(call: PluginCall) {
        call.resolve(JSObject().apply {
            put("exactAlarms", ReminderAlarms.canScheduleExact(context))
            put("notifications", notificationPermissionGranted())
        })
    }

    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        if (notificationPermissionGranted()) {
            call.resolve()
            return
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionResult")
    }

    @PermissionCallback
    private fun notificationPermissionResult(call: PluginCall) {
        if (notificationPermissionGranted()) call.resolve() else call.reject("notification_permission_denied")
    }

    private fun notificationPermissionGranted(): Boolean =
        Build.VERSION.SDK_INT < 33 ||
            context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    companion object {
        private val ID_PATTERN = Regex("[A-Za-z0-9_-]{1,128}")
    }
}

internal object ReminderAlarms {
    private const val PREFS = "sancho.alarm.schedule"
    private const val SCHEDULES = "schedules"
    const val ACTION_REMINDER = "org.dirgha.sancho.reminder.FIRE"
    const val CHANNEL_ID = "sancho.reminders"
    const val EXTRA_ID = "reminderId"
    private const val NOTIFICATION_TEXT = "Medicine reminder. Open Sancho."

    fun canScheduleExact(context: Context): Boolean {
        val manager = context.getSystemService(AlarmManager::class.java)
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || manager.canScheduleExactAlarms()
    }

    fun load(context: Context): Map<String, Long> {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(SCHEDULES, "{}").orEmpty()
        val json = runCatching { JSONObject(raw) }.getOrDefault(JSONObject())
        return json.keys().asSequence().mapNotNull { id -> json.optLong(id).takeIf { it > 0 }?.let { id to it } }.toMap()
    }

    fun save(context: Context, id: String, dueAtMs: Long): Boolean {
        val next = load(context).toMutableMap()
        next[id] = dueAtMs
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(SCHEDULES, JSONObject(next.toMap()).toString()).commit()
    }

    fun remove(context: Context, id: String) {
        val next = load(context).toMutableMap()
        next.remove(id)
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(SCHEDULES, JSONObject(next.toMap()).toString()).commit()
    }

    fun schedule(context: Context, id: String, dueAtMs: Long): Boolean {
        if (!canScheduleExact(context)) return false
        val manager = context.getSystemService(AlarmManager::class.java)
        val intent = Intent(context, ReminderAlarmReceiver::class.java).setAction(ACTION_REMINDER).putExtra(EXTRA_ID, id)
        val pending = PendingIntent.getBroadcast(context, id.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return runCatching {
            manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, dueAtMs, pending)
            save(context, id, dueAtMs)
        }.isSuccess
    }

    fun cancel(context: Context, id: String) {
        val intent = Intent(context, ReminderAlarmReceiver::class.java).setAction(ACTION_REMINDER)
        val pending = PendingIntent.getBroadcast(context, id.hashCode(), intent, PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)
        if (pending != null) context.getSystemService(AlarmManager::class.java).cancel(pending)
        NotificationManagerCompat.from(context).cancel(id.hashCode())
        remove(context, id)
    }

    fun clear(context: Context) {
        load(context).keys.forEach { id -> cancel(context, id) }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(SCHEDULES).commit()
    }

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Medicine reminders", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "Generic reminders for clinician-approved medicines."
                },
            )
        }
    }
}
