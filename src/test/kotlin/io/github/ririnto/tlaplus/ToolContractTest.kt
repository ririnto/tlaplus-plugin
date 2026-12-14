package io.github.ririnto.tlaplus

import io.kotest.assertions.throwables.shouldThrow
import io.kotest.core.spec.style.FunSpec
import io.kotest.engine.concurrency.TestExecutionMode
import io.kotest.engine.spec.tempdir
import io.kotest.matchers.collections.shouldBeEmpty
import io.kotest.matchers.shouldBe
import java.io.IOException
import java.nio.file.Files
import kotlin.io.path.Path

class ToolContractTest : FunSpec({
    testExecutionMode = TestExecutionMode.LimitedConcurrency(2)
    val file = Path("a model", "Model.tla").toAbsolutePath().toString()
    val input = mapOf("fileName" to file)

    test("only explore accepts a positive depth within TLC's integer range") {
        Tool.EXPLORE.input(input + ("behaviorLength" to 7.0)).depth shouldBe 7L
        Tool.EXPLORE.input(input + ("behaviorLength" to 2_147_483_647)).depth shouldBe 2_147_483_647L
        Tool.SMOKE.input(input + ("behaviorLength" to 7)).depth shouldBe 100L
        Tool.EXPLORE.input(input).depth shouldBe 100L
        shouldThrow<IllegalArgumentException> {
            Tool.EXPLORE.input(input + ("behaviorLength" to 2_147_483_648L))
        }.message shouldBe "MCP error -32602: Input validation error: Invalid arguments for tool tlaplus_mcp_tlc_explore: " +
            "Too big: expected int to be <=2147483647 at behaviorLength"
        shouldThrow<IllegalArgumentException> {
            Tool.EXPLORE.input(input + ("behaviorLength" to 0))
        }.message shouldBe "MCP error -32602: Input validation error: Invalid arguments for tool tlaplus_mcp_tlc_explore: " +
            "Too small: expected number to be >0 at behaviorLength"
    }

    test("validation preserves the errors for missing, relative and invalid inputs") {
        shouldThrow<IllegalArgumentException> {
            Tool.SANY.input(emptyMap())
        }.message shouldBe "MCP error -32602: Input validation error: Invalid arguments for tool tlaplus_mcp_sany_parse: " +
            "Invalid input: expected string, received undefined at fileName"
        shouldThrow<IllegalArgumentException> {
            Tool.CHECK.input(mapOf("fileName" to "Counter.tla", "extraOpts" to listOf(0, false)))
        }.message shouldBe "MCP error -32602: Input validation error: Invalid arguments for tool tlaplus_mcp_tlc_check: " +
            "Must be an absolute path at fileName\nInvalid input: expected string, received number at extraOpts[0]\n" +
            "Invalid input: expected string, received boolean at extraOpts[1]"
        shouldThrow<IllegalArgumentException> {
            Tool.EXPLORE.input(mapOf("fileName" to null, "extraJavaOpts" to "bad", "behaviorLength" to 1.5))
        }.message shouldBe "MCP error -32602: Input validation error: Invalid arguments for tool tlaplus_mcp_tlc_explore: " +
            "Invalid input: expected string, received null at fileName\n" +
            "Invalid input: expected array, received string at extraJavaOpts\n" +
            "Invalid input: expected int, received number at behaviorLength"
    }

    test("SANY strips TLC-only and unknown input properties") {
        val parsed = Tool.SANY.input(input + mapOf("cfgFile" to null, "extraJavaOpts" to listOf("-invalid")))
        parsed.file.toString() shouldBe file
        parsed.config shouldBe null
        parsed.javaOptions.shouldBeEmpty()
    }

    val directory = tempdir().toPath()

    test("a trace must be a bounded nonempty regular file") {
        val trace = directory.resolve("behavior_0_0")
        TlaRunner.createTrace(directory).use { owned ->
            shouldThrow<IllegalStateException> { TlaRunner.readBehavior(owned) }
            Files.writeString(trace, "STATE_1 == x = 0\n")
            TlaRunner.readBehavior(owned) shouldBe "STATE_1 == x = 0\n"
            Files.write(trace, ByteArray(2 * 1024 * 1024 + 1))
            shouldThrow<IllegalStateException> { TlaRunner.readBehavior(owned) }
        }
        Files.delete(trace)
        Files.createDirectory(trace)
        shouldThrow<IOException> { TlaRunner.createTrace(directory) }
        Files.delete(trace)
        if (System.getProperty("os.name") == "Linux") {
            TlaRunner.createTrace(directory).use { owned ->
                Files.writeString(trace, "STATE_1 == x = 0\n")
                val moved = Files.move(trace, directory.resolve("original"))
                Files.createSymbolicLink(trace, Files.writeString(directory.resolve("target"), "not the trace"))
                TlaRunner.readBehavior(owned) shouldBe "STATE_1 == x = 0\n"
                shouldThrow<IOException> { TlaRunner.createTrace(directory) }
                Files.delete(moved)
            }
        }
    }
})
