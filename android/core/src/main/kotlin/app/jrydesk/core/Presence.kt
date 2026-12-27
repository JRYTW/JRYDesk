package app.jrydesk.core

import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Asks the servers which of the known computers are online, for as long as somebody looks at the list. */
class PresenceWatch(
    private val scope: CoroutineScope, private val store: Store, private val http: Http, private val home: () -> ServerAddress?,
    private val clock: Clock = SystemClock,
) {
    private data class Asked(val id: String, val key: String, val server: ServerAddress, val sure: Boolean)

    private val now = MutableStateFlow(emptyMap<String, Boolean>())
    /** By id. Who is missing here is not known to be online or offline. */
    val state: StateFlow<Map<String, Boolean>> = now.asStateFlow()
    private var job: Job? = null
    private var at = 0L

    fun watch(on: Boolean) {
        if (on == (job != null)) return
        job?.cancel()
        job = null
        if (!on) return
        if (clock.now - at !in 0..STALE_MS) now.value = emptyMap()
        job = scope.launch {
            var misses = 0
            while (true) {
                val list = list()
                misses = if (look(list)) 0 else misses + 1
                val wait = minOf(EVERY_MS shl misses.coerceAtMost(5), MAX_MS)
                // A computer that is new in the list is asked about at once.
                withTimeoutOrNull(wait) { store.hosts.first { list() != list } }
            }
        }
    }

    private fun list(): List<Asked> = store.hosts.value.mapNotNull { h ->
        val key = h.presence ?: h.wake?.key ?: return@mapNotNull null
        Asked(h.id, key, h.server ?: home() ?: return@mapNotNull null, h.presence != null)
    }

    /** False when a server did not answer. */
    private suspend fun look(list: List<Asked>): Boolean {
        val found = HashMap<String, Boolean>()
        var all = true
        for ((server, some) in list.groupBy { it.server }) for (part in some.chunked(MAX_HOSTS)) {
            val online = try {
                ask(server, part)
            } catch (_: IOException) {
                null
            }
            if (online == null) all = false
            // A computer whose version does not tell its presence is never reported online, which says nothing about it.
            else for (h in part) if (h.id in online || h.sure) found[h.id] = h.id in online
        }
        at = clock.now
        now.value = found
        return all
    }

    private suspend fun ask(server: ServerAddress, part: List<Asked>): Set<String>? {
        val body = obj("hosts" to part.map { obj("id" to it.id, "proof" to DeskCrypto.presenceProof(it.key)) }).stringify().toByteArray()
        val r = http.request("POST", server.url(STATUS_PATH), mapOf("Content-Type" to "application/json"), body, maxBytes = 64 * 1024)
        val online = (if (r.ok) message(String(r.body)) else null)?.get("online") as? Json.Arr ?: return null
        return online.items.mapNotNullTo(HashSet()) { it.hostId() }
    }

    private companion object {
        const val EVERY_MS = 30_000L
        const val MAX_MS = 10 * 60_000L
        const val STALE_MS = 2 * 60_000L
        const val MAX_HOSTS = 200
    }
}
