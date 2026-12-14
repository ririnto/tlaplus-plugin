package io.github.ririnto.tlaplus

import io.modelcontextprotocol.json.jackson3.JacksonMcpJsonMapper
import io.modelcontextprotocol.server.McpServer.SyncSpecification
import io.modelcontextprotocol.server.McpServerFeatures.SyncResourceSpecification
import io.modelcontextprotocol.server.McpServerFeatures.SyncToolSpecification
import io.modelcontextprotocol.spec.McpSchema
import io.modelcontextprotocol.spec.McpSchema.ReadResourceResult
import io.modelcontextprotocol.spec.McpSchema.Resource
import io.modelcontextprotocol.spec.McpSchema.TextResourceContents
import java.io.InputStream
import java.io.PrintStream
import org.springframework.ai.mcp.customizer.McpServerCustomizer
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.runApplication
import org.springframework.context.annotation.Bean
import tools.jackson.databind.json.JsonMapper

private val protocolOutput: PrintStream = System.out

@SpringBootApplication(proxyBeanMethods = false)
internal class Server {
    companion object {
        private const val VIEWER_URI: String = "ui://tlaplus/behavior-viewer"
        private const val VIEWER_TITLE: String = "TLC Behavior Viewer"
        private const val VIEWER_MIME: String = "text/html;profile=mcp-app"

        fun viewerPage(): InputStream = checkNotNull(Server::class.java.getResourceAsStream("/viewer/behavior.html"))

        private fun viewerEnabled(): Boolean = System.getenv("TLAPLUS_BEHAVIOR_VIEWER") == "1"

        private fun knowledgeText(name: String): String =
            checkNotNull(Server::class.java.getResourceAsStream("/knowledgebase/$name")) {
                "Missing knowledge article: $name"
            }.bufferedReader().use { reader -> reader.readText() }

        private fun textResource(
            uri: String,
            name: String,
            mime: String,
            read: () -> String
        ): SyncResourceSpecification =
            SyncResourceSpecification(Resource.builder(uri, name).mimeType(mime).build()) { _, _ ->
                ReadResourceResult.builder(
                    listOf(TextResourceContents.builder(uri, read()).mimeType(mime).build())
                ).build()
            }
    }

    @Bean
    fun tools(tools: TlaTools): List<SyncToolSpecification> = buildList {
        for (tool in Tool.entries) {
            add(
                SyncToolSpecification(
                    McpSchema.Tool.builder(tool.toolName, tool.inputSchema()).description(tool.description).build()
                ) { _, request -> tools.execute(tool, request) }
            )
        }
        if (viewerEnabled()) {
            add(
                SyncToolSpecification(
                    McpSchema.Tool.builder(
                        "tlaplus_mcp_behavior_viewer",
                        mapOf(
                            "type" to "object",
                            "properties" to emptyMap<String, Any>(),
                            "additionalProperties" to false
                        )
                    ).title(VIEWER_TITLE)
                        .description("Open a blank TLC behavior viewer in this thread.")
                        .meta(
                            mapOf(
                                "ui" to mapOf("resourceUri" to VIEWER_URI, "visibility" to listOf("app")),
                                "openai/ui" to mapOf("entrypoints" to listOf(mapOf("type" to "thread")))
                            )
                        ).build()
                ) { _, request ->
                    if (request.arguments().orEmpty().isEmpty()) {
                        McpSchema.CallToolResult.builder().content(emptyList()).isError(false).build()
                    } else {
                        TlaTools.textResult("Open the TLC behavior viewer without arguments.", true)
                    }
                }
            )
        }
    }

    @Bean
    fun knowledge(): List<SyncResourceSpecification> =
        knowledgeText("index.txt").lineSequence().filter(String::isNotEmpty).map { name ->
            textResource("tlaplus://knowledge/$name", name, "text/markdown") { knowledgeText(name) }
        }.toList()

    @Bean
    fun viewerResources(): List<SyncResourceSpecification> =
        if (viewerEnabled()) {
            listOf(
                textResource(VIEWER_URI, VIEWER_TITLE, VIEWER_MIME) {
                    viewerPage().bufferedReader().use { reader -> reader.readText() }
                        .replace("</body>", "<script>connectViewer();</script></body>")
                }
            )
        } else {
            emptyList()
        }

    @Bean
    fun stdio(@Qualifier("mcpServerJsonMapper") mapper: JsonMapper): ContractStdio =
        ContractStdio(JacksonMcpJsonMapper(mapper), protocolOutput)

    @Bean
    fun validation(): McpServerCustomizer<SyncSpecification<*>> =
        McpServerCustomizer { server -> server.validateToolInputs(false) }
}

fun main(args: Array<String>) {
    if (args.firstOrNull() == TlaWorker.MODE) {
        TlaWorker.run(args.drop(1))
        return
    }
    if (args.contentEquals(arrayOf("--behavior-viewer"))) {
        Server.viewerPage().use { page -> page.copyTo(protocolOutput) }
        return
    }
    System.setOut(System.err)
    System.setProperty("reactor.schedulers.defaultBoundedElasticOnVirtualThreads", "true")
    runApplication<Server>("--spring.config.location=classpath:/application.properties")
}
