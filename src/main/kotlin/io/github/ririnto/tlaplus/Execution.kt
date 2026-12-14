package io.github.ririnto.tlaplus

internal data class Execution(
    val exitCode: Int?,
    val signal: String?,
    val stdout: String,
    val stderr: String,
    val truncated: Boolean,
    val failed: Boolean,
    val behavior: String? = null,
    val behaviorError: String? = null
) {
    fun payload(): Map<String, Any?> = buildMap {
        put("exitCode", exitCode)
        put("signal", signal)
        put("stdout", stdout)
        put("stderr", stderr)
        put("truncated", truncated)
        put("failed", failed)
        behavior?.let { trace -> put("behavior", trace) }
        behaviorError?.let { error -> put("behaviorError", error) }
    }
}
