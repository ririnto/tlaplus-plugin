package io.github.ririnto.tlaplus

import io.kotest.assertions.nondeterministic.eventually
import io.kotest.core.spec.style.FunSpec
import io.kotest.engine.concurrency.TestExecutionMode
import io.kotest.matchers.booleans.shouldBeFalse
import io.kotest.matchers.booleans.shouldBeTrue
import io.kotest.matchers.collections.shouldBeEmpty
import io.kotest.matchers.collections.shouldContain
import io.kotest.matchers.collections.shouldNotContain
import io.kotest.matchers.ints.shouldNotBeExactly
import io.kotest.matchers.nulls.shouldNotBeNull
import io.kotest.matchers.shouldBe
import io.kotest.matchers.string.shouldContain
import io.kotest.matchers.string.shouldNotBeBlank
import io.kotest.matchers.string.shouldNotContain
import java.io.BufferedWriter
import java.io.IOException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.io.path.Path
import kotlin.io.path.absolutePathString
import kotlin.io.path.createTempDirectory
import kotlin.io.path.div
import kotlin.io.path.readText
import kotlin.time.Duration.Companion.seconds
import tools.jackson.databind.JsonNode
import tools.jackson.databind.json.JsonMapper

class InstalledPackageIT : FunSpec({
    testExecutionMode = TestExecutionMode.LimitedConcurrency(2)
    val viewerHtml = javaClass.getResource("/viewer/behavior.html").shouldNotBeNull().readText()
    val models = Path.of(javaClass.getResource("/models").shouldNotBeNull().toURI())

    test("the installed npm command advertises tools and serves bundled knowledge") {
        withClient(Launch.NPM) { client, _ ->
            val advertised = client.call("tools/list").path("tools")
            assertTlaToolsAdvertised(advertised)
            advertised.values().map { it.path("name").asString() } shouldNotContain VIEWER
            val uri = "tlaplus://knowledge/tlc-config-files.md"
            val resources = client.call("resources/list").path("resources")
            resources.values().map { it.path("uri").asString() } shouldContain uri
            resources.values().map { it.path("uri").asString() } shouldNotContain VIEWER_URI
            val article = client.call("resources/read", mapOf("uri" to uri)).path("contents").get(0)
            article.path("uri").asString() shouldBe uri
            article.path("mimeType").asString() shouldBe "text/markdown"
            val knowledge = consumer.resolve("node_modules/@tlaplus-plugin/mcp/dist/knowledgebase")
            article.path("text").asString().shouldNotBeBlank()
            article.path("text").asString() shouldNotContain "\r"
            article.path("text").asString() shouldBe knowledge.resolve("tlc-config-files.md").readText()
            Files.exists(knowledge.resolveSibling("runtimes")).shouldBeFalse()
        }
    }

    test("the extracted engine runs SANY without Node or Java on PATH") {
        withTempDirectory { directory ->
            val platform = checkNotNull(System.getProperty("consumer.platform"))
            val engine = Files.copy(
                consumer / "node_modules/@tlaplus-plugin/runtime.$platform/$nativeName",
                directory / nativeName,
                StandardCopyOption.COPY_ATTRIBUTES
            )
            val model = models.resolve("Counter.tla").absolutePathString()
            runCommand(directory, directory, engine.toString(), "--tla-worker", "sany", "--tla-arguments", model)
                .shouldContain("Semantic processing of module Counter")
        }
    }

    test("the installed Node CLI exports the bundled behavior viewer") {
        withTempDirectory { directory ->
            runCommand(directory, node.parent, node.toString(), server.toString(), "--behavior-viewer") shouldBe viewerHtml
        }
    }

    test("an opted-in server advertises an app-only thread entrypoint and opens an empty viewer") {
        withClient(viewerEnabled = true) { client, _ ->
            val advertised = client.call("tools/list").path("tools")
            assertTlaToolsAdvertised(advertised)
            val metadata = advertised.single { it.path("name").asString() == VIEWER }.path("_meta")
            val ui = metadata.path("ui")
            ui.path("visibility") shouldBe json.createArrayNode().add("app")
            val entrypoints = metadata.path("openai/ui").path("entrypoints")
            entrypoints.isArray.shouldBeTrue()
            entrypoints.single().path("type").asString() shouldBe "thread"
            val opening = client.tool(VIEWER, emptyMap())
            opening.path("isError").asBoolean().shouldBeFalse()
            opening.path("content").size() shouldBe 0
            errorText(client.tool(VIEWER, mapOf("fileName" to "/unselected.tla"))) shouldContain "fileName"
            val uri = ui.path("resourceUri").asString()
            val resource = client.call("resources/read", mapOf("uri" to uri)).path("contents").single()
            resource.path("uri").asString() shouldBe uri
            resource.path("mimeType").asString() shouldBe "text/html;profile=mcp-app"
            resource.path("text").asString() shouldBe viewerHtml.replace("</body>", "<script>connectViewer();</script></body>")
            client.requestDirectories().shouldBeEmpty()
        }
    }

    test("legacy clients initialize and list the same tools") {
        for (version in listOf("2024-10-07", "2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25")) {
            withClient(protocolVersion = version) { client, _ ->
                assertTlaToolsAdvertised(client.call("tools/list").path("tools"))
            }
        }
    }

    test("modern stdio discovery rejects unsupported revisions before protocol selection") {
        withTempDirectory { directory ->
            WireClient(directory, Launch.DIRECT, viewerEnabled = false).use { client ->
                val revision = "2026-07-28"
                val unsupported = "2099-01-01"
                var sequence = 0
                fun request(method: String, protocolVersion: String): JsonNode {
                    val id = ++sequence
                    client.writeRaw(json.writeValueAsString(mapOf(
                        "jsonrpc" to "2.0", "method" to method, "id" to id,
                        "params" to mapOf("_meta" to mapOf(
                            "io.modelcontextprotocol/protocolVersion" to protocolVersion,
                            "io.modelcontextprotocol/clientInfo" to mapOf("name" to "installed-package-test", "version" to "1.0.0"),
                            "io.modelcontextprotocol/clientCapabilities" to emptyMap<String, Any>()
                        ))
                    )) + "\n")
                    return client.readFrame().also { frame -> frame.path("id").asInt() shouldBe id }
                }
                fun rejects(reply: JsonNode) {
                    val error = reply.path("error")
                    error.path("code").asInt() shouldBe -32022
                    error.path("data").path("requested").asString() shouldBe unsupported
                    error.path("data").path("supported").values().map { it.asString() } shouldContain revision
                }
                rejects(request("server/discover", unsupported))
                val discovered = request("server/discover", revision).path("result")
                discovered.path("supportedVersions").values().map { it.asString() } shouldContain revision
                rejects(request("tools/list", unsupported))
                assertTlaToolsAdvertised(request("tools/list", revision).path("result").path("tools"))
                request("resources/list", revision).path("result").path("resources").values()
                    .map { it.path("uri").asString() } shouldContain "tlaplus://knowledge/tlc-config-files.md"
            }
        }
    }

    test("the stdio transport limits inbound frames by byte count") {
        withClient(protocolVersion = "2024-10-07") { client, _ ->
            client.writeRaw("\n{incomplete\n")
            val characters = 5 * 1024 * 1024
            client.call("ping", mapOf("padding" to "a".repeat(characters))).isObject.shouldBeTrue()
            client.expectOversizedFrameToClose("é".repeat(characters))
        }
    }

    test("invalid objects, notifications and malformed JSON do not produce replies") {
        withClient { client, _ ->
            client.writeRaw("""{"jsonrpc":"2.0","method":1,"params":"bar"}""" + "\n")
            client.notify("notifications/cancelled", mapOf("requestId" to "missing"))
            client.writeRaw("{incomplete\n" + """{"jsonrpc":"2.0","id":"after-notification","method":"ping"}""" + "\n")
            client.readFrame() shouldBe json.readTree("""{"jsonrpc":"2.0","id":"after-notification","result":{}}""")
        }
    }

    test("negotiating 2025-03-26 does not enable obsolete batch dispatch") {
        withClient(protocolVersion = "2025-03-26") { client, _ ->
            val notification = """{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"missing"}}"""
            val ping = """{"jsonrpc":"2.0","id":17,"method":"ping"}"""
            val resources = """{"jsonrpc":"2.0","id":"resources","method":"resources/list"}"""
            client.writeRaw("[$ping,$resources,$notification]\n[$notification]\n[]\n[false,$ping]\n")
            client.writeRaw("""{"jsonrpc":"2.0","id":"after-batch","method":"ping"}""" + "\n")
            client.readFrame() shouldBe json.readTree("""{"jsonrpc":"2.0","id":"after-batch","result":{}}""")
            client.writeRaw("$resources\n")
            val frame = client.readFrame()
            frame.path("id").asString() shouldBe "resources"
            frame.path("result").path("resources").values().map { it.path("uri").asString() } shouldContain
                "tlaplus://knowledge/tlc-config-files.md"
        }
    }

    test("all four tools execute through stdio with their original success and error payloads") {
        withClient { client, directory ->
            val moduleDirectory = Files.createDirectory(directory.resolve("model with spaces"))
            val counter = Files.copy(models.resolve("Counter.tla"), moduleDirectory.resolve("Counter.tla"))
            val config = Files.copy(models.resolve("Counter.cfg"), moduleDirectory.resolve("Counter.cfg"))
            val options = mapOf("fileName" to counter.absolutePathString(), "cfgFile" to config.absolutePathString())
            val parse = client.startTool(SANY, options + mapOf(
                "cfgFile" to null, "extraJavaOpts" to listOf("-invalid"), "unknown" to true
            ))
            val check = client.startTool(CHECK, options + ("extraJavaOpts" to listOf("-Xmx256m")))
            val smoke = client.startTool(SMOKE, options)
            val explore = client.startTool(EXPLORE, options + ("behaviorLength" to 5))
            success(client.result(parse)).path("stdout").asString() shouldContain "Semantic processing of module Counter"
            success(client.result(check)).path("stdout").asString() shouldContain "states generated"
            success(client.result(smoke)).path("stdout").asString() shouldContain "Running Random Simulation"
            success(client.result(explore), hasBehavior = true).path("behavior").asString() shouldContain "STATE_1 == "
            val broken = client.tool(SANY, mapOf("fileName" to models.resolve("Broken.tla").absolutePathString()))
            val sanyFailure = execution(broken, failed = true)
            sanyFailure.path("stdout").asString() shouldContain "Parse Error"
            val diagnosticDirectory = Files.createDirectory(directory.resolve("Semantic errors"))
            val diagnosticCounter = diagnosticDirectory.resolve(counter.fileName)
            Files.copy(counter, diagnosticCounter)
            success(client.tool(SANY, mapOf("fileName" to diagnosticCounter.absolutePathString())))
                .path("stdout").asString() shouldContain "Semantic errors"
            val semanticFailure = diagnosticDirectory.resolve("SemanticFailure.tla")
            Files.writeString(semanticFailure, "---- MODULE SemanticFailure ----\nvalue == UnknownOperator\n====\n")
            execution(client.tool(SANY, mapOf("fileName" to semanticFailure.absolutePathString())), failed = true)
                .path("stdout").asString() shouldContain "Semantic errors:"
            execution(client.tool(SANY, mapOf("fileName" to counter.root.toString())), failed = true)
            if (isWindows) {
                success(client.tool(SANY, mapOf("fileName" to counter.toString().drop(2))))
            }
            val missing = directory.resolve("Missing.tla").absolutePathString()
            errorText(client.tool(CHECK, options + ("fileName" to missing))) shouldBe
                "ENOENT: no such file or directory, access '$missing'"
            val unknownId = client.startTool("tlc_check", options)
            val unknown = client.readFrame()
            unknown.path("id").asString() shouldBe unknownId
            unknown.path("error").path("code").asInt() shouldBe -32602
            unknown.path("error").path("message").asString() shouldContain "tlc_check"
            val wrongJvmOption = client.tool(CHECK, options + ("extraJavaOpts" to listOf("-not-a-real-jvm-option")))
            val jvmFailure = execution(wrongJvmOption, failed = true)
            jvmFailure.path("exitCode").asInt() shouldBe 1
            jvmFailure.path("stderr").asString() shouldContain "Unrecognized option"
            for (option in listOf("simulate", "modelcheck", "workers", "depth", "metadir", "cleanup", "recover", "help", "h")) {
                for (spelling in listOf("-$option", "-$option=2", "--$option")) {
                    errorText(client.tool(EXPLORE, options + ("extraOpts" to listOf(spelling)))) shouldBe
                        "Explore owns this option: $spelling"
                }
            }
        }
    }

    test("tool calls report missing, relative and invalid arguments") {
        withClient { client, directory ->
            errorText(client.tool(SANY, emptyMap())) shouldContain "fileName"
            errorText(client.tool(SANY, mapOf("fileName" to "Counter.tla"))) shouldContain "fileName"
            val invalidCheck = errorText(client.tool(CHECK, mapOf("fileName" to "Counter.tla", "extraOpts" to listOf(0, false))))
            invalidCheck shouldContain "fileName"
            invalidCheck shouldContain "extraOpts.0"
            invalidCheck shouldContain "extraOpts.1"
            val invalidExplore = errorText(client.tool(EXPLORE, mapOf(
                "fileName" to null, "extraJavaOpts" to "bad", "behaviorLength" to 1.5
            )))
            invalidExplore shouldContain "fileName"
            invalidExplore shouldContain "extraJavaOpts"
            invalidExplore shouldContain "behaviorLength"
            val missing = directory.resolve("Missing.tla").absolutePathString()
            errorText(client.tool(EXPLORE, mapOf("fileName" to missing, "behaviorLength" to 0))) shouldContain "behaviorLength"
            errorText(client.tool(EXPLORE, mapOf("fileName" to missing, "behaviorLength" to 2_147_483_647))) shouldBe
                "ENOENT: no such file or directory, access '$missing'"
        }
    }

    test("explore returns initial and ordered states, and TLC preserves genuine transition depth") {
        withClient { client, directory ->
            val model = Files.writeString(directory.resolve("Finite.tla"), """
                ---- MODULE Finite ----
                EXTENDS Naturals
                VARIABLE x
                Init == x = 0
                Next == x' = (x + 1) % 3
                NeverTwo == x # 2
                ====
            """.trimIndent() + "\n")
            val config = Files.writeString(directory.resolve("Finite.cfg"), "INIT Init\nNEXT Next\n")
            val invalid = Files.writeString(directory.resolve("Invalid.cfg"), "INIT Init\nNEXT Next\nINVARIANT NeverTwo\n")
            val options = mapOf("fileName" to model.absolutePathString(), "cfgFile" to config.absolutePathString())
            val traces = listOf(1, 3, 7).associateWith { requested ->
                client.startTool(EXPLORE, options + ("behaviorLength" to requested))
            } + (100 to client.startTool(EXPLORE, options))
            for ((requested, id) in traces) {
                val behavior = success(client.result(id), hasBehavior = true).path("behavior").asString()
                state.findAll(behavior).map { it.groups["number"].shouldNotBeNull().value.toInt() }.toList() shouldBe (1..requested).toList()
                value.findAll(behavior).map { it.groups["number"].shouldNotBeNull().value.toInt() }.toList() shouldBe List(requested) { it % 3 }
            }
            errorText(client.tool(EXPLORE, options + ("behaviorLength" to 2_147_483_648L))) shouldContain "behaviorLength"
            val failed = execution(client.tool(EXPLORE, options + mapOf(
                "behaviorLength" to 7, "cfgFile" to invalid.absolutePathString()
            )), failed = true)
            failed.path("exitCode").asInt() shouldNotBeExactly 0
            failed.path("stdout").asString() shouldContain "Invariant NeverTwo is violated"
            failed.has("behavior").shouldBeFalse()
            val violation = execution(client.tool(CHECK, options + ("cfgFile" to invalid.absolutePathString())), failed = true)
            violation.path("exitCode").asInt() shouldBe 12
            violation.path("stdout").asString() shouldContain "Invariant NeverTwo is violated"
            Files.list(directory).use { files ->
                files.noneMatch { it.fileName.toString().startsWith("Finite_TTrace_") }.shouldBeTrue()
            }
            val probe = mapOf(
                "fileName" to models.resolve("DepthProbe.tla").absolutePathString(),
                "cfgFile" to models.resolve("DepthProbe.cfg").absolutePathString()
            )
            val transitions = success(client.tool(SMOKE, probe + ("behaviorLength" to 7))).path("stdout").asString()
            depth.findAll(transitions).map { it.groups["number"].shouldNotBeNull().value.toInt() }.toList() shouldBe (1..100).toList()
        }
    }

    test("oversized traces and stdout fail without a partial behavior") {
        withClient { client, directory ->
            val file = directory.resolve("Large.tla")
            val config = Files.writeString(directory.resolve("Large.cfg"), "INIT Init\nNEXT Next\n")
            val source = """
                ---- MODULE Large ----
                EXTENDS TLC
                VARIABLE x
                Init == x = "${"a".repeat(2_100_000)}"
                Next == UNCHANGED x
                ====
            """.trimIndent() + "\n"
            val options = mapOf(
                "fileName" to file.absolutePathString(), "cfgFile" to config.absolutePathString(), "behaviorLength" to 1
            )
            Files.writeString(file, source)
            val overTrace = execution(client.tool(EXPLORE, options), failed = true)
            overTrace.path("exitCode").asInt() shouldBe 0
            overTrace.path("truncated").asBoolean().shouldBeFalse()
            overTrace.has("behavior").shouldBeFalse()
            overTrace.path("behaviorError").asString() shouldContain "2 MiB"
            Files.writeString(file, source.replace("Next == UNCHANGED x", "Next == PrintT(x) /\\ UNCHANGED x"))
            val overOutput = execution(client.tool(EXPLORE, options + ("behaviorLength" to 2)), failed = true)
            overOutput.path("exitCode").asInt() shouldBe 0
            overOutput.path("truncated").asBoolean().shouldBeTrue()
            overOutput.has("behavior").shouldBeFalse()
            overOutput.path("behaviorError").asString() shouldBe "Explore output exceeds the response limit"
            client.requestDirectories().shouldBeEmpty()
        }
    }

    val probe = mapOf(
        "fileName" to models.resolve("DepthProbe.tla").absolutePathString(),
        "cfgFile" to models.resolve("DepthProbe.cfg").absolutePathString(),
        "behaviorLength" to 1_000_000
    )

    test("cancelling in-flight TLC cleans up its worker and keeps the connection usable") {
        withClient { client, _ ->
            val id = client.startTool(EXPLORE, probe)
            val worker = client.awaitWorker()
            val concurrent = client.startTool(SANY, probe)
            client.notify("notifications/cancelled", mapOf("requestId" to id, "reason" to "test cancellation"))
            eventually(15.seconds) {
                worker.isAlive.shouldBeFalse()
                client.requestDirectories().shouldBeEmpty()
            }
            success(client.result(concurrent))
            success(client.tool(SANY, probe))
            client.sawResponse(id).shouldBeFalse()
        }
    }

    test("closing stdin terminates active TLC and removes its files") {
        withClient { client, _ ->
            val id = client.startTool(EXPLORE, probe)
            val worker = client.awaitWorker()
            client.disconnect()
            client.sawResponse(id).shouldBeFalse()
            worker.isAlive.shouldBeFalse()
            client.requestDirectories().shouldBeEmpty()
        }
    }
}) {
    private companion object {
        val json: JsonMapper = JsonMapper.builder().build()
        const val SANY: String = "tlaplus_mcp_sany_parse"
        const val CHECK: String = "tlaplus_mcp_tlc_check"
        const val SMOKE: String = "tlaplus_mcp_tlc_smoke"
        const val EXPLORE: String = "tlaplus_mcp_tlc_explore"
        const val VIEWER: String = "tlaplus_mcp_behavior_viewer"
        const val VIEWER_URI: String = "ui://tlaplus/behavior-viewer"
        val isWindows: Boolean = System.getProperty("os.name").startsWith("Windows")
        val consumer: Path get() = Path(checkNotNull(System.getProperty("consumer.directory")))
        val node: Path get() = Path(checkNotNull(System.getProperty("consumer.node")))
        val server: Path get() = consumer / "node_modules/@tlaplus-plugin/mcp/dist/server.mjs"
        val nativeName: String = when (isWindows) {
            true -> "tlaplus-server.exe"
            false -> "tlaplus-server"
        }
        val outputFields: Set<String> = setOf("exitCode", "signal", "stdout", "stderr", "truncated", "failed")
        val depth: Regex = """(?m)^"TLAPLUS_DEPTH=(?<number>\d+)"$""".toRegex()
        val state: Regex = """(?m)^STATE_(?<number>\d+) == """.toRegex()
        val value: Regex = """(?m)^x = (?<number>\d+)$""".toRegex()

        private fun errorText(result: JsonNode): String {
            result.path("isError").asBoolean().shouldBeTrue()
            return result.textContent()
        }

        private fun assertTlaToolsAdvertised(tools: JsonNode) {
            tools.isArray.shouldBeTrue()
            for (name in listOf(SANY, CHECK, SMOKE, EXPLORE)) {
                val tool = tools.single { it.path("name").asString() == name }
                val output = tool.path("outputSchema")
                output.path("type").asString() shouldBe "object"
                output.path("required").values().map(JsonNode::asString).toSet() shouldBe outputFields
                val schema = tool.path("inputSchema")
                schema.path("type").asString() shouldBe "object"
                schema.path("properties").path("fileName").path("type").asString() shouldBe "string"
                val required = schema.path("required")
                required.isArray.shouldBeTrue()
                required.values().map(JsonNode::asString) shouldContain "fileName"
            }
        }

        private fun JsonNode.textContent(): String {
            path("content").size() shouldBe 1
            val content = path("content").get(0)
            content.path("type").asString() shouldBe "text"
            return content.path("text").asString()
        }

        private fun execution(result: JsonNode, failed: Boolean): JsonNode {
            result.path("isError").asBoolean() shouldBe failed
            val execution = json.readTree(result.textContent())
            result.path("structuredContent") shouldBe execution
            execution.path("failed").asBoolean() shouldBe failed
            execution.path("signal").isNull.shouldBeTrue()
            return execution
        }

        private fun success(result: JsonNode, hasBehavior: Boolean = false): JsonNode {
            val execution = execution(result, failed = false)
            execution.path("exitCode").asInt() shouldBe 0
            execution.path("truncated").asBoolean().shouldBeFalse()
            execution.path("stdout").isString.shouldBeTrue()
            execution.path("stderr").isString.shouldBeTrue()
            execution.propertyNames().toSet() shouldBe when (hasBehavior) {
                true -> outputFields + "behavior"
                false -> outputFields
            }
            return execution
        }

        private suspend fun withClient(
            launch: Launch = Launch.DIRECT,
            protocolVersion: String = "2025-11-25",
            viewerEnabled: Boolean = false,
            action: suspend (WireClient, Path) -> Unit
        ) {
            withTempDirectory { root ->
                WireClient(root, launch, viewerEnabled).use { client ->
                    client.initialize(protocolVersion)
                    action(client, root)
                }
            }
        }

        private suspend fun withTempDirectory(action: suspend (Path) -> Unit) {
            val root = createTempDirectory("tlaplus-consumer-")
            try {
                action(root)
            } finally {
                root.toFile().deleteRecursively()
            }
        }

        private fun ProcessBuilder.withoutJava(path: Path): ProcessBuilder = apply {
            environment().keys.removeIf { key ->
                key.equals("PATH", ignoreCase = true) || key.startsWith("JAVA_HOME", ignoreCase = true) ||
                    key.equals("JDK_HOME", ignoreCase = true) || key.equals("JRE_HOME", ignoreCase = true)
            }
            environment()["PATH"] = path.toString()
        }

        private fun runCommand(directory: Path, path: Path, vararg command: String): String {
            val stdout = directory / "stdout"
            val stderr = directory / "stderr"
            val process = ProcessBuilder(*command)
                .directory(directory.toFile())
                .withoutJava(path)
                .redirectOutput(stdout.toFile())
                .redirectError(stderr.toFile())
                .start()
            try {
                process.outputStream.close()
                check(process.waitFor(15, TimeUnit.SECONDS)) { "${command.first()} did not exit. Diagnostics: ${stderr.readText()}" }
                check(process.exitValue() == 0) {
                    "${command.first()} exited with ${process.exitValue()}. Output: ${stdout.readText()}\n${stderr.readText()}"
                }
                return stdout.readText()
            } finally {
                if (process.isAlive) {
                    process.destroyForcibly().waitFor()
                }
            }
        }
    }

    private class WireClient(root: Path, launch: Launch, viewerEnabled: Boolean) : AutoCloseable {
        private val stderr: Path = root / "stderr"
        private val runtime: Path = Files.createDirectory(root / "runtime")
        private val events: LinkedBlockingQueue<Result<JsonNode>> = LinkedBlockingQueue()
        private val backlog: MutableMap<String, JsonNode> = mutableMapOf()
        private val process: Process
        private val reader: Thread
        private val writer: BufferedWriter
        private var sequence: Int = 0

        init {
            val command = when (launch) {
                Launch.NPM -> listOf(
                    node.toString(),
                    Path(checkNotNull(System.getProperty("consumer.npm"))).parent.resolve("npx-cli.js").toString(),
                    "--offline",
                    "@tlaplus-plugin/mcp"
                )

                Launch.DIRECT -> listOf(node.toString(), server.toString())
            }
            val builder = ProcessBuilder(command)
                .directory(consumer.toFile())
                .withoutJava(node.parent)
                .redirectError(stderr.toFile())
            val environment = builder.environment()
            environment["TLAPLUS_BEHAVIOR_VIEWER"] = if (viewerEnabled) { "1" } else { "0" }
            if (launch == Launch.NPM && !isWindows) {
                environment["npm_config_script_shell"] = "/bin/sh"
            }
            for (name in listOf("TMPDIR", "TEMP", "TMP")) {
                environment[name] = runtime.toString()
            }
            process = builder.start()
            writer = process.outputWriter(Charsets.UTF_8)
            reader = Thread.startVirtualThread {
                try {
                    process.inputReader(Charsets.UTF_8).useLines { lines ->
                        lines.forEach { line ->
                            val frame = json.readTree(line)
                            check(frame.path("jsonrpc").asString() == "2.0") { "Non-JSON-RPC stdout line: $line" }
                            events.add(Result.success(frame))
                        }
                    }
                } catch (error: Exception) {
                    events.add(Result.failure(error))
                }
            }
        }

        override fun close() {
            try {
                disconnect()
            } finally {
                if (process.isAlive) {
                    process.destroyForcibly().waitFor()
                }
                reader.join()
                while (true) {
                    (events.poll() ?: break).getOrThrow()
                }
            }
        }

        fun initialize(protocolVersion: String) {
            val initialized = call("initialize", mapOf(
                "protocolVersion" to protocolVersion, "capabilities" to emptyMap<String, Any>(),
                "clientInfo" to mapOf("name" to "installed-package-test", "version" to "1.0.0")
            ))
            initialized.path("protocolVersion").asString() shouldBe protocolVersion
            initialized.path("serverInfo").path("version").asString() shouldBe System.getProperty("consumer.version")
            val capabilities = initialized.path("capabilities")
            capabilities.path("tools").isObject.shouldBeTrue()
            capabilities.path("resources").isObject.shouldBeTrue()
            notify("notifications/initialized", emptyMap())
        }

        suspend fun awaitWorker(): ProcessHandle =
            eventually(15.seconds) {
                process.descendants().use { children ->
                    children.filter { child ->
                        child.info().command().map { Path(it).fileName.toString() == nativeName }.orElse(false)
                    }.findFirst().orElse(null)
                }.shouldNotBeNull()
            }

        fun requestDirectories(): List<Path> = Files.list(runtime).use { paths ->
            paths.filter { path -> path.fileName.toString().startsWith("tlaplus-plugin-") }.toList()
        }

        fun startTool(tool: String, arguments: Map<String, Any?>): String =
            send("tools/call", mapOf("name" to tool, "arguments" to arguments))

        fun tool(tool: String, arguments: Map<String, Any?>): JsonNode = result(startTool(tool, arguments))

        fun call(method: String, params: Map<String, Any?> = emptyMap()): JsonNode = result(send(method, params))

        fun notify(method: String, params: Map<String, Any?>) {
            write(mapOf("jsonrpc" to "2.0", "method" to method, "params" to params))
        }

        fun writeRaw(text: String) {
            writer.write(text)
            writer.flush()
        }

        fun readFrame(): JsonNode = checkNotNull(events.poll(35, TimeUnit.SECONDS)) {
            "No response frame. Server diagnostics: ${stderr.readText()}"
        }.getOrThrow()

        fun result(id: String): JsonNode {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(35)
            while (!backlog.containsKey(id)) {
                val remaining = deadline - System.nanoTime()
                val event = if (remaining > 0) {
                    events.poll(remaining, TimeUnit.NANOSECONDS)
                } else {
                    null
                }
                checkNotNull(event) { "No response for $id. Server diagnostics: ${stderr.readText()}" }
                collect(event.getOrThrow())
            }
            val frame = backlog.remove(id).shouldNotBeNull()
            check(!frame.has("error")) { "Unexpected error response: $frame" }
            return frame.path("result")
        }

        fun sawResponse(id: String): Boolean {
            while (true) {
                collect((events.poll() ?: break).getOrThrow())
            }
            return id in backlog
        }

        fun expectOversizedFrameToClose(padding: String) {
            try {
                send("ping", mapOf("padding" to padding))
            } catch (_: IOException) {
                check(!process.isAlive || process.waitFor(15, TimeUnit.SECONDS))
            }
            check(process.waitFor(15, TimeUnit.SECONDS)) { "Server accepted an oversized stdin frame" }
            process.exitValue() shouldBe 0
            reader.join()
            events.isEmpty().shouldBeTrue()
        }

        fun disconnect() {
            if (process.isAlive) {
                writer.close()
            }
            check(process.waitFor(15, TimeUnit.SECONDS)) { "Server stayed alive after stdin closed. Server diagnostics: ${stderr.readText()}" }
            process.exitValue() shouldBe 0
            reader.join()
        }

        private fun send(method: String, params: Map<String, Any?>): String {
            val id = "client-${++sequence}"
            write(mapOf("jsonrpc" to "2.0", "id" to id, "method" to method, "params" to params))
            return id
        }

        private fun write(frame: Map<String, Any?>) {
            writeRaw(json.writeValueAsString(frame) + "\n")
        }

        private fun collect(frame: JsonNode) {
            if (frame.has("id")) {
                backlog[frame.path("id").asString()] = frame
            }
        }
    }

    private enum class Launch { NPM, DIRECT }
}
