package app.jrydesk.core

import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Real sockets on this computer; the PC at the other end is made up. */
class TunnelTest {
    private val all = Feature.entries.toSet()
    private val allowed = Permissions.ALL

    /** Threads are at work here, so real time has to pass as well. */
    private fun SessionRig.wait(what: String, ok: () -> Boolean) {
        repeat(3000) {
            run(0)
            if (ok()) return
            Thread.sleep(1)
        }
        fail("never happened: $what")
    }

    private fun freePort() = ServerSocket(0).use { it.localPort }

    private fun SessionRig.open(port: Int, permissions: Permissions = allowed): FakePeer {
        c.tunnel.setRules(listOf(TunnelRule("r", port, "192.168.0.7", 3389, true)))
        connect()
        phase(Phase.AUTH)
        c.submitPassword("correct", trust = false)
        return peer().also { it.open(permissions, features = all) }
    }

    private class Remote(private val ch: FakeChannel) {
        val frames = ArrayList<TunnelFrame>()
        init {
            ch.take = { frames += TunnelFrame.decode(it)!! }
        }
        fun send(id: Long, op: TunnelOp, data: ByteArray = ByteArray(0)) = ch.onData!!(TunnelFrame(id, op, data).encode())
        fun data() = frames.filter { it.op == TunnelOp.DATA }.fold(ByteArray(0)) { a, f -> a + f.payload }
        fun of(op: TunnelOp) = frames.filter { it.op == op }
    }

    @Test fun carriesBytesBothWaysWithinTheWindow() = session {
        val port = freePort()
        val pc = open(port)
        val remote = Remote(pc.tunnel)
        wait("listening") { c.tunnel.state.value.states["r"] == TunnelState.Listening.ON }
        val local = Socket(InetAddress.getByName("127.0.0.1"), port)
        wait("open") { remote.frames.isNotEmpty() }
        val id = remote.frames[0].id
        eq("""{"host":"192.168.0.7","port":3389}""", String(remote.frames.single().payload))
        eq(1, c.tunnel.state.value.open["r"])

        val up = ByteArray(700_000) { (it * 31 + it / 99).toByte() }
        thread { local.getOutputStream().write(up) }
        Thread.sleep(50)
        run()
        // The PC has not answered yet, so nothing may be sent.
        eq(1, remote.frames.size)
        remote.send(id, TunnelOp.OPENED)
        remote.send(id, TunnelOp.OPENED)
        wait("a full window") { remote.data().size == TunnelFrame.WINDOW }
        Thread.sleep(50)
        run()
        eq(TunnelFrame.WINDOW, remote.data().size)
        remote.send(id, TunnelOp.CREDIT, ByteArray(4).also { putU32(it, 400_000) })
        wait("the rest") { remote.data().size == up.size }
        assertArrayEquals(up, remote.data())

        val down = ByteArray(300_000) { (it * 7).toByte() }
        for (i in down.indices step TunnelFrame.DATA_BYTES) remote.send(id, TunnelOp.DATA, down.copyOfRange(i, minOf(down.size, i + TunnelFrame.DATA_BYTES)))
        remote.send(id, TunnelOp.END)
        var got = ByteArray(0)
        val reader = thread { got = local.getInputStream().readBytes() }
        wait("everything read") { !reader.isAlive }
        assertArrayEquals(down, got)
        wait("credit") { remote.of(TunnelOp.CREDIT).sumOf { readU32(it.payload) } >= TunnelFrame.WINDOW / 2 }
        local.close()
        wait("close") { remote.of(TunnelOp.CLOSE).isNotEmpty() }
        eq(1, remote.of(TunnelOp.END).size)
        eq(0, c.tunnel.state.value.open["r"])
    }

    @Test fun sayWhyItDidNotWork() = session {
        val port = freePort()
        val pc = open(port)
        val remote = Remote(pc.tunnel)
        wait("listening") { c.tunnel.active }
        val local = Socket(InetAddress.getByName("127.0.0.1"), port)
        wait("open") { remote.frames.isNotEmpty() }
        remote.send(remote.frames[0].id, TunnelOp.CLOSE, "refused".toByteArray())
        wait("problem") { c.tunnel.state.value.problems["r"] == TunnelCloseCode.REFUSED }
        val reader = thread { runCatching { local.getInputStream().read() } }
        wait("closed") { !reader.isAlive }
        // Nonsense from the other side.
        for (n in 0..6) pc.tunnel.onData!!(ByteArray(n) { 9 })
        remote.send(99, TunnelOp.DATA, ByteArray(5))
    }

