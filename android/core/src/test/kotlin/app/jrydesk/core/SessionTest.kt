package app.jrydesk.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LoginTest {
    @Test fun connectsAndSignsTheAnswer() = session {
        connect()
        phase(Phase.AUTH)
        c.submitPassword("correct", trust = false)
        val pc = peer()
        val a = host.answers.single()
        eq("answer/sdp\r\n", a.sdp)
        eq(DeskCrypto.sdpMac(host.session!!, DeskCrypto.SdpType.ANSWER, a.sdp), a.mac)
        run()
        eq(listOf("Hello", "Auth", "Answer", "Ice"), host.types)
        pc.open()
        run()
        assertTrue(s.phase == Phase.CONNECTED && s.verified)
        eq(listOf(Phase.IDLE, Phase.CONNECTING, Phase.AUTH, Phase.VERIFYING, Phase.STARTING, Phase.CONNECTED), phases)
        eq("書房電腦", store.hosts.value.single().name)
        eq(server, store.hosts.value.single().server)
        eq("ws://192.168.1.5:8470/ws", host.urls.single())
        assertFalse("correct" in saved)
        val stats = test.backgroundScope.async { c.stats() }
        run()
        eq(LinkStats(fps = 60.0), stats.getCompleted())
    }

    @Test fun wrongPasswordCanBeCorrectedOnTheSameChallenge() = session {
        connect("wrong")
        error(FailureCode.AUTH_WRONG_CREDENTIALS)
        assertTrue(s.phase == Phase.AUTH && host.peers.isEmpty())
        c.submitPassword("correct", trust = false)
        peer()
        eq(1, host.connects)
    }

    @Test fun usesTheRelayThatTheHostNamesAfterTheLogin() = session {
        val relay = listOf(IceServer(listOf("turn:t.example"), "u", "c"))
        host.rewrite = { if (it is PeerFromHost.AuthOk) it.copy(iceServers = relay) else it }
        connect("correct")
        peer()
        eq(listOf(relay), host.ice)
    }

    @Test fun abortsWhenTheHostCannotProveItself() = session {
        host.forgeProof = true
        connect("my-secret")
        phase(Phase.ENDED)
        eq(FailureCode.HOST_UNVERIFIED, s.error)
        eq(listOf("Hello", "Auth"), host.types)
        assertTrue(host.peers.isEmpty() && host.received.none { "my-secret" in it.encode() })
        run()
        eq(listOf(SessionEndReason.AUTH_FAILED), host.ended)
    }

    @Test fun abortsOnAnEmptyProof() = session {
        host.rewrite = { if (it is PeerFromHost.AuthFail) PeerFromHost.AuthOk("", Permissions.ALL) else it }
        connect("wrong")
        error(FailureCode.HOST_UNVERIFIED)
    }

    @Test fun abortsOnATamperedOfferBeforeWebRTC() = session {
        host.tamperOffer = true
        connect("correct")
        error(FailureCode.OFFER_TAMPERED)
        assertTrue(host.peers.isEmpty())
        eq(listOf("Hello", "Auth"), host.types)
    }

    @Test fun abortsOnAnOfferWithoutMac() = session {
        host.rewrite = { if (it is PeerFromHost.Offer) it.copy(mac = "") else it }
        connect("correct")
        error(FailureCode.OFFER_TAMPERED)
    }

    @Test fun ignoresSdpAndIceBeforeAuthentication() = session {
        connect()
        phase(Phase.AUTH)
        host.offer("v=0 early")
        host.relay(PeerFromHost.Ice(IceCandidate("early", "0", 0)))
        host.relay(PeerFromHost.AuthOk("", Permissions.ALL))
        host.relay(PeerFromHost.AuthCode(DeskCrypto.randomToken(), false))
        run(30)
        assertTrue(host.peers.isEmpty() && s.phase == Phase.AUTH)
    }

    @Test fun queuesIceUntilTheRemoteDescriptionIsSet() = session {
        // The candidate overtakes the offer.
        host.rewrite = {
            if (it is PeerFromHost.Offer) host.relay(PeerFromHost.Ice(IceCandidate("one", "0", 0)))
            it
        }
        connect("correct")
        phase(Phase.STARTING)
        host.relay(PeerFromHost.Ice(IceCandidate("two", "0", 0)))
        host.relay(PeerFromHost.Ice(null))
        val pc = peer()
        until("candidates") { pc.log.size == 4 }
        eq(listOf("remote v=0\r\noffer", "ice one", "ice two", "ice end"), pc.log.toList())
    }

    @Test fun aFailingPeerEndsTheAttempt() = session {
        host.refusePeer = true
        connect("correct")
        error(FailureCode.WEBRTC_FAILED)
        assertTrue(host.peers.single().closed)
    }

    @Test fun promptSessionsAreUnverifiedAndSoAreTheirTokens() = session {
        val token = DeskCrypto.randomToken()
        host.tokens = listOf(token)
        connect()
        phase(Phase.AUTH)
        c.requestAccept()
        val pc = peer()
        assertTrue(Phase.PENDING in phases)
        pc.open()
        pc.control.deliver(ControlFromHost.Token(token, null, false))
        assertFalse(s.verified)
        connect()
        peer(2).open()
        assertTrue(s.phase == Phase.CONNECTED && !s.verified)
    }

    @Test fun neverFallsBackToAPrompt() = session {
        host.methods = listOf(AuthMethod.PROMPT)
        connect("correct")
        error(FailureCode.AUTH_METHOD_DISABLED)
        eq(listOf("Hello"), host.types)
    }

    @Test fun reportsALockoutWithItsEnd() = session {
        host.failWith = AuthFailReason.LOCKED to 90_000.0
        connect("x")
        error(FailureCode.AUTH_LOCKED)
        assertTrue(s.lockedUntil - clock.now > 85_000 && s.phase == Phase.AUTH)
    }

    @Test fun blocksPromptsAfterADenial() = session {
        host.failWith = AuthFailReason.DENIED to 30_000.0
        connect()
        phase(Phase.AUTH)
        c.requestAccept()
        error(FailureCode.AUTH_DENIED)
        assertTrue(s.promptBlockedUntil > clock.now)
    }

    @Test fun keepsAnUnusedPasswordForARetry() = session {
        host.refuse = SignalErrorCode.HOST_OFFLINE
        connect("correct")
        phase(Phase.ENDED)
        eq("找不到這台電腦", s.error!!.title)
        host.refuse = null
        c.retryNow()
        peer()
    }

    @Test fun timesOutAtEveryStage() = session {
        host.unreachable = true
        connect()
        run()
        eq(FailureCode.SERVER_UNREACHABLE, s.error)
        // A host that says nothing.
        host.unreachable = false
        host.rewrite = { PeerFromHost.AuthPending }
        connect()
        run()
        eq(Phase.CONNECTING, s.phase)
        run(10_100)
        eq(FailureCode.NO_RESPONSE, s.error)
        eq(SessionEndReason.TIMEOUT, host.ended.last())
    }

    @Test fun typingSlowlyIsNoError() = session {
        connect()
        phase(Phase.AUTH)
        run(120_000)
        host.emit(FromServer.SessionEnd("other", SessionEndReason.TIMEOUT))
        host.dropSocket()
        assertTrue(s.phase == Phase.AUTH && s.error == null)
        c.submitPassword("correct", trust = false)
        peer()
        eq(2, host.connects)
    }

    @Test fun aNewConnectOverridesAPendingLogin() = session {
        val gate = CompletableDeferred<Unit>()
        c.derive = { p, salt, _ ->
            gate.await()
            FakeHost.derive(p, salt)
        }
        connect("correct")
        phase(Phase.VERIFYING)
        c.disconnect()
        gate.complete(Unit)
        run()
        eq(listOf("Hello"), host.types)
        eq(Phase.IDLE, s.phase)
    }
}

