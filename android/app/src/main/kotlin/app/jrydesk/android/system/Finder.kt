package app.jrydesk.android.system

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.provider.Settings
import app.jrydesk.android.BuildConfig
import app.jrydesk.core.NearDevice
import app.jrydesk.core.ServerAddress
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/** Devices with JRYDesk on this network, while somebody looks for them. */
class Finder(context: Context, private val scope: CoroutineScope, private val me: () -> String?, private val own: () -> ServerAddress?) {
    private val nsd = context.getSystemService(NsdManager::class.java)
    private val devices = MutableStateFlow<Map<String, NearDevice>>(emptyMap())
    private val list = MutableStateFlow<List<NearDevice>>(emptyList())
    val found: StateFlow<List<NearDevice>> = list.asStateFlow()
    private var search: Search? = null
    private var lookers = 0

    fun look(on: Boolean) {
        lookers += if (on) 1 else -1
        if (lookers > 0 && search == null) search = Search().also { it.start() }
        if (lookers == 0) {
            search?.stop()
            search = null
        }
    }

    /** The emulator does not hear the network around it. */
    private val made = if (BuildConfig.DEBUG) Settings.Global.getString(context.contentResolver, "jrydesk_near") else null

    private fun publish() {
        val here = devices.value.values + listOfNotNull(made?.split(';')?.associate { it.substringBefore('=') to it.substringAfter('=') }?.let { NearDevice.read(it, own()) })
        list.value = here.filter { it.hostId != me() }.distinctBy { it.hostId }.sortedWith(compareBy({ it.name }, { it.hostId }))
    }

    private inner class Search : NsdManager.DiscoveryListener {
        /** Before Android 14 only one question at a time gets an answer. */
        private val asked = Channel<NsdServiceInfo>(Channel.UNLIMITED)
        private var asking: Job? = null

        fun start() {
            devices.value = emptyMap()
            publish()
            asking = scope.launch { for (service in asked) ask(service)?.let { d -> put(service.serviceName, d) } }
            nsd.discoverServices(NearDevice.SERVICE, NsdManager.PROTOCOL_DNS_SD, this)
        }

        fun stop() {
            asking?.cancel()
            try {
                nsd.stopServiceDiscovery(this)
            } catch (_: IllegalArgumentException) {
                // It never began.
            }
        }

        private fun put(key: String, device: NearDevice?) {
            if (search !== this) return
            devices.update { if (device == null) it - key else it + (key to device) }
            publish()
        }

        @Suppress("DEPRECATION")
        private suspend fun ask(service: NsdServiceInfo): NearDevice? = suspendCancellableCoroutine { go ->
            nsd.resolveService(service, object : NsdManager.ResolveListener {
                override fun onResolveFailed(info: NsdServiceInfo, error: Int) = go.resume(null)
                override fun onServiceResolved(info: NsdServiceInfo) =
                    go.resume(NearDevice.read(info.attributes.mapValues { (_, v) -> v?.toString(Charsets.UTF_8).orEmpty() }, own()))
            })
        }

        override fun onServiceFound(service: NsdServiceInfo) {
            asked.trySend(service)
        }

        override fun onServiceLost(service: NsdServiceInfo) {
            scope.launch { put(service.serviceName, null) }
        }

        override fun onStartDiscoveryFailed(type: String, error: Int) = Unit
        override fun onStopDiscoveryFailed(type: String, error: Int) = Unit
        override fun onDiscoveryStarted(type: String) = Unit
        override fun onDiscoveryStopped(type: String) = Unit
    }
}
