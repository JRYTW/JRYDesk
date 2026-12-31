package app.jrydesk.core

import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull

class PadsTest {
    @Test fun `what is stored comes back`() {
        val set = Pads.starter(1, "動作遊戲")
        val book = PadBook().save(set).use("123456789", 1)
        assertEquals(book, Pads.read(Json.parse(Pads.write(book).stringify())))
        assertEquals(set, book.usedWith("123456789"))
        assertNull(book.use("123456789", null).usedWith("123456789"))
        assertEquals(PadBook(), book.drop(1))
        assertEquals(11, Pads.nextId(set.pads))
    }

    @Test fun `nonsense does not`() {
        assertEquals(PadBook(), Pads.read(null))
        val read = Pads.read(Json.parse("""{"sets":[{"id":2,"name":"a","pads":[{"id":1,"kind":"x"},{"id":3,"kind":"stick","x":9,"size":1,"codes":["KeyW"]}]},{"id":0}],"used":{"a":9}}"""))
        assertEquals(PadBook(listOf(PadSet(2, "a", 0.6, listOf(Pad(3, PadKind.STICK, 0.5, 0.5))))), read)
    }

    @Test fun `a stick has eight directions`() {
        assertEquals(listOf(true, false, false, false), Pads.stick(0.0, -1.0))
        assertEquals(listOf(false, false, true, true), Pads.stick(0.7, 0.7))
        assertEquals(listOf(false, false, false, false), Pads.stick(0.1, 0.1))
        assertEquals("Num 5", Pads.name("Numpad5"))
        assertEquals("W", Pads.name("KeyW"))
    }
}
