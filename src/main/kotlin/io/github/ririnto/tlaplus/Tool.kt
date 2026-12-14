package io.github.ririnto.tlaplus

import java.math.BigDecimal
import java.nio.file.InvalidPathException
import java.nio.file.Path
import kotlin.io.path.Path

internal enum class Tool(
    val toolName: String,
    val description: String
) {
    SANY("tlaplus_mcp_sany_parse", "Parse and semantically analyze a TLA+ module with SANY."),
    CHECK("tlaplus_mcp_tlc_check", "Model-check a TLA+ module with TLC."),
    SMOKE("tlaplus_mcp_tlc_smoke", "Run one bounded random TLC simulation trace (100 steps by default)."),
    EXPLORE(
        "tlaplus_mcp_tlc_explore",
        "Return one bounded random TLC behavior with ordered states and variable values, including the initial state."
    );

    fun inputSchema(): Map<String, Any> {
        val string = mapOf("type" to "string")
        return mapOf(
            "type" to "object",
            "properties" to buildMap {
                put("fileName", string)
                if (this@Tool != SANY) {
                    val strings = mapOf("type" to "array", "items" to string)
                    put("cfgFile", string)
                    put("extraOpts", strings)
                    put("extraJavaOpts", strings)
                }
                if (this@Tool == EXPLORE) {
                    put(
                        "behaviorLength",
                        mapOf("type" to "integer", "exclusiveMinimum" to 0, "maximum" to Int.MAX_VALUE)
                    )
                }
            },
            "required" to listOf("fileName"),
            "\$schema" to "http://json-schema.org/draft-07/schema#"
        )
    }

    fun input(arguments: Map<String, Any?>): ToolInput {
        val reader = Arguments(arguments)
        val file = reader.path("fileName", required = true)
        val config =
            when (this) {
                SANY -> null
                else -> reader.path("cfgFile")
            }
        val options =
            when (this) {
                SANY -> emptyList()
                else -> reader.strings("extraOpts")
            }
        val javaOptions =
            when (this) {
                SANY -> emptyList()
                else -> reader.strings("extraJavaOpts")
            }
        val depth =
            when (this) {
                EXPLORE -> reader.depth()
                else -> 100L
            }
        reader.requireValid(toolName)
        return ToolInput(checkNotNull(file), config, options, javaOptions, depth)
    }

    private class Arguments(
        private val values: Map<String, Any?>
    ) {
        private val errors: MutableList<String> = mutableListOf()

        fun requireValid(toolName: String) {
            require(errors.isEmpty()) {
                "MCP error -32602: Input validation error: Invalid arguments for tool $toolName: " +
                    errors.joinToString("\n")
            }
        }

        fun path(
            key: String,
            required: Boolean = false
        ): Path? {
            if (!required && key !in values) {
                return null
            }
            val text = values[key]
            if (text !is String) {
                invalidType("string", key, text, key in values)
                return null
            }
            val path =
                try {
                    val parsed = Path(text)
                    when (ToolInput.isWindows && parsed.root !== null &&
                        !parsed.isAbsolute && parsed.root.toString() == "\\"
                    ) {
                        true -> parsed.toAbsolutePath()
                        false -> parsed
                    }
                } catch (_: InvalidPathException) {
                    null
                }
            if (path?.isAbsolute != true) {
                errors += "Must be an absolute path at $key"
                return null
            }
            return path
        }

        fun strings(key: String): List<String> {
            if (key !in values) {
                return emptyList()
            }
            val list = values[key]
            if (list !is List<*>) {
                invalidType("array", key, list)
                return emptyList()
            }
            return list.mapIndexedNotNull { index, item ->
                when (item) {
                    is String -> item

                    else -> {
                        invalidType("string", "$key[$index]", item)
                        null
                    }
                }
            }
        }

        fun depth(): Long {
            val key = "behaviorLength"
            if (key !in values) {
                return 100
            }
            val input = values[key]
            if (input !is Number) {
                invalidType("number", key, input)
                return 100
            }
            val value = BigDecimal(input.toString()).stripTrailingZeros()
            when {
                value.scale() > 0 -> errors += "Invalid input: expected int, received number at $key"

                value > BigDecimal.valueOf(Int.MAX_VALUE.toLong()) ->
                    errors += "Too big: expected int to be <=${Int.MAX_VALUE} at $key"

                value.signum() <= 0 -> errors += "Too small: expected number to be >0 at $key"

                else -> return value.toLong()
            }
            return 100
        }

        private fun invalidType(
            expected: String,
            key: String,
            value: Any?,
            present: Boolean = true
        ) {
            errors += "Invalid input: expected $expected, received " +
                when (value) {
                    null if !present -> "undefined"
                    null -> "null"
                    is String -> "string"
                    is Number -> "number"
                    is Boolean -> "boolean"
                    is List<*> -> "array"
                    else -> "object"
                } + " at $key"
        }
    }
}