class CodeTest {
    @Test fun asksForTheCodeAfterTheHostHasProvedItself() = session {
        host.code = "123456"
        connect("correct")
        phase(Phase.CODE)
        assertTrue(s.error == null && host.peers.isEmpty())
        c.submitCode("000000")
        error(FailureCode.WRONG_CODE)
        eq(Phase.CODE, s.phase)
        c.submitCode(" 123 456 ")
        peer().open()
        assertTrue(s.phase == Phase.CONNECTED && s.verified && s.error == null)
        eq(listOf("Hello", "Auth", "Code", "Code"), host.types.take(4))
        assertFalse(host.received.any { "123456" in it.encode() })
        eq(1, host.connects)
    }

    @Test fun recoveryCodesMayBeTypedAnyWay() = session {
        host.code = "ABCD-EFGH"
        connect("correct")
        phase(Phase.CODE)
        c.submitCode("abcdefgh")
        peer()
    }

    @Test fun anImpostorGetsNoCode() = session {
        host.code = "123456"
        host.rewrite = { if (it is PeerFromHost.AuthCode) it.copy(mac = DeskCrypto.randomToken()) else it }
        connect("correct")
        error(FailureCode.HOST_UNVERIFIED)
        assertFalse(Phase.CODE in phases)
    }

    @Test fun startsOverWhenTheHostStopsWaiting() = session {
        host.code = "123456"
        connect("correct")
        phase(Phase.CODE)
        run(60_000)
        eq(Phase.CODE, s.phase)
        host.dropSocket()
        assertTrue(s.phase == Phase.AUTH && s.error == FailureCode.AUTH_TIMEOUT)
        c.submitCode("123456")
        assertTrue(s.phase == Phase.AUTH && s.error == FailureCode.AUTH_TIMEOUT)
    }

