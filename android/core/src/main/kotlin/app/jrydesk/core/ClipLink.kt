package app.jrydesk.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

data class ClipState(
    /** What the PC has on its clipboard, when that is not text. */
    val offer: Offered? = null,
    /** On its way to the clipboard of the PC. */
    val sending: Sending? = null,
) {
    enum class Step { THERE, COMING, READY, FAILED }

    data class Offered(val offer: Offer, val step: Step, val transfer: Long? = null, val saved: Saved? = null)
    data class Sending(val name: String, val transfer: Long)
}

/** Pictures and files between the clipboards, and documents that were printed on the PC. */
class ClipLink internal constructor(private val scope: CoroutineScope, private val files: TransferCenter, private val o: Owner) {
    internal interface Owner {
        fun send(msg: ControlFromClient): Boolean
        fun changed(state: ClipState)
        /** Pictures come without asking. */
        val auto: Boolean
        /** Something new was copied on the PC: it can be fetched, is here, or could not be fetched. */
        fun arrived(offer: ClipState.Offered)
        fun printed(offer: Offer, saved: Saved)
        fun printGone(id: String)
    }

    private var state = ClipState()
        set(value) {
            field = value
            o.changed(value)
        }
    private var waiting: Pair<String, CompletableDeferred<Boolean>>? = null
    /** The PC offers a document again when the link comes back; one of them is enough. */
    private val prints = HashSet<String>()

    // --------------------------------------------------------- from the PC

    internal fun onOffer(offer: Offer) {
        if (offer.kind == OfferKind.PRINT) return print(offer)
        dropOffer()
        val there = ClipState.Offered(offer, ClipState.Step.THERE)
        state = state.copy(offer = there)
        if (offer.kind == OfferKind.IMAGE && offer.size <= Limits.AUTO_CLIP_BYTES && o.auto) fetch(null, Limits.AUTO_CLIP_BYTES) else o.arrived(there)
    }

    internal fun onGone(id: String) {
        o.printGone(id)
        val offer = state.offer ?: return
        // What is here already can still be used.
        if (offer.offer.id == id && offer.step != ClipState.Step.READY) dropOffer()
    }

    /** Something else is on the clipboard of the PC now, so there is nothing left to fetch. */
    internal fun dropOffer() {
        val offer = state.offer ?: return
        state = state.copy(offer = null)
        offer.transfer?.let(::discard)
    }

    /** `into`: where files go; without it they stay private. */
    fun fetch(into: (() -> Sink)? = null) = fetch(into, null)

    private fun fetch(into: (() -> Sink)?, limit: Long?) {
        val offered = state.offer?.takeIf { it.step == ClipState.Step.THERE || it.step == ClipState.Step.FAILED } ?: return
        val ticket = files.fetch(offered.offer, Transfer.Purpose.CLIP, into, limit)
        val coming = offered.copy(step = ClipState.Step.COMING, transfer = ticket.id)
        state = state.copy(offer = coming)
        scope.launch {
            val saved = ticket.result.await()
            if (state.offer != coming) return@launch
            val next = if (saved != null) coming.copy(step = ClipState.Step.READY, saved = saved) else offered.copy(step = ClipState.Step.FAILED)
            state = state.copy(offer = next)
            o.arrived(next)
        }
    }

    private fun print(offer: Offer) {
        if (!prints.add(offer.id)) return
        scope.launch {
            val saved = files.fetch(offer, Transfer.Purpose.PRINT, limit = MAX_PRINT_BYTES).result.await()
            if (saved != null) o.printed(offer, saved) else prints.remove(offer.id)
        }
    }

    // ----------------------------------------------------------- to the PC

    /** True once it is on the clipboard of the PC, null when it was cancelled. A second call takes the place of the first. */
    suspend fun put(kind: OfferKind, name: String, sources: List<Source>): Boolean? {
        cancel()
        val id = DeskCrypto.randomToken(12)
        val ticket = files.uploadClip(id, name, sources)
        val mine = ClipState.Sending(name, ticket.id)
        state = state.copy(sending = mine)
        val sent = ticket.result.await() != null
        val ok = sent && state.sending == mine && commit(id, kind)
        if (state.sending != mine) return null
        state = state.copy(sending = null)
        files.dismiss(ticket.id)
        return ok
    }

    private suspend fun commit(id: String, kind: OfferKind): Boolean {
        val answer = CompletableDeferred<Boolean>()
        waiting = id to answer
        if (!o.send(ControlFromClient.ClipSet(id, kind))) return false
        return withTimeoutOrNull(DONE_MS) { answer.await() } ?: false
    }

    internal fun onDone(id: String, ok: Boolean) {
        waiting?.takeIf { it.first == id }?.second?.complete(ok)
    }

    fun cancel() {
        val sending = state.sending ?: return
        state = state.copy(sending = null)
        waiting?.second?.complete(false)
        discard(sending.transfer)
    }

    /** The link is gone, and with it the clipboard as it was. */
    internal fun reset() {
        cancel()
        dropOffer()
    }

    private fun discard(transfer: Long) {
        files.cancel(transfer)
        files.dismiss(transfer)
    }

    internal companion object {
        private const val DONE_MS = 20_000L
        /** Printed documents come without asking, too. */
        const val MAX_PRINT_BYTES = 200L shl 20
    }
}
