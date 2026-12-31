package app.jrydesk.android.link

import app.jrydesk.core.SignalSocket
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/** Shared by everything that talks to the server, so that one pool of threads and connections is enough. */
val webClient: OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(12, TimeUnit.SECONDS)
    // A server that redirects elsewhere is not the one that was asked for.
    .followRedirects(false)
    .build()

private val socketClient = webClient.newBuilder().readTimeout(0, TimeUnit.SECONDS).pingInterval(25, TimeUnit.SECONDS).build()

class WebSocketLink(private val url: String, private val onMain: (() -> Unit) -> Unit) : SignalSocket {
    override var onOpen: (() -> Unit)? = null
    override var onText: ((String) -> Unit)? = null
    override var onClose: (() -> Unit)? = null
    private var socket: WebSocket? = null
    private var closed = false

    override fun open() {
        socket = socketClient.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = forward { this@WebSocketLink.onOpen?.invoke() }
            override fun onMessage(webSocket: WebSocket, text: String) = forward { onText?.invoke(text) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = ended()
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = ended()
        })
    }

    private fun forward(job: () -> Unit) = onMain { if (!closed) job() }

    private fun ended() = forward {
        close()
        onClose?.invoke()
    }

    override fun send(text: String) {
        socket?.send(text)
    }

    override fun close() {
        if (closed) return
        closed = true
        // Anything other than a clean end is as good, because the server watches the connection itself.
        if (socket?.close(1000, null) == false) socket?.cancel()
    }
}