    @Test fun aLockoutWhileEnteringCodes() = session {
        host.code = "123456"
        connect("correct")
        phase(Phase.CODE)
        host.rewrite = { if (it is PeerFromHost.AuthCode) PeerFromHost.AuthFail(AuthFailReason.LOCKED, 60_000.0) else it }
        c.submitCode("1")
        error(FailureCode.AUTH_LOCKED)
        eq(Phase.AUTH, s.phase)
    }
}

class ReconnectTest {
    private val token = DeskCrypto.randomToken()

    @Test fun reconnectsWithTheResumeToken() = session {
        val pc = connected(token)
        assertFalse(token in saved)
        pc.onState!!(PeerState.FAILED)
        assertTrue(s.phase == Phase.RECONNECTING && pc.closed)
        peer(2).open()
        assertTrue(s.phase == Phase.CONNECTED && s.verified)
        c.disconnect()
        assertFalse(store.remembers(host.id))
    }

    @Test fun refusedTokenGoesBackToThePasswordForm() = session {
        val pc = connected()
        pc.control.deliver(ControlFromHost.Token(DeskCrypto.randomToken(), null, false))
        pc.control.onClose!!()
        error(FailureCode.TOKEN_REJECTED)
        assertTrue(s.phase == Phase.AUTH && !store.remembers(host.id))
    }

    @Test fun keepsTheTokenWhenTheHostIsLocked() = session {
        val pc = connected(token)
        host.failWith = AuthFailReason.LOCKED to 60_000.0
        pc.control.onClose!!()
        error(FailureCode.AUTH_LOCKED)
        host.failWith = null
        c.retry()
        peer(2).open()
        assertTrue(s.phase == Phase.CONNECTED && s.verified)
    }

    @Test fun survivesLosingOnlyTheSignaling() = session {
        connected()
        host.emit(FromServer.Error(SignalErrorCode.RATE_LIMITED))
        run()
        host.dropSocket()
        eq(Phase.CONNECTED, s.phase)
    }

    @Test fun hostLeftDoesNotEndARunningSessionButADecisionDoes() = session {
        connected()
        host.emit(FromServer.SessionEnd("x", SessionEndReason.CLOSED_BY_HOST))
        run()
        eq(Phase.CONNECTED, s.phase)
        host.emit(FromServer.SessionEnd(host.sessionId, SessionEndReason.HOST_LEFT))
        run()
        eq(Phase.CONNECTED, s.phase)
    }

    @Test fun doesNotReconnectAfterThePCEndedTheSession() = session {
        val pc = connected(token)
        pc.control.deliver(ControlFromHost.Bye(ByeReason.CLOSED_BY_HOST))
        assertTrue(s.phase == Phase.ENDED && s.error == FailureCode.BYE_CLOSED_BY_HOST)
        assertFalse(store.remembers(host.id))
        run(60_000)
        eq(1, host.connects)
    }

    @Test fun movesToTheDesktopAtOnceWhenSomeoneSignsIn() = session {
        val pc = connected(token)
        pc.control.deliver(ControlFromHost.Bye(ByeReason.HANDOFF))
        assertTrue(s.phase == Phase.RECONNECTING && s.handoff)
        run(5)
        eq(2, host.connects)
        peer(2).open()
        assertTrue(s.phase == Phase.CONNECTED && !s.handoff)
    }

