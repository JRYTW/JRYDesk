package app.jrydesk.core

import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Implemented by the app. Everything here runs on one thread, the one of the scope that the core was given;
// callbacks must arrive on it too.

interface SignalSocket {
    var onOpen: (() -> Unit)?
    var onText: ((String) -> Unit)?
    var onClose: (() -> Unit)?
    fun open()
    fun send(text: String)
    fun close()
}

enum class PeerState { CONNECTING, CONNECTED, DISCONNECTED, FAILED, CLOSED }

interface DataChannel {
    val label: String
    val isOpen: Boolean
    val bufferedAmount: Long
    var onText: ((String) -> Unit)?
    var onData: ((ByteArray) -> Unit)?
    var onClose: (() -> Unit)?
    /** `bufferedAmount` went down. */
    var onDrain: (() -> Unit)?
    fun send(text: String): Boolean
    fun send(data: ByteArray): Boolean
}

interface PeerLink {
    var onLocalCandidate: ((IceCandidate?) -> Unit)?
    var onState: ((PeerState) -> Unit)?
    var onChannel: ((DataChannel) -> Unit)?
    /** Sets the remote offer, creates and applies the answer, and returns the sdp of the local description. Throws when WebRTC refuses. */
    suspend fun accept(offer: String): String
    suspend fun add(candidate: IceCandidate?)
    fun setAudioEnabled(enabled: Boolean)
    suspend fun stats(): LinkStats?
    fun close()
}

interface LinkFactory {
    fun makeSocket(url: String): SignalSocket
    fun makePeer(iceServers: List<IceServer>): PeerLink
}

interface KeyValueStore {
    operator fun get(key: String): String?
    operator fun set(key: String, value: String?)
}

interface Clock {
    /** Epoch ms. */
    val now: Long
    /** Monotonic ms. */
    val uptime: Long
}

object SystemClock : Clock {
    override val now get() = System.currentTimeMillis()
    override val uptime get() = System.nanoTime() / 1_000_000
}

/** Never runs `job` before the caller has returned. */
fun CoroutineScope.after(ms: Long, job: () -> Unit): Job = launch {
    delay(ms.coerceAtLeast(1))
    job()
}

class HttpAnswer(val status: Int, val body: ByteArray, private val headers: Map<String, String> = emptyMap()) {
    val ok get() = status in 200..299
    fun header(name: String): String? = headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
}

interface Http {
    /** Throws IOException when there is no answer, or one of more than `maxBytes`. */
    suspend fun request(
        method: String, url: String, headers: Map<String, String> = emptyMap(), body: ByteArray? = null,
        maxBytes: Int = 1024 * 1024, timeoutMs: Int = 15_000,
    ): HttpAnswer

    /** Writes the answer to a file. `progress` gets the bytes so far, on any thread. */
    suspend fun download(url: String, into: File, maxBytes: Long, progress: (Long) -> Unit)
}
