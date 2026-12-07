package org.dirgha.sancho

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class SanchoRecordingService : Service() {
    private val executor = Executors.newSingleThreadExecutor()
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onCreate() {
        super.onCreate()
        startForeground(NOTIFICATION_ID, recordingNotification())
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Sancho:recording")
            .also { it.acquire(WAKE_LOCK_MS) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val sessionId = intent?.getStringExtra(EXTRA_SESSION_ID)
        val state = sessionId?.let(::stateFor)
        when (intent?.action) {
            ACTION_START -> if (state != null) record(state)
            ACTION_STOP -> {
                state?.stopRequested?.set(true)
                if (state != null && !state.started.get()) {
                    state.finished.countDown()
                    stopSelf()
                }
            }
        }
        if (state == null) stopSelf()
        return START_NOT_STICKY
    }

    private fun record(state: RecordingState) {
        if (!state.started.compareAndSet(false, true)) return
        executor.execute {
            var failure: String? = null
            val recordingStartedAt = System.nanoTime()
            try {
                while (!state.stopRequested.get() && elapsedMs(recordingStartedAt) < MAX_CONSULTATION_MS) {
                    val segment = File(filesDir, "${state.sessionId}-${UUID.randomUUID()}.m4a")
                    val recorder = createRecorder()
                    val startedAt = System.nanoTime()
                    try {
                        recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                        recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                        recorder.setAudioSamplingRate(24_000)
                        recorder.setAudioEncodingBitRate(64_000)
                        recorder.setMaxDuration(SEGMENT_MS.toInt())
                        recorder.setMaxFileSize(MAX_SEGMENT_BYTES)
                        recorder.setOutputFile(segment.absolutePath)
                        recorder.prepare()
                        recorder.start()
                        while (!state.stopRequested.get() && elapsedMs(startedAt) < SEGMENT_MS) {
                            Thread.sleep(100)
                        }
                        recorder.stop()
                        val durationMs = elapsedMs(startedAt)
                        if (segment.length() > 0) {
                            synchronized(state.files) {
                                state.files.add(RecordedFile(segment.name, durationMs))
                            }
                        } else {
                            segment.delete()
                        }
                    } catch (_: RuntimeException) {
                        segment.delete()
                        failure = "recording_failed"
                    } finally {
                        recorder.reset()
                        recorder.release()
                    }
                    if (failure != null) break
                }
            } finally {
                state.failure = failure
                state.finished.countDown()
                HandlerCompat.post(this) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
            }
        }
    }

    private fun createRecorder(): MediaRecorder =
        if (Build.VERSION.SDK_INT >= 31) MediaRecorder(this) else MediaRecorder::class.java.getDeclaredConstructor().newInstance()

    private fun elapsedMs(startedAt: Long): Long = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)

    private fun recordingNotification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                NotificationChannel(RECORDING_CHANNEL, "Recording status", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Shows when Sancho is recording."
                    setSound(null, null)
                    enableVibration(false)
                },
            )
        }
        val open = PendingIntent.getActivity(
            this,
            NOTIFICATION_ID,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, RECORDING_CHANNEL)
        } else {
            // Pre-Oreo devices (minSdk 24/25) have no notification channels;
            // the deprecated channel-less constructor is the correct API there.
            Notification.Builder(this)
        }
        return builder
            .setSmallIcon(R.drawable.ic_stat_recording)
            .setContentTitle("Sancho")
            .setContentText("Recording. Open Sancho.")
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .build()
    }

    override fun onDestroy() {
        executor.shutdown()
        wakeLock?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private object HandlerCompat {
        fun post(service: Service, block: () -> Unit) {
            android.os.Handler(service.mainLooper).post(block)
        }
    }

    companion object {
        const val ACTION_START = "org.dirgha.sancho.audio.START"
        const val ACTION_STOP = "org.dirgha.sancho.audio.STOP"
        const val EXTRA_SESSION_ID = "sessionId"
        const val RECORDING_CHANNEL = "sancho.recording"
        const val NOTIFICATION_ID = 1201
        const val SEGMENT_MS = 30_000L
        const val MAX_SEGMENT_BYTES = 8L * 1024 * 1024
        private const val MAX_CONSULTATION_MS = 30L * 60L * 1000L
        private const val WAKE_LOCK_MS = MAX_CONSULTATION_MS + 60_000L
        private const val SESSION_PATTERN = "[A-Za-z0-9-]{1,128}"

        data class RecordedFile(val name: String, val durationMs: Long)
        private class RecordingState(val sessionId: String) {
            val stopRequested = AtomicBoolean(false)
            val started = AtomicBoolean(false)
            val finished = CountDownLatch(1)
            val files = mutableListOf<RecordedFile>()
            @Volatile var failure: String? = null
        }
        private val states = mutableMapOf<String, RecordingState>()

        private fun stateFor(sessionId: String): RecordingState = synchronized(states) { states.getOrPut(sessionId) { RecordingState(sessionId) } }
        fun validSessionId(sessionId: String): Boolean = Regex(SESSION_PATTERN).matches(sessionId)

        private fun startServiceCompat(context: Context, intent: Intent) {
            // startForegroundService is API 26+; on 24/25 plain startService is
            // correct (the service promotes itself via startForeground).
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun start(context: Context, sessionId: String) {
            stateFor(sessionId)
            val intent = Intent(context, SanchoRecordingService::class.java)
                .setAction(ACTION_START)
                .putExtra(EXTRA_SESSION_ID, sessionId)
            startServiceCompat(context, intent)
        }

        fun stop(context: Context, sessionId: String): Boolean {
            val state = stateFor(sessionId)
            state.stopRequested.set(true)
            startServiceCompat(context, Intent(context, SanchoRecordingService::class.java).setAction(ACTION_STOP).putExtra(EXTRA_SESSION_ID, sessionId))
            return state.finished.await(5, TimeUnit.SECONDS)
        }

        fun segments(context: Context, sessionId: String): List<RecordedFile> {
            val state = synchronized(states) { states[sessionId] }
            if (state != null) synchronized(state.files) { return state.files.toList() }
            return sessionFiles(context, sessionId)
                .map { RecordedFile(it.name, 0) }
                .sortedBy { it.name }
        }

        private fun sessionFiles(context: Context, sessionId: String): List<File> =
            context.filesDir.listFiles { file -> file.isFile && file.name.startsWith("$sessionId-") && file.extension == "m4a" }?.toList().orEmpty()

        fun delete(context: Context, sessionId: String) {
            val state = synchronized(states) { states[sessionId] }
            state?.stopRequested?.set(true)
            state?.finished?.await(5, TimeUnit.SECONDS)
            sessionFiles(context, sessionId).forEach { it.delete() }
            synchronized(states) { states.remove(sessionId) }
        }

        fun deleteAll(context: Context) {
            val active = synchronized(states) { states.values.toList() }
            active.forEach { it.stopRequested.set(true) }
            active.forEach { it.finished.await(5, TimeUnit.SECONDS) }
            context.filesDir.listFiles { file -> file.isFile && file.extension == "m4a" }?.forEach { it.delete() }
            synchronized(states) { states.clear() }
        }
    }
}