    @Test fun storesNothingForGoodWithoutTrust() = session {
        val pc = connected(token)
        assertFalse(ControlFromClient.Trust in pc.control.control)
        pc.control.deliver(ControlFromHost.Token(token, null, true))
        assertNull(secure.map["pd.trusted"])
    }

    @Test fun storesAPersistentTokenWhenTrusted() = session {
        val pc = connected(token, trust = true)
        assertTrue(ControlFromClient.Trust in pc.control.control)
        pc.control.deliver(ControlFromHost.Token(token, null, true))
        eq("已信任此裝置", toast)
        c.disconnect()
        assertTrue(token in secure.text && token !in defaults.text)
        connect()
        peer(2)
        c.disconnect()
        store.removeHost(host.id)
        assertTrue(token !in saved && store.hosts.value.isEmpty())
    }

    @Test fun releasesOnBackgroundAndStopsInputWithThePermission() = session {
        val pc = connected()
        c.input.button(MouseButton.LEFT, true)
        c.didEnterBackground()
        eq(listOf(InputMessage.Button(MouseButton.LEFT, false), InputMessage.Release), pc.input.input.takeLast(2))
        val n = pc.input.texts.size
        pc.control.deliver(ControlFromHost.PermissionsChanged(Permissions.ALL.copy(input = false)))
        c.input.click(MouseButton.LEFT)
        c.input.text("x")
        eq(n, pc.input.texts.size)
    }

    @Test fun releasesAndSaysByeOnDisconnect() = session {
        val pc = connected()
        c.input.key("ShiftLeft", true)
        c.disconnect()
        eq(listOf(InputMessage.Key("ShiftLeft", false), InputMessage.Release), pc.input.input.takeLast(2))
        assertTrue(pc.control.control.last() == ControlFromClient.Bye && !pc.closed)
        run(250)
        assertTrue(pc.closed && pc.onState == null)
        eq(listOf(SessionEndReason.CLIENT_LEFT), host.ended)
        assertFalse(c.input.holding || c.input.enabled)
    }

    @Test fun reconnectsWhenTheLinkDiedInTheBackground() = session {
        val pc = connected(token)
        c.didEnterBackground()
        pc.onState!!(PeerState.DISCONNECTED)
        assertTrue(s.unstable)
        c.willEnterForeground()
        eq(Phase.RECONNECTING, s.phase)
        peer(2).open()
        assertTrue(s.phase == Phase.CONNECTED && !s.unstable)
    }

    @Test fun probesASilentLinkOnReturn() = session {
        val pc = connected(token)
        c.willEnterForeground()
        val ping = pc.control.control.last() as ControlFromClient.Ping
        run(30)
        pc.control.deliver(ControlFromHost.Pong(ping.id))
        eq(30.0, s.rttMs)
        run(2500)
        eq(Phase.CONNECTED, s.phase)
        c.willEnterForeground()
        run(2600)
        eq(Phase.RECONNECTING, s.phase)
    }

    /** Whenever the user comes back within the three seconds between two pings, and however slow the answers are. */
    @Test fun aLinkThatAnswersSurvivesTheReturn() = session {
        val pc = connected(token)
        fun ping() = pc.control.control.filterIsInstance<ControlFromClient.Ping>().last()
        for (moment in 0..30) {
            c.didEnterBackground()
            c.willEnterForeground()
            val end = clock.uptime + 3100
            var asked = ping()
            var at = clock.uptime
            while (clock.uptime < end) {
                run(50)
                if (clock.uptime - at >= 400) pc.control.deliver(ControlFromHost.Pong(asked.id))
                if (ping() != asked) {
                    asked = ping()
                    at = clock.uptime
                }
            }
            eq(Phase.CONNECTED, s.phase)
        }
    }

    @Test fun givesUpOnThreeUnansweredPings() = session {
        connected()
        run(8900)
        eq(Phase.CONNECTED, s.phase)
        run(500)
        assertTrue(s.phase != Phase.CONNECTED)
    }

