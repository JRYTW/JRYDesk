package app.jrydesk.android.link

import app.jrydesk.core.Http
import app.jrydesk.core.HttpAnswer
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

object WebHttp : Http {
    override suspend fun request(
        method: String, url: String, headers: Map<String, String>, body: ByteArray?, maxBytes: Int, timeoutMs: Int,
    ): HttpAnswer {
        val client = webClient.newBuilder().callTimeout(timeoutMs.toLong(), TimeUnit.MILLISECONDS).build()
        return withContext(Dispatchers.IO) {
            answer(client, request(url, headers).method(method, (body ?: ByteArray(0).takeIf { method in WITH_BODY })?.toRequestBody()).build()).use { r ->
                val source = r.body!!.source()
                if (source.request(maxBytes + 1L)) throw IOException("too long")
                HttpAnswer(r.code, source.readByteArray(), r.headers.toMap())
            }
        }
    }

    override suspend fun download(url: String, into: File, maxBytes: Long, progress: (Long) -> Unit) = withContext(Dispatchers.IO) {
        answer(webClient, request(url).build()).use { r ->
            if (!r.isSuccessful) throw IOException("HTTP ${r.code}")
            val input = r.body!!.byteStream()
            into.outputStream().use { out ->
                val chunk = ByteArray(64 * 1024)
                var done = 0L
                while (true) {
                    ensureActive()
                    val n = input.read(chunk)
                    if (n < 0) break
                    done += n
                    if (done > maxBytes) throw IOException("too long")
                    out.write(chunk, 0, n)
                    progress(done)
                }
            }
        }
    }

    /** The library wants one for these, even when there is nothing to say. */
    private val WITH_BODY = setOf("POST", "PUT", "PATCH")

    private fun request(url: String, headers: Map<String, String> = emptyMap()) = Request.Builder().url(url).apply {
        // Otherwise the version of the library goes to the server.
        header("User-Agent", "JRYDesk")
        headers.forEach(::header)
    }

    private suspend fun answer(client: OkHttpClient, request: Request): Response = suspendCancellableCoroutine { done ->
        val call = client.newCall(request)
        done.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = done.resumeWithException(e)
            override fun onResponse(call: Call, response: Response) = done.resume(response) { _, late, _ -> late.close() }
        })
    }
}
