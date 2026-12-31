package app.jrydesk.core

import app.jrydesk.core.FocusStep.Box
import org.junit.Assert.assertNull
import org.junit.Test

class FocusStepTest {
    // Two rows of three, as on the first page of a television.
    private val grid = (0..1).flatMap { r -> (0..2).map { c -> Box(c * 110, r * 80, c * 110 + 100, r * 80 + 70) } }

    @Test fun goesToTheNeighbour() {
        eq(1, FocusStep.pick(grid[0], grid, NavKey.RIGHT))
        eq(3, FocusStep.pick(grid[0], grid, NavKey.DOWN))
        eq(4, FocusStep.pick(grid[5], grid, NavKey.LEFT))
        eq(2, FocusStep.pick(grid[5], grid, NavKey.UP))
        assertNull(FocusStep.pick(grid[0], grid, NavKey.UP))
        assertNull(FocusStep.pick(grid[2], grid, NavKey.RIGHT))
    }

    @Test fun prefersWhatLiesInTheWayAndSkipsWhatIsAround() {
        val from = Box(100, 100, 200, 150)
        // A little nearer, but far beside it.
        eq(1, FocusStep.pick(from, listOf(Box(600, 160, 700, 200), Box(90, 220, 190, 260)), NavKey.DOWN))
        assertNull(FocusStep.pick(from, listOf(Box(0, 0, 900, 900), from), NavKey.DOWN))
    }
}
