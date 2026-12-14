package io.github.ririnto.tlaplus

import io.modelcontextprotocol.json.McpJsonMapper
import io.modelcontextprotocol.json.TypeRef
import io.modelcontextprotocol.server.transport.StdioServerTransportProvider
import io.modelcontextprotocol.spec.McpSchema
import io.modelcontextprotocol.spec.McpSchema.InitializeResult
import io.modelcontextprotocol.spec.McpSchema.JSONRPCMessage
import io.modelcontextprotocol.spec.McpSchema.JSONRPCNotification
import io.modelcontextprotocol.spec.McpSchema.JSONRPCRequest
import io.modelcontextprotocol.spec.McpSchema.JSONRPCResponse
import io.modelcontextprotocol.spec.McpSchema.ListToolsResult
import io.modelcontextprotocol.spec.McpServerSession
import io.modelcontextprotocol.spec.McpServerTransport
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import reactor.core.publisher.Flux
import reactor.core.publisher.Mono
import reactor.core.publisher.Sinks
import tools.jackson.databind.node.NullNode

internal class ContractStdio(mapper: McpJsonMapper, output: OutputStream) :
    StdioServerTransportProvider(StdioJson(mapper), BoundedFrames(System.`in`), output) {
    private companion object {
        const val INVALID_FRAME: String = "notifications/tlaplus-ignored-frame"
        const val CANCELLED: String = "notifications/cancelled"
        const val BATCH_PROTOCOL_VERSION: String = "2025-03-26"
        const val TOOL_NOT_FOUND: String = "Tool not found: "
        const val MAX_FRAME_BYTES: Int = 10 * 1024 * 1024
        val invalidRequest: Map<String, Any> = mapOf(
            "jsonrpc" to McpSchema.JSONRPC_VERSION,
            "id" to NullNode.getInstance(),
            "error" to JSONRPCResponse.JSONRPCError(McpSchema.ErrorCodes.INVALID_REQUEST, "Invalid Request")
        )
    }

    override fun protocolVersions(): List<String> = listOf("2024-10-07") + super.protocolVersions()

    override fun setSessionFactory(factory: McpServerSession.Factory) {
        super.setSessionFactory { transport ->
            val compatible = ContractTransport(transport)
            CancellableSession(factory.create(compatible), compatible)
        }
    }

    private object InvalidRequestFrame : JSONRPCMessage {
        override fun jsonrpc(): String = McpSchema.JSONRPC_VERSION
    }

    private class RequestBatch(val messages: List<JSONRPCMessage>)

    private class BatchReply(val body: Any) : JSONRPCMessage {
        override fun jsonrpc(): String = McpSchema.JSONRPC_VERSION
    }

    private class CancellableSession(
        private val session: McpServerSession,
        private val transport: ContractTransport
    ) : McpServerSession(session.id, Duration.ZERO, transport, { Mono.empty() }, emptyMap(), emptyMap()) {
        private val pending: ConcurrentHashMap<Any, Sinks.Empty<Void>> = ConcurrentHashMap()

        override fun handle(message: JSONRPCMessage): Mono<Void> = Mono.defer {
            when (message) {
                is JSONRPCNotification if message.method() == INVALID_FRAME ->
                    when (val frame = message.params()) {
                        InvalidRequestFrame -> transport.sendMessage(BatchReply(invalidRequest))
                        is RequestBatch if transport.protocolVersion == BATCH_PROTOCOL_VERSION -> handleBatch(frame)
                        else -> Mono.empty()
                    }

                is JSONRPCNotification if message.method() == CANCELLED -> {
                    (message.params() as? Map<*, *>)?.get("requestId")?.let { id -> pending[id]?.tryEmitEmpty() }
                    Mono.empty()
                }

                is JSONRPCRequest if message.method() == McpSchema.METHOD_TOOLS_CALL -> {
                    val stop: Sinks.Empty<Void> = Sinks.empty()
                    val id = message.id()
                    pending[id] = stop
                    session.handle(message).takeUntilOther(stop.asMono()).doFinally { pending.remove(id, stop) }
                }

                else -> session.handle(message)
            }
        }

        override fun sendNotification(method: String, params: Any?): Mono<Void> =
            session.sendNotification(method, params)

        override fun closeGracefully(): Mono<Void> = Mono.defer {
            pending.values.forEach { stop -> stop.tryEmitEmpty() }
            session.closeGracefully()
        }

        override fun close() {
            pending.values.forEach { stop -> stop.tryEmitEmpty() }
            session.close()
        }

        private fun handleBatch(batch: RequestBatch): Mono<Void> =
            if (batch.messages.isEmpty()) {
                transport.sendMessage(BatchReply(invalidRequest))
            } else {
                val responses = ConcurrentLinkedQueue<Any>()
                Flux.fromIterable(batch.messages).flatMap { message ->
                    if (message === InvalidRequestFrame) {
                        responses.add(invalidRequest)
                        Mono.empty()
                    } else {
                        handle(message)
                    }
                }.then(Mono.defer {
                    if (responses.isEmpty()) {
                        Mono.empty()
                    } else {
                        transport.sendMessage(BatchReply(responses.toList()))
                    }
                }).contextWrite { context -> context.put(BatchReply::class.java, responses) }
            }
    }

    private class ContractTransport(private val transport: McpServerTransport) : McpServerTransport by transport {
        private companion object {
            fun describeTool(tool: McpSchema.Tool): Map<String, Any?> = buildMap {
                put("name", tool.name())
                put("description", tool.description())
                put("inputSchema", tool.inputSchema())
                put("execution", mapOf("taskSupport" to "forbidden"))
                tool.title()?.let { title -> put("title", title) }
                tool.meta()?.takeIf { meta -> meta.isNotEmpty() }?.let { meta -> put("_meta", meta) }
            }
        }

        @Volatile
        var protocolVersion: String? = null
            private set

        override fun close() = transport.close()

        override fun sendMessage(message: JSONRPCMessage): Mono<Void> = Mono.deferContextual { context ->
            if (message is JSONRPCResponse) {
                val compatible = compatibleResponse(message)
                val responses = context.getOrEmpty<ConcurrentLinkedQueue<Any>>(BatchReply::class.java).orElse(null)
                if (responses === null) {
                    transport.sendMessage(compatible)
                } else {
                    responses.add(compatible)
                    Mono.empty()
                }
            } else {
                transport.sendMessage(message)
            }
        }

        private fun compatibleResponse(message: JSONRPCResponse): JSONRPCResponse {
            val result = message.result()
            val error = message.error()
            val data = error?.data() as? String
            return when {
                result is InitializeResult -> {
                    protocolVersion = result.protocolVersion()
                    JSONRPCResponse.result(message.id(), mapOf(
                        "protocolVersion" to result.protocolVersion(),
                        "capabilities" to mapOf(
                            "tools" to mapOf("listChanged" to result.capabilities().tools().listChanged()),
                            "resources" to mapOf("listChanged" to result.capabilities().resources().listChanged())
                        ),
                        "serverInfo" to result.serverInfo()
                    ))
                }

                result is ListToolsResult -> JSONRPCResponse.result(
                    message.id(),
                    buildMap {
                        put("tools", result.tools().map(::describeTool))
                        result.nextCursor()?.let { cursor -> put("nextCursor", cursor) }
                    }
                )

                error?.code() == McpSchema.ErrorCodes.INVALID_PARAMS && data?.startsWith(TOOL_NOT_FOUND) == true ->
                    JSONRPCResponse.result(
                        message.id(),
                        TlaTools.textResult(
                            "MCP error -32602: Tool ${data.removePrefix(TOOL_NOT_FOUND)} not found",
                            failed = true
                        )
                    )

                else -> message
            }
        }
    }

    private class BoundedFrames(input: InputStream) : FilterInputStream(input) {
        private var bytesInFrame: Int = 0

        override fun read(): Int = super.read().also { byte ->
            if (byte >= 0) {
                count(byte)
            }
        }

        override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
            val read = `in`.read(bytes, offset, length)
            for (index in 0..<read) {
                count(bytes[offset + index].toInt())
            }
            return read
        }

        private fun count(byte: Int) {
            if (++bytesInFrame > MAX_FRAME_BYTES) {
                throw IOException("ReadBuffer exceeded maximum size of $MAX_FRAME_BYTES bytes")
            }
            if (byte == '\n'.code) {
                bytesInFrame = 0
            }
        }
    }

    private class StdioJson(private val mapper: McpJsonMapper) : McpJsonMapper by mapper {
        override fun <T : Any?> readValue(content: String, type: TypeRef<T>): T =
            try {
                if (content.trimStart().startsWith('[')) {
                    mapper.convertValue(mapOf(
                        "method" to INVALID_FRAME,
                        "params" to mapper.readValue(content, List::class.java)
                    ), type)
                } else {
                    val value = mapper.readValue(content, type)
                    when {
                        decode(value) !== null -> value
                        value is Map<*, *> -> mapper.convertValue(mapOf("method" to INVALID_FRAME), type)
                        else -> null
                    }
                }
            } catch (_: IOException) {
                null
            } catch (_: IllegalArgumentException) {
                null
            } ?: mapper.readValue("""{"jsonrpc":"2.0","method":"$INVALID_FRAME"}""", type)

        override fun <T : Any?> convertValue(fromValue: Any?, type: Class<T>): T {
            val frame = (fromValue as? Map<*, *>)
                ?.takeIf { it["method"] == INVALID_FRAME && !it.containsKey("jsonrpc") }
            return if (frame !== null && type == JSONRPCNotification::class.java) {
                val batch = frame["params"] as? List<*>
                type.cast(JSONRPCNotification(
                    INVALID_FRAME,
                    if (batch === null) {
                        InvalidRequestFrame
                    } else {
                        RequestBatch(batch.map { member -> decode(member) ?: InvalidRequestFrame })
                    }
                ))
            } else {
                mapper.convertValue(fromValue, type)
            }
        }

        override fun writeValueAsString(value: Any?): String =
            mapper.writeValueAsString(if (value is BatchReply) { value.body } else { value })

        private fun decode(value: Any?): JSONRPCMessage? =
            if (value is Map<*, *> && value["jsonrpc"] == McpSchema.JSONRPC_VERSION) {
                try {
                    when {
                        value["method"] is String && value.containsKey("id") ->
                            mapper.convertValue(value, JSONRPCRequest::class.java)

                        value["method"] is String ->
                            mapper.convertValue(value, JSONRPCNotification::class.java)

                        value.containsKey("result") || value.containsKey("error") ->
                            mapper.convertValue(value, JSONRPCResponse::class.java)

                        else -> null
                    }
                } catch (_: IllegalArgumentException) {
                    null
                }
            } else {
                null
            }
    }
}
