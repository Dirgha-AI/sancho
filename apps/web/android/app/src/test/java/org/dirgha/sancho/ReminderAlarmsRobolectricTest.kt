package org.dirgha.sancho

import android.app.AlarmManager
import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Simulation-tier tests for the reminder/alarm native logic.
 *
 * Robolectric shadows SharedPreferences, AlarmManager, and PendingIntent on
 * the JVM, so these run in the existing `testDebugUnitTest` CI step with no
 * emulator or device. Assertions that depend on the exact-alarm permission
 * branch branch on `ReminderAlarms.canScheduleExact(context)` itself, so the
 * tests stay deterministic whatever the shadow default is.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ReminderAlarmsRobolectricTest {
    private val context: Context get() = ApplicationProvider.getApplicationContext()

    @Before
    fun clearSchedules() {
        ReminderAlarms.clear(context)
    }

    @Test
    fun saveLoadRemoveRoundTrip() {
        val dueAt = System.currentTimeMillis() + 60_000
        assertTrue(ReminderAlarms.save(context, "r1", dueAt))
        assertTrue(ReminderAlarms.load(context)["r1"] == dueAt)
        ReminderAlarms.remove(context, "r1")
        assertNull(ReminderAlarms.load(context)["r1"])
    }

    @Test
    fun scheduleAgreesWithExactAlarmPermission() {
        val dueAt = System.currentTimeMillis() + 60_000
        val canSchedule = ReminderAlarms.canScheduleExact(context)
        val scheduled = ReminderAlarms.schedule(context, "r1", dueAt)
        assertEquals(canSchedule, scheduled)
        if (canSchedule) {
            val shadow = shadowOf(context.getSystemService(AlarmManager::class.java))
            assertNotNull(shadow.nextScheduledAlarm)
        }
    }

    @Test
    @Config(sdk = [28])
    fun canScheduleExactBeforeAndroidS() {
        // Pre-S devices have no exact-alarm permission; scheduling is always allowed.
        assertTrue(ReminderAlarms.canScheduleExact(context))
    }

    @Test
    fun bootReceiverReschedulesFutureAndDropsPastWhenAllowed() {
        val now = System.currentTimeMillis()
        val futureAt = now + 60_000
        ReminderAlarms.save(context, "past", now - 1_000)
        ReminderAlarms.save(context, "future", futureAt)

        BootCompletedReceiver().onReceive(context, Intent(Intent.ACTION_BOOT_COMPLETED))

        val stored = ReminderAlarms.load(context)
        if (ReminderAlarms.canScheduleExact(context)) {
            assertNull(stored["past"])
            val shadow = shadowOf(context.getSystemService(AlarmManager::class.java))
            assertNotNull(shadow.nextScheduledAlarm)
        } else {
            // Without exact-alarm permission the receiver returns before
            // touching the stored schedules.
            assertNotNull(stored["past"])
        }
        assertTrue(stored["future"] == futureAt)
    }

    @Test
    fun bootReceiverIgnoresOtherActions() {
        val futureAt = System.currentTimeMillis() + 60_000
        ReminderAlarms.save(context, "future", futureAt)

        BootCompletedReceiver().onReceive(context, Intent(ReminderAlarms.ACTION_REMINDER))

        assertTrue(ReminderAlarms.load(context)["future"] == futureAt)
        val shadow = shadowOf(context.getSystemService(AlarmManager::class.java))
        assertNull(shadow.nextScheduledAlarm)
    }

    @Test
    fun reminderReceiverRemovesEntryOnlyForReminderAction() {
        val futureAt = System.currentTimeMillis() + 60_000
        ReminderAlarms.save(context, "r1", futureAt)

        ReminderAlarmReceiver().onReceive(context, Intent("org.dirgha.sancho.other"))
        assertTrue(ReminderAlarms.load(context)["r1"] == futureAt)

        val fire = Intent(ReminderAlarms.ACTION_REMINDER).putExtra(ReminderAlarms.EXTRA_ID, "r1")
        ReminderAlarmReceiver().onReceive(context, fire)
        assertNull(ReminderAlarms.load(context)["r1"])
    }

    @Test
    fun recordingSessionIdsAreStrict() {
        assertTrue(SanchoRecordingService.validSessionId("abc-123"))
        assertTrue(SanchoRecordingService.validSessionId("a".repeat(128)))
        assertFalse(SanchoRecordingService.validSessionId(""))
        assertFalse(SanchoRecordingService.validSessionId("a".repeat(129)))
        assertFalse(SanchoRecordingService.validSessionId("bad_id"))
        assertFalse(SanchoRecordingService.validSessionId("has space"))
        assertFalse(SanchoRecordingService.validSessionId("../secrets"))
    }
}