    @Test fun anUnstableLinkRecoversOrIsReplaced() = session {
        val pc = connected()
        pc.onState!!(PeerState.DISCONNECTED)
        run(3000)
        pc.onState!!(PeerState.CONNECTED)
        assertFalse(s.unstable)
        pc.onState!!(PeerState.DISCONNECTED)
        run(6100)
        assertTrue(s.phase != Phase.CONNECTED)
    }

    @Test fun staysBelowTheServerLimit() = session {
        val pc = connected(token)
        host.refuse = SignalErrorCode.HOST_OFFLINE
        val before = host.connects
        pc.control.onClose!!()
        repeat(60) {
            c.willEnterForeground() // the most eager case: the user keeps switching back
            run(1000)
        }
        assertTrue("${host.connects - before}", host.connects - before in 4..10)
        eq(Phase.RECONNECTING, s.phase)
    }

    @Test fun givesUpAfterTenMinutes() = session {
        val pc = connected(token)
        host.refuse = SignalErrorCode.RATE_LIMITED
        pc.control.onClose!!()
        run(630_000)
        assertTrue(s.phase == Phase.ENDED && s.error == FailureCode.CONNECTION_LOST)
        val n = host.connects
        run(120_000)
        assertTrue(host.connects == n && n < 60)
    }

    @Test fun restoresChoicesAfterADrop() = session {
        val second = DisplayInfo("b", "2", 800, 600, false)
        val pc = connected(token)
        c.setQuality(QualityPreset.SHARP)
        c.setDisplay("b")
        c.setAudio(true)
        assertTrue(pc.audio && s.audio && s.quality == QualityPreset.SHARP)
        pc.onState!!(PeerState.FAILED)
        val next = peer(2)
        assertFalse(next.audio)
        next.open(displays = listOf(FakePeer.DISPLAY, second))
        val want = listOf(ControlFromClient.SetAudio(true), ControlFromClient.SetQuality(QualityPreset.SHARP), ControlFromClient.SetDisplay("b"))
        assertTrue(next.control.control.containsAll(want))
        assertTrue(next.audio && s.audio)
        next.control.deliver(ControlFromHost.PermissionsChanged(Permissions.ALL.copy(audio = false)))
        assertFalse(next.audio || s.audio)
    }
}

class ControlTest {
    private val all = Feature.entries.toSet()

    @Test fun chatClipboardAndToasts() = session {
        val pc = connected()
        pc.control.deliver(ControlFromHost.Chat("你好", 5.0))
        eq(1, s.unread)
        eq("書房電腦：你好", toast)
        c.setChatOpen(true)
        eq(0, s.unread)
        assertTrue(c.sendChat("  " + "字".repeat(3000)))
        assertFalse(c.sendChat(" \n "))
        eq(listOf(false, true), s.chat.map { it.mine })
        eq(2000, s.chat[1].text.length)
        pc.control.deliver(ControlFromHost.Clipboard("秘密"))
        eq("秘密", s.clipboard?.text)
        eq("秘密", s.toasts.last().copy)
        eq(2, s.toasts.size)
        assertTrue(c.sendClipboard("x".repeat(70_000)))
        eq(60_000, (pc.control.control.last() as ControlFromClient.Clipboard).text.length)
        run(6100)
        assertTrue(s.toasts.isEmpty())
        repeat(600) { pc.control.deliver(ControlFromHost.Chat("$it", 0.0)) }
        eq(500, s.chat.size)
    }

    @Test fun notices() = session {
        val pc = connected(trust = true)
        fun notice(code: NoticeCode, detail: String?): String {
            pc.control.deliver(ControlFromHost.Notice(code, detail))
            return toast
        }
        assertTrue(notice(NoticeCode.PERMISSION_DENIED, null).startsWith("無法信任這台裝置"))
        eq("沒有這項權限（PD-702）", notice(NoticeCode.PERMISSION_DENIED, "files"))
        eq("沒有這項權限（PD-702）", notice(NoticeCode.PERMISSION_DENIED, "tunnel"))
        eq("請先解鎖", notice(NoticeCode.PERMISSION_DENIED, "請先解鎖"))
        eq("無法完成（PD-703）", notice(NoticeCode.ACTION_FAILED, null))
    }

    @Test fun cursorUpdatesWithoutRedrawingEverything() = session {
        val pc = connected()
        val before = s
        val seen = ArrayList<RemoteCursor>()
        c.onCursor = { seen += it }
        pc.control.deliver(ControlFromHost.Cursor(0.5, 0.25, true))
        eq(listOf(RemoteCursor(0.5, 0.25, true)), seen.toList())
        assertTrue(s === before && c.cursor == seen[0])
    }

