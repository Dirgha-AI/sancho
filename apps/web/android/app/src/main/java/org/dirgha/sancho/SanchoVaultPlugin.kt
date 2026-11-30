package org.dirgha.sancho

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec

@CapacitorPlugin(name = "SanchoVault")
class SanchoVaultPlugin : Plugin() {
    @PluginMethod
    fun putSecret(call: PluginCall) {
        val id = call.getString("id")
        val encoded = call.getString("value")
        if (id == null || !validId(id) || encoded == null) {
            call.reject("invalid_secret")
            return
        }
        try {
            val bytes = Base64.decode(encoded, Base64.NO_WRAP)
            if (bytes.size > MAX_SECRET_BYTES) {
                call.reject("secret_too_large")
            } else {
                writeSecret(id, bytes)
                call.resolve()
            }
        } catch (_: Exception) {
            call.reject("vault_write_failed")
        }
    }

    @PluginMethod
    fun getSecret(call: PluginCall) {
        val id = call.getString("id")
        if (id == null || !validId(id)) {
            call.reject("invalid_secret")
            return
        }
        runCatching {
            val value = readSecret(id)
            call.resolve(JSObject().apply { put("value", value ?: JSONObject.NULL) })
        }.onFailure { call.reject("vault_read_failed") }
    }

    @PluginMethod
    fun removeSecret(call: PluginCall) {
        val id = call.getString("id")
        if (id == null || !validId(id)) {
            call.reject("invalid_secret")
            return
        }
        fileFor(id).delete()
        call.resolve()
    }

    @PluginMethod
    fun removeCaseMedia(call: PluginCall) {
        val caseId = call.getString("caseId")
        if (caseId == null || !validId(caseId)) {
            call.reject("invalid_case_id")
            return
        }
        context.filesDir.listFiles { file -> file.isFile && file.name.startsWith("secret-case-$caseId-") }?.forEach { it.delete() }
        call.resolve()
    }

    @PluginMethod
    fun wipeVault(call: PluginCall) {
        runCatching {
            context.filesDir.listFiles { file -> file.isFile && (file.name.startsWith("secret-") || file.name.endsWith(".vault.tmp")) }?.forEach { it.delete() }
            val keyStore = KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }
            if (keyStore.containsAlias(KEY_ALIAS)) keyStore.deleteEntry(KEY_ALIAS)
            call.resolve(JSObject().put("wiped", true))
        }.onFailure { call.reject("vault_wipe_failed") }
    }

    @PluginMethod
    fun readiness(call: PluginCall) {
        runCatching {
            val key = key()
            val info = SecretKeyFactory.getInstance(key.algorithm, ANDROID_KEY_STORE).getKeySpec(key, KeyInfo::class.java) as KeyInfo
            call.resolve(JSObject().apply {
                put("available", true)
                put("hardwareBacked", info.isInsideSecureHardware)
                put("algorithm", "AES-256-GCM")
            })
        }.onFailure {
            call.resolve(JSObject().apply {
                put("available", false)
                put("hardwareBacked", false)
                put("algorithm", "AES-256-GCM")
            })
        }
    }

    private fun writeSecret(id: String, bytes: ByteArray) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val encrypted = cipher.doFinal(bytes)
        val target = fileFor(id)
        val temporary = File(context.filesDir, "${target.name}.vault.tmp")
        FileOutputStream(temporary).use { output ->
            output.write(cipher.iv)
            output.write(encrypted)
            output.fd.sync()
        }
        if (!temporary.renameTo(target)) {
            temporary.delete()
            throw GeneralSecurityException("atomic rename failed")
        }
    }

    private fun readSecret(id: String): String? {
        val file = fileFor(id)
        if (!file.exists()) return null
        if (file.length() > MAX_SECRET_BYTES + 32) throw GeneralSecurityException("invalid secret size")
        val bytes = file.readBytes()
        if (bytes.size <= IV_BYTES) throw GeneralSecurityException("invalid secret envelope")
        val iv = bytes.copyOfRange(0, IV_BYTES)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, iv))
        return Base64.encodeToString(cipher.doFinal(bytes.copyOfRange(IV_BYTES, bytes.size)), Base64.NO_WRAP)
    }

    private fun fileFor(id: String): File = File(context.filesDir, "secret-$id.bin")

    private fun key(): SecretKey = synchronized(keyLock) {
        val keyStore = KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey) ?: generateVaultKey(keyStore)
    }

    private fun generateVaultKey(keyStore: KeyStore): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEY_STORE)
        val spec = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build()
        return try {
            generator.init(spec)
            generator.generateKey()
        } catch (_: GeneralSecurityException) {
            if (keyStore.containsAlias(KEY_ALIAS)) keyStore.deleteEntry(KEY_ALIAS)
            generator.init(spec)
            generator.generateKey()
        }
    }

    private fun validId(id: String): Boolean = ID_PATTERN.matches(id)

    companion object {
        private const val ANDROID_KEY_STORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "sancho.vault.aes256.v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12
        private const val TAG_BITS = 128
        private const val MAX_SECRET_BYTES = 64 * 1024 * 1024
        private val ID_PATTERN = Regex("[A-Za-z0-9_-]{1,160}")
        private val keyLock = Any()
    }
}
