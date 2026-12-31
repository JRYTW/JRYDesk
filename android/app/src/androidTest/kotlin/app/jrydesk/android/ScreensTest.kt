package app.jrydesk.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.view.ViewGroup
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.core.net.toUri
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import app.jrydesk.android.home.ConnectForm
import app.jrydesk.android.home.ConnectScreen
import app.jrydesk.android.home.HomeScreen
import app.jrydesk.android.home.Offer
import app.jrydesk.android.host.HostPage
import app.jrydesk.android.host.KnockCard
import app.jrydesk.android.panel.PanelPage
import app.jrydesk.android.panel.PanelSheet
import app.jrydesk.android.panel.Pickers
import app.jrydesk.android.system.PlainStore
import app.jrydesk.android.ui.DeskTheme
import app.jrydesk.core.FailureCode
import app.jrydesk.core.Feature
import app.jrydesk.core.Language
import app.jrydesk.core.LookPalette
import app.jrydesk.core.Permissions
import app.jrydesk.core.Phase
import app.jrydesk.core.Plan
import app.jrydesk.core.ServerAddress
import app.jrydesk.core.SessionLevel
import app.jrydesk.core.SessionState
import app.jrydesk.core.Theme
import app.jrydesk.core.host.Knock
import app.jrydesk.core.host.Way
import app.jrydesk.core.t
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** Account, presence and looks, with a make-believe server on the phone. Leaves pictures in the folder of the app. */
@RunWith(AndroidJUnit4::class)
class ScreensTest {
    private val context: Context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val live = Live(Bridge("http://127.0.0.1:1"))
    private val desk = Desk()
    private val activity: Activity get() = (context.applicationContext as App).activity!!
    private val account get() = live.model.account.state.value

    @Before
    fun begin() {
        live.launch()
        live.main {
            live.session.disconnect()
            live.model.setServer(ServerAddress.parse(desk.address))
            live.model.store.setPrefs { copy(welcomed = false) }
        }
        untilTrue("the account of the server") { account.info != null }
    }

    @After
    fun end() {
        live.main { live.model.setServer(null) }
        desk.close()
    }

    private fun picture(name: String) {
        Thread.sleep(700)
        live.evidence("screen-$name")
    }

    /** Down to it, in the sheet that is open. */
    private fun scrollTo(tag: String) {
        repeat(8) {
            if (live.see(tag, 300) != null) return
            live.find(By.res("sheet"))!!.scroll(Direction.DOWN, 0.6f)
        }
        assertNotNull(tag, live.see(tag))
    }

