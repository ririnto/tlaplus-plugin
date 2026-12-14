package io.github.ririnto.tlaplus

import java.nio.file.Path

internal data class ToolInput(
    val file: Path,
    val config: Path?,
    val options: List<String>,
    val javaOptions: List<String>,
    val depth: Long
) {
    companion object {
        /**
         * Records whether paths and process exits follow Windows conventions.
         */
        internal val isWindows: Boolean = System.getProperty("os.name").startsWith("Windows")
    }
}