    @Test fun anOldHostGetsNothingNew() = session {
        val pc = connected()
        assertTrue(s.features.isEmpty() && !s.can(Feature.DRAW) { it.draw })
        eq(QualityPreset.BALANCED, s.quality)
        assertTrue(pc.control.control.all { it is ControlFromClient.Ping })
        eq(all, (host.received[0] as PeerFromClient.Hello).features)
    }

    @Test fun choosesAutomaticQualityWhereThereIsOne() = session {
        val pc = connected(token = DeskCrypto.randomToken(), features = all)
        assertTrue(ControlFromClient.SetQuality(QualityPreset.AUTO) in pc.control.control)
        eq(QualityPreset.AUTO, s.quality)
        c.setQuality(QualityPreset.SMOOTH)
        pc.onState!!(PeerState.FAILED)
        val next = peer(2)
        next.open(features = all, quality = QualityPreset.AUTO)
        assertTrue(ControlFromClient.SetQuality(QualityPreset.SMOOTH) in next.control.control)
    }

    @Test fun peopleDeskAndPrivacy() = session {
        val token = DeskCrypto.randomToken()
        val pc = connected(token, features = all)
        val me = Person("me", "Pixel", true, false)
        val other = Person("x", "小美的 iPad", true, false)
        pc.control.deliver(ControlFromHost.People("me", listOf(me)))
        assertTrue(s.toasts.isEmpty())
        pc.control.deliver(ControlFromHost.People("me", listOf(me, other)))
        eq("小美的 iPad 也連上了這台電腦", toast)
        pc.control.deliver(ControlFromHost.People("me", listOf(me.copy(recording = true), other.copy(recording = true))))
        eq("小美的 iPad 開始錄影", toast)
        pc.control.deliver(ControlFromHost.Desk(DeskPlace.LOCK, true))
        eq(DeskState(DeskPlace.LOCK, true), s.desk)
        c.setPrivacy(true)
        eq(ControlFromClient.Privacy(true), pc.control.control.last())
        assertFalse(s.privacy)
        pc.control.deliver(ControlFromHost.Privacy(true))
        assertTrue(s.privacy)
        pc.onState!!(PeerState.FAILED)
        assertTrue(s.people.isEmpty() && s.desk == DeskState())
        peer(2).open(features = all)
        assertFalse(s.privacy)
        eq("黑屏已解除", toast)
    }

    @Test fun aHostileHostCannotBreakTheApp() = session {
        val pc = connected()
        for (v in Fixtures.swift("vectors.json")["samples"].items) {
            val (kind, text) = v.items.take(2).map { it.text }
            when (kind) {
                "controlFromHost" -> if ("bye" !in text) pc.control.onText!!(text)
                "fileFromHost" -> pc.file.onText!!(text)
                "peerFromHost", "fromServer" -> host.socket!!.onText!!(text)
            }
        }
        for (n in listOf(0, 1, 3, 4, 5, 32 * 1024 + 5)) pc.file.onData!!(ByteArray(n))
        repeat(2000) { host.relay(PeerFromHost.Ice(IceCandidate("flood", null, null))) }
        run()
        assertTrue(pc.log.size <= HostConnection.MAX_CANDIDATES + 1)
        eq(Phase.CONNECTED, s.phase)
    }
}

class WakeTest {
    private val wake = WakeInfo(listOf("00:11:22:33:44:55"), listOf("192.168.1.255"), DeskCrypto.randomToken())

    private fun SessionRig.known() {
        store.touchHost(host.id, "書房電腦", server)
        store.setWake(host.id, wake)
    }

    @Test fun remembersHowToWakeAComputer() = session {
        val pc = connected(features = Feature.entries.toSet())
        pc.control.deliver(ControlFromHost.Wake(wake))
        eq(wake, store.host(host.id)?.wake)
        eq(wake, Store(defaults, secure, clock).host(host.id)?.wake)
    }

