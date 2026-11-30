package org.dirgha.sancho

import android.content.pm.PackageManager
import android.util.Base64
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.File

@CapacitorPlugin(
    name = "SanchoAudio",
    permissions = [Permission(alias = "microphone", strings = [android.Manifest.permission.RECORD_AUDIO])],
)
class SanchoAudioPlugin : Plugin() {
    @PluginMethod
    fun startRecording(call: PluginCall) {
        val sessionId = call.getString("sessionId")
        if (call.getBoolean("consentConfirmed") != true || sessionId == null || !SanchoRecordingService.validSessionId(sessionId)) {
            call.reject("consent_and_valid_session_required")
            return
        }
        if (!microphoneGranted()) {
            requestPermissionForAlias("microphone", call, "microphonePermissionResult")
            return
        }
        start(call)
    }

    @PermissionCallback
    private fun microphonePermissionResult(call: PluginCall) {
        if (!microphoneGranted()) call.reject("microphone_permission_denied") else start(call)
    }

    private fun start(call: PluginCall) {
        val sessionId = call.getString("sessionId") ?: return call.reject("invalid_session")
        SanchoRecordingService.start(context, sessionId)
        call.resolve(JSObject().apply {
            put("sessionId", sessionId)
            put("chunkMs", SanchoRecordingService.SEGMENT_MS)
        })
    }

    @PluginMethod
    fun stopRecording(call: PluginCall) {
        val sessionId = call.getString("sessionId")
        if (sessionId == null || !SanchoRecordingService.validSessionId(sessionId)) {
            call.reject("invalid_session")
            return
        }
        if (!SanchoRecordingService.stop(context, sessionId)) {
            call.reject("recording_stop_timeout")
            return
        }
        resolveSegments(call, sessionId)
    }

    @PluginMethod
    fun listSegments(call: PluginCall) {
        val sessionId = call.getString("sessionId")
        if (sessionId == null || !SanchoRecordingService.validSessionId(sessionId)) {
            call.reject("invalid_session")
            return
        }
        resolveSegments(call, sessionId)
    }

    private fun resolveSegments(call: PluginCall, sessionId: String) {
        val segments = JSArray()
        SanchoRecordingService.segments(context, sessionId).forEach { segment ->
            val file = File(context.filesDir, segment.name)
            segments.put(JSObject().apply {
                put("name", segment.name)
                put("mime", "audio/mp4")
                put("durationMs", segment.durationMs)
                put("sizeBytes", file.length())
            })
        }
        call.resolve(JSObject().apply {
            put("sessionId", sessionId)
            put("segments", segments)
        })
    }

    @PluginMethod
    fun readSegment(call: PluginCall) {
        val sessionId = call.getString("sessionId")
        val name = call.getString("name")
        if (sessionId == null || name == null || !SanchoRecordingService.validSessionId(sessionId) || !Regex("$sessionId-[A-Za-z0-9-]+\\.m4a").matches(name)) {
            call.reject("invalid_segment")
            return
        }
        val file = File(context.filesDir, name)
        if (!file.isFile || file.length() > SanchoRecordingService.MAX_SEGMENT_BYTES) {
            call.reject("segment_unavailable")
            return
        }
        call.resolve(JSObject().apply {
            put("name", name)
            put("mime", "audio/mp4")
            put("base64", Base64.encodeToString(file.readBytes(), Base64.NO_WRAP))
        })
    }

    @PluginMethod
    fun deleteSession(call: PluginCall) {
        val sessionId = call.getString("sessionId")
        if (sessionId == null || !SanchoRecordingService.validSessionId(sessionId)) {
            call.reject("invalid_session")
            return
        }
        SanchoRecordingService.delete(context, sessionId)
        call.resolve()
    }

    @PluginMethod
    fun deleteAllSessions(call: PluginCall) {
        SanchoRecordingService.deleteAll(context)
        call.resolve()
    }

    @PluginMethod
    fun readiness(call: PluginCall) {
        call.resolve(JSObject().apply {
            put("foregroundAudio", true)
            put("microphone", microphoneGranted())
            put("chunkMs", SanchoRecordingService.SEGMENT_MS)
        })
    }

    private fun microphoneGranted(): Boolean =
        context.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
}
