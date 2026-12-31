package app.jrydesk.android.system

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import app.jrydesk.core.KeyValueStore
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.ProviderException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class PlainStore(context: Context) : KeyValueStore {
    private val file = context.getSharedPreferences("jrydesk", Context.MODE_PRIVATE)

    override fun get(key: String): String? = file.getString(key, null)

    override fun set(key: String, value: String?) = file.edit { putString(key, value) }
}

/** Encrypted with a key that never leaves the Keystore of this phone. What cannot be decrypted counts as missing. */
class SecureStore(context: Context, private val provider: String = PROVIDER) : KeyValueStore {
    private val file = context.getSharedPreferences("sealed", Context.MODE_PRIVATE)
    private val key: SecretKey by lazy {
        val store = KeyStore.getInstance(provider).apply { load(null) }
        store.getKey(ALIAS, null) as SecretKey? ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, provider).run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            generateKey()
        }
    }

    override fun get(key: String): String? {
        val sealed = file.getString(key, null) ?: return null
        return trying {
            val bytes = Base64.decode(sealed, Base64.NO_WRAP)
            val cipher = Cipher.getInstance(ALGORITHM)
            cipher.init(Cipher.DECRYPT_MODE, this.key, GCMParameterSpec(128, bytes, 0, IV))
            // An entry moved to another name does not open.
            cipher.updateAAD(key.toByteArray())
            String(cipher.doFinal(bytes, IV, bytes.size - IV))
        }
    }

    /** With a Keystore that refuses to work nothing is kept, not even what was there before. */
    override fun set(key: String, value: String?) {
        val sealed = value?.let {
            trying {
                val cipher = Cipher.getInstance(ALGORITHM)
                cipher.init(Cipher.ENCRYPT_MODE, this.key)
                cipher.updateAAD(key.toByteArray())
                Base64.encodeToString(cipher.iv + cipher.doFinal(it.toByteArray()), Base64.NO_WRAP)
            }
        }
        file.edit { putString(key, sealed) }
    }

    private fun trying(job: () -> String): String? = try {
        job()
    } catch (_: GeneralSecurityException) {
        null
    } catch (_: ProviderException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: IOException) {
        null
    }

    private companion object {
        const val PROVIDER = "AndroidKeyStore"
        const val ALIAS = "jrydesk"
        const val ALGORITHM = "AES/GCM/NoPadding"
        const val IV = 12
    }
}