    @Test fun asksEveryoneAndConnectsWhenItAnswers() = session {
        known()
        host.refuse = SignalErrorCode.HOST_OFFLINE
        c.wake(server, host.id)
        eq(Phase.WAKING, s.phase)
        run(100)
        eq(listOf(wake), nearby.toList())
        eq(listOf(ToServer.ClientWake(1, host.id, wake.key)), host.wakes.toList())
        run(30_000)
        assertTrue(host.connects in 8..11 && s.phase == Phase.WAKING)
        host.refuse = null
        phase2(this)
        assertTrue(s.phase == Phase.AUTH && s.error == null)
        c.submitPassword("correct", trust = false)
        peer().open()
        eq(Phase.CONNECTED, s.phase)
    }

    private fun phase2(r: SessionRig) = r.run(4000)

    @Test fun givesUpAfterAMinuteAndAHalf() = session {
        known()
        host.refuse = SignalErrorCode.HOST_OFFLINE
        host.woken = FromServer.Error(SignalErrorCode.NO_HELPER)
        c.wake(server, host.id)
        run(85_000)
        eq(Phase.WAKING, s.phase)
        run(15_000)
        assertTrue(s.phase == Phase.ENDED && s.error == FailureCode.WAKE_FAILED)
        assertTrue("${host.connects}", host.connects <= 30)
        val n = host.connects
        run(60_000)
        eq(n, host.connects)
    }

    @Test fun canBeCancelled() = session {
        known()
        host.refuse = SignalErrorCode.HOST_OFFLINE
        c.wake(server, host.id)
        run(5000)
        c.disconnect()
        val n = host.connects
        run(20_000)
        assertTrue(host.connects == n && s.phase == Phase.IDLE)
    }

    @Test fun magicPacket() {
        val p = Waker.magicPacket("00:1a:ff:33:44:55")
        eq(102, p.size)
        assertArrayEquals(ByteArray(6) { -1 }, p.copyOf(6))
        for (i in 0 until 16) assertArrayEquals(byteArrayOf(0, 0x1a, -1, 0x33, 0x44, 0x55), p.copyOfRange(6 + 6 * i, 12 + 6 * i))
    }
}

class RecordingTest {
    private class Fake : Recording {
        var stops = 0
        override suspend fun stop() {
            stops++
        }
    }

    private fun SessionRig.platform(): Pair<Fake, () -> Unit> {
        val r = Fake()
        var broke: () -> Unit = {}
        c.platform = object : SessionPlatform {
            override suspend fun record(peer: PeerLink, width: Int, height: Int, sound: Boolean, failed: () -> Unit): Recording {
                eq(1920 to 1080, width to height)
                broke = failed
                return r
            }
            override fun clipArrived(offer: ClipState.Offered) = Unit
            override fun printArrived(offer: Offer, saved: Saved) = Unit
        }
        return r to { broke() }
    }

    @Test fun tellsEveryoneAndStopsWithThePermission() = session {
        val (r) = platform()
        val pc = connected(features = Feature.entries.toSet())
        c.startRecording()
        c.startRecording()
        run()
        assertTrue(s.recordingSince != null)
        eq(1, pc.control.control.count { it == ControlFromClient.Recording(true) })
        pc.control.deliver(ControlFromHost.PermissionsChanged(Permissions.ALL.copy(record = false)))
        run()
        eq(1, r.stops)
        eq(ControlFromClient.Recording(false), pc.control.control.last())
        eq("錄影已停止並存檔", toast)
        c.startRecording()
        assertNull(s.recordingSince)
    }

    @Test fun savesWhenTheLinkIsLostOrTheRecorderBreaks() = session {
        val (r, broke) = platform()
        val pc = connected(DeskCrypto.randomToken(), features = Feature.entries.toSet())
        c.startRecording()
        run()
        broke()
        run()
        assertTrue(r.stops == 1 && s.recordingSince == null)
        c.startRecording()
        run()
        pc.onState!!(PeerState.FAILED)
        run()
        assertTrue(r.stops == 2 && s.recordingSince == null)
    }

    @Test fun stoppedBeforeItBegan() = session {
        val (r) = platform()
        connected(features = Feature.entries.toSet())
        c.startRecording()
        c.stopRecording()
        run()
        assertTrue(r.stops == 1 && s.recordingSince == null)
    }
}