    @Test fun stopsWithThePermissionAndWithTheLink() = session {
        val port = freePort()
        val pc = open(port, allowed.copy(tunnel = false))
        val remote = Remote(pc.tunnel)
        Thread.sleep(30)
        run()
        assertFalse(c.tunnel.active)
        pc.control.deliver(ControlFromHost.PermissionsChanged(allowed))
        wait("listening") { c.tunnel.active }
        val local = Socket(InetAddress.getByName("127.0.0.1"), port)
        wait("open") { remote.frames.isNotEmpty() }
        pc.control.deliver(ControlFromHost.PermissionsChanged(allowed.copy(tunnel = false)))
        eq(TunnelOp.CLOSE, remote.frames.last().op)
        wait("not listening") { !c.tunnel.active }
        val reader = thread { runCatching { local.getInputStream().read() } }
        wait("closed") { !reader.isAlive }
        pc.control.deliver(ControlFromHost.PermissionsChanged(allowed))
        wait("listening again") { c.tunnel.active }
        c.disconnect()
        wait("off") { c.tunnel.state.value.states["r"] == TunnelState.Listening.OFF && !c.tunnel.active }
    }

    @Test fun cutsAPCThatSendsMoreThanItWasGivenRoomFor() = session {
        val port = freePort()
        val remote = Remote(open(port).tunnel)
        wait("listening") { c.tunnel.active }
        val local = Socket(InetAddress.getByName("127.0.0.1"), port)
        wait("open") { remote.of(TunnelOp.OPEN).size == 1 }
        val id = remote.frames[0].id
        remote.send(id, TunnelOp.OPENED)
        // Nobody reads, so only the buffers of the system take some.
        val block = ByteArray(TunnelFrame.DATA_BYTES)
        var sent = 0L
        while (remote.of(TunnelOp.CLOSE).isEmpty() && sent < 200L shl 20) {
            remote.send(id, TunnelOp.DATA, block)
            sent += block.size
        }
        assertTrue("$sent", sent < 200L shl 20)
        eq(0, c.tunnel.state.value.open["r"])
        local.close()
        // One that keeps to its room goes on for as long as it likes.
        val second = Socket(InetAddress.getByName("127.0.0.1"), port)
        wait("open again") { remote.of(TunnelOp.OPEN).size == 2 }
        val next = remote.of(TunnelOp.OPEN)[1].id
        remote.send(next, TunnelOp.OPENED)
        var read = 0L
        val total = 5L * TunnelFrame.WINDOW
        val reader = thread { runCatching { while (read < total) read += second.getInputStream().read(ByteArray(65536)).also { check(it > 0) } } }
        var given = 0L
        while (given < total) {
            wait("credit") { given < TunnelFrame.WINDOW + remote.of(TunnelOp.CREDIT).filter { it.id == next }.sumOf { readU32(it.payload) } }
            remote.send(next, TunnelOp.DATA, block)
            given += block.size
        }
        wait("all of it") { !reader.isAlive }
        assertTrue(read >= total && remote.of(TunnelOp.CLOSE).none { it.id == next })
        second.close()
        c.disconnect()
        run()
    }

    @Test fun turningARuleOffEndsItsConnections() = session {
        val port = freePort()
        val remote = Remote(open(port).tunnel)
        wait("listening") { c.tunnel.active }
        val local = Socket(InetAddress.getByName("127.0.0.1"), port)
        wait("open") { remote.frames.isNotEmpty() }
        val rule = c.tunnel.state.value.rules[0]
        c.tunnel.setRules(listOf(rule, TunnelRule("other", freePort(), "b", 2, true)))
        eq(1, c.tunnel.state.value.open["r"])
        c.tunnel.setRules(listOf(rule.copy(on = false)))
        eq(TunnelOp.CLOSE, remote.frames.last().op)
        eq(0, c.tunnel.state.value.open["r"])
        wait("not listening") { !c.tunnel.active }
        local.close()
    }

    @Test fun aPortInUseIsReportedAndRulesAreChecked() = session {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { taken ->
            open(taken.localPort)
            wait("in use") { c.tunnel.state.value.states["r"] == TunnelState.Listening.IN_USE }
        }
        eq(c.tunnel.state.value.rules, Store(defaults, secure, clock).tunnelRules)
        assertTrue(TunnelRule.isHost("nas.local") && TunnelRule.isHost("fe80::1") && !TunnelRule.isHost("a b") && !TunnelRule.isHost(""))
        defaults.map["pd.tunnels"] = """[{"id":"x","localPort":80,"host":"a","port":1,"on":true}]"""
        assertTrue(Store(defaults, secure, clock).tunnelRules.isEmpty())
    }
}
