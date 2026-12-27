package app.jrydesk.core

import java.io.File
import org.junit.Assert.assertEquals

/** Written by the TypeScript implementation: by ios/JRYDeskCore/scripts and by packages/protocol/vectors. */
object Fixtures {
    fun swift(name: String) = read(File(System.getProperty("jrydesk.swift"), name))
    fun vectors(name: String) = read(File(System.getProperty("jrydesk.vectors"), name))

    private fun read(file: File) = Json.parse(file.readText()) as? Json.Obj ?: error("${file.name} is no JSON object")
}

val Json?.items: List<Json> get() = (this as? Json.Arr)?.items ?: error("not a list: $this")
val Json?.objects: List<Json.Obj> get() = items.map { it as Json.Obj }
val Json?.text: String get() = (this as? Json.Str)?.value ?: error("not a text: $this")
val Json?.number: Double get() = (this as? Json.Num)?.value ?: error("not a number: $this")

fun <T> eq(want: T, got: T, message: String? = null) = assertEquals(message, want, got)

class SplitMix(private var state: ULong) {
    fun next(): ULong {
        state += 0x9E3779B97F4A7C15u
        var z = state
        z = (z xor (z shr 30)) * 0xBF58476D1CE4E5B9u
        z = (z xor (z shr 27)) * 0x94D049BB133111EBu
        return z xor (z shr 31)
    }

    fun next(n: Int): Int = (next() % n.toULong()).toInt()
}