class PenTest {
    @Test fun sendsBatchesAndUndoesAFalseStart() = session {
        val sent = ArrayList<ControlFromClient>()
        val pc = connected(features = Feature.entries.toSet())
        val pen = Pen(PenStyle("#ff0000", 0.004), test.backgroundScope, clock) { sent += it }
        pen.down(0.1, 0.1)
        pen.move(0.1, 0.10001) // nothing new
        pen.move(0.2, 0.2)
        assertTrue(sent.isEmpty() && pen.drawing)
        run(41)
        val first = sent.single() as ControlFromClient.Draw
        eq(listOf(0.1, 0.1, 0.2, 0.2), first.points)
        assertFalse(first.end)
        pen.move(1.5, -1.0)
        pen.up()
        eq(ControlFromClient.Draw(first.id, "#ff0000", 0.004, listOf(1.0, 0.0), true), sent.last())
        eq(1, pen.echo(1000).size)
        run(2000)
        assertTrue(pen.echo(1000).isEmpty())
        sent.clear()
        // Two fingers: nothing has been sent, so there is nothing to undo.
        pen.down(0.5, 0.5)
        pen.cancel()
        assertTrue(sent.isEmpty() && pen.echo(1000).isEmpty())
        pen.down(0.5, 0.5)
        run(50)
        pen.cancel()
        eq(listOf(true, ControlFromClient.DrawUndo), listOf((sent[1] as ControlFromClient.Draw).end, sent[2]))
        sent.clear()
        pen.down(0.0, 0.0)
        for (i in 1..200) pen.move(i / 200.0, 0.0)
        eq(400, (sent.single() as ControlFromClient.Draw).points.size)
        pen.clear()
        eq(ControlFromClient.DrawClear, sent.last())
        c.makePen(pen.style).undo()
        eq(ControlFromClient.DrawUndo, pc.control.control.last())
        for (m in sent) assertTrue(ControlFromClient.parse(m.encode()) == m)
    }
}

class LanTest {
    private val lan = LanInfo(listOf("10.0.0.5", "192.168.7.9"), 8471, DeskCrypto.randomToken())
    private val door = "ws://192.168.7.9:8471/ws"

    private fun SessionRig.known() {
        store.touchHost(host.id, "書房電腦", server)
        store.setLan(host.id, lan)
        host.doorKey = lan.key
    }

    @Test fun learnsTheWayAndTakesItTheNextTime() = session {
        host.doorKey = lan.key
        val pc = connected(features = Feature.entries.toSet())
        pc.control.deliver(ControlFromHost.Lan(lan))
        eq(lan, Store(defaults, secure, clock).lan(host.id))
        c.disconnect()
        run(300)
        connect("correct")
        peer(2)
        eq(listOf(server.webSocketUrl, door), host.urls.toList())
        // It went with the computer.
        c.disconnect()
        store.removeHost(host.id)
        assertNull(store.lan(host.id))
    }

    @Test fun saysNothingToAnotherComputerThere() = session {
        known()
        host.doorKey = DeskCrypto.randomToken()
        connect()
        phase(Phase.AUTH)
        eq(listOf(door, server.webSocketUrl), host.urls.toList())
        eq(1, host.connects)
        // And leaves it alone for a while.
        connect()
        phase(Phase.AUTH)
        eq(listOf(door, server.webSocketUrl, server.webSocketUrl), host.urls.toList())
        run(5 * 60_000)
        connect()
        run(5)
        eq(door, host.urls[3])
    }

    @Test fun takesTheServerWhenNothingAnswersOrOutside() = session {
        known()
        host.doorKey = null
        connect()
        run(700)
        eq(listOf(door), host.urls.toList())
        run(200)
        eq(Phase.AUTH, s.phase)
        c.disconnect()
        run(5 * 60_000)
        own = listOf(OwnNetwork("192.168.8.20", 24))
        host.urls.clear()
        connect()
        phase(Phase.AUTH)
        eq(listOf(server.webSocketUrl), host.urls.toList())
    }

    @Test fun knowsItsOwnNetworks() {
        val home = OwnNetwork("192.168.1.20", 23)
        assertTrue(home.reaches("192.168.0.9") && home.reaches("192.168.1.1"))
        assertTrue(listOf("192.168.2.9", "192.168.1.20", "10.0.0.1").none(home::reaches))
        assertTrue(!OwnNetwork("10.1.2.3", 32).reaches("10.1.2.4") && OwnNetwork("200.1.2.3", 8).reaches("200.9.9.9"))
    }
}