    private fun over(content: @Composable () -> Unit) = live.main {
        ComposeView(activity).also { view ->
            view.setContent {
                val prefs by live.model.store.prefs.collectAsState()
                DeskTheme(prefs.look) { Box(Modifier.semantics { testTagsAsResourceId = true }) { content() } }
            }
            activity.addContentView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
    }

    private fun gone(view: ComposeView) = live.main { (view.parent as ViewGroup).removeView(view) }

    private fun comeBack(link: String) = activity.startActivity(Intent(Intent.ACTION_VIEW, link.toUri()).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

    @Test
    fun signsInAndOut() {
        assertTrue(live.hasText("未登入"))
        picture("home-signed-out")
        live.tap("account")
        assertNotNull(live.see("sign-in"))
        picture("account-signed-out")
        live.tap("sheet-close")
        // A link that nobody asked for changes nothing.
        comeBack("jrydesk://signin?code=${"k".repeat(43)}&state=${"s".repeat(22)}")
        Thread.sleep(800)
        assertFalse("POST /token" in desk.asked)
        val url = live.main { live.model.account.beginSignIn()!! }
        assertTrue(url, url.startsWith("${desk.address}/api/account/start?redirect=app&challenge="))
        val link = desk.browser(url)
        comeBack(link.dropLast(1) + if (link.last() == 'A') 'B' else 'A')
        Thread.sleep(800)
        assertFalse("another state" , "POST /token" in desk.asked)
        comeBack(link)
        untilTrue("signed in") { account.me?.account?.name == "王小明" }
        assertNotNull(live.see("account-page"))
        assertFalse(live.hasText("Pro 包含"))
        picture("account")
        scrollTo("licence")
        live.see("licence")!!.text = "ABCDE-FGHJK-MNPQR-SWXY2"
        live.tap("licence-go")
        assertTrue(live.hasText("PD-921"))
        picture("licence-wrong")
        live.see("licence")!!.text = "abcde fghjk mnpqr swxyz"
        live.tap("licence-go")
        untilTrue("the licence") { account.me?.plan == Plan.PAID }
        assertNotNull(live.see("unlock"))
        Thread.sleep(5000)
        picture("unlock")
        live.tap("unlock-done")
        assertTrue(live.hasText("…WXYZ"))
        picture("licence")
        scrollTo("account-delete")
        live.tapText("登出 iPad")
        picture("ask")
        live.tap("ask-yes")
        untilTrue("one device less") { account.devices?.size == 2 }
        // Three steps: known, proven, typed.
        live.tap("account-delete")
        scrollTo("erase-confirm")
        live.tap("erase-known")
        picture("erase")
        comeBack(desk.browser(live.main { live.model.account.beginSignIn(again = true)!! }))
        scrollTo("erase-mail")
        live.see("erase-mail")!!.text = "Ming@example.com"
        scrollTo("account-delete-go")
        picture("erase-last")
        live.tap("account-delete-go")
        untilTrue("only the licence is left") { account.me.let { it != null && it.account == null && it.plan == Plan.PAID } }
        live.tap("licence-remove")
        live.tap("licence-remove")
        untilTrue("nothing left") { account.me == null }
        live.tap("sheet-close")
        assertTrue(live.hasText("未登入"))
        // The same answer again is worth nothing.
        desk.asked.clear()
        comeBack(link)
        Thread.sleep(800)
        assertFalse("POST /token" in desk.asked)
    }

    @Test
    fun choosesWhatSomebodyMay() {
        val answers = ArrayList<Pair<Boolean, SessionLevel?>>()
        val view = over { KnockCard(Knock("a", "客廳電腦"), SessionLevel.FULL, true) { allow, _, level -> answers += allow to level } }
        try {
            picture("knock")
            live.tap("knock-level-view")
            assertTrue(live.hasText("只能看見畫面"))
            live.tap("knock-yes")
            assertEquals(listOf(true to SessionLevel.VIEW), answers.toList())
            live.main { live.model.store.setPrefs { copy(look = look.copy(size = 150, theme = Theme.DARK)) } }
            picture("knock-150-dark")
        } finally {
            gone(view)
            live.main { live.model.store.setPrefs { copy(look = look.copy(size = 100, theme = Theme.SYSTEM)) } }
        }
        val page = over { HostPage(live.model, {}, {}) }
        live.main { live.model.host.setLevel(Way.PROMPT, SessionLevel.FULL) }
        scrollTo("level-prompt-standard")
        live.tap("level-prompt-standard")
        assertEquals(SessionLevel.STANDARD, live.model.host.state.value.levels[Way.PROMPT])
        picture("host-levels")
        live.tap("level-prompt-full")
        gone(page)
    }

    @Test
    fun showsWhoIsOnline() {
        val plain = PlainStore(context)
        val before = plain["pd.hosts"]
        val key = "q".repeat(43)
        fun host(id: String, name: String, presence: Boolean, favorite: Boolean = false) =
            """{"id":"$id","name":"$name","alias":null,"favorite":$favorite,"lastAt":${System.currentTimeMillis() - 7_200_000}${if (presence) ""","presence":"$key"""" else ""}}"""
        plain["pd.hosts"] = "[${host("100000001", "書房電腦", true, true)},${host("100000002", "工作室筆電", true)},${host("100000003", "客廳媒體主機", false)}]"
        desk.online = setOf("100000001")
        val model = live.main { AppModel(context.applicationContext as App) }
        val view = over { HomeScreen(model, ConnectForm()) {} }
        try {
            assertTrue(live.hasText("上線"))
            assertTrue(live.hasText("離線"))
            assertEquals(mapOf("100000001" to true, "100000002" to false), model.presence.state.value)
            picture("home")
            live.main { live.model.store.setPrefs { copy(look = look.copy(size = 150)) } }
            picture("home-150")
            live.main { live.model.store.setPrefs { copy(look = look.copy(size = 100, theme = Theme.DARK, contrast = true)) } }
            picture("home-dark-contrast")
        } finally {
            gone(view)
            plain["pd.hosts"] = before
            live.main { live.model.store.setPrefs { copy(look = look.copy(theme = Theme.SYSTEM, contrast = false)) } }
        }
    }

    @Test
    fun changesTheLookAtOnce() {
        fun look() = live.model.store.prefs.value.look
        live.tap("settings")
        picture("settings")
        live.tap("look")
        for (p in LookPalette.entries) {
            live.tap("palette-${p.wire}")
            assertEquals(p, look().palette)
            if (p != LookPalette.EMBER) picture("look-${p.wire}")
        }
        live.tap("palette-ember")
        live.tap("theme-dark")
        picture("look-dark")
        live.tap("size-more")
        live.tap("size-more")
        live.tap("size-more")
        assertEquals(150, look().size)
        picture("look-150")
        repeat(3) { live.tap("size-less") }
        live.tap("theme-light")
        scrollTo("contrast")
        live.tap("contrast")
        assertTrue(look().contrast)
        picture("look-contrast")
        live.tap("contrast")
        scrollTo("language-en")
        live.tap("language-en")
        assertEquals("en", look().language)
        assertEquals(Language.EN, Words.language)
        live.tap("language-zh-Hant")
        live.device.pressBack()
        assertTrue(live.hasText("設定"))
        scrollTo("version")
        picture("settings-end")
        live.tap("sheet-close")
    }

    @Test
    fun saysThatTheTimeIsOver() {
        val state = SessionState(phase = Phase.ENDED, hostId = "123456789", hostName = "書房電腦", error = FailureCode.BYE_TIME_LIMIT)
        val view = over { ConnectScreen(live.model, state) }
        try {
            assertTrue(live.hasText("免費版一次連線 10 分鐘"))
            assertTrue(live.hasText("PD-311"))
            assertNotNull(live.see("retry"))
            picture("time-over")
            live.tap("enter-licence")
            assertNotNull(live.see("licence"))
            live.tap("sheet-close")
        } finally {
            gone(view)
        }
    }

    @Test
    fun showsTheConnectionWithoutAWarning() {
        val state = SessionState(
            phase = Phase.CONNECTED, hostId = "123456789", hostName = "書房電腦", verified = false, limitUntil = System.currentTimeMillis() + 20 * 60_000,
            features = Feature.entries.toSet(), permissions = Permissions(input = true, clipboard = true, files = true, audio = true, system = true),
        )
        for (page in listOf(PanelPage.MAIN, PanelPage.STATS, PanelPage.ACTIONS)) {
            val view = over { PanelSheet(live.model, state, page, Pickers({}, {}), {}, {}, {}, {}, {}, {}) }
            try {
                assertNotNull(live.see("sheet"))
                assertFalse(live.hasText("未經密碼驗證", 500))
                if (page == PanelPage.STATS) for (text in listOf("登入方式", "手動接受", "剩餘時間")) assertTrue(text, live.hasText(text))
                picture("panel-${page.name.lowercase()}")
            } finally {
                gone(view)
            }
        }
    }

    @Test
    fun offersAnUpdateOnce() {
        live.main { live.model.store.setPrefs { copy(updateOffered = "") } }
        fun offered(version: String): Boolean {
            val view = over { Offer(live.model, version) {} }
            return try { live.see("update-slip", 1500) != null } finally { gone(view) }
        }
        assertTrue(offered("99.0.0"))
        assertFalse(offered("99.0.0"))
        assertTrue(offered("99.0.1"))
    }
}
