package io.github.ririnto.tlaplus

import jakarta.annotation.PreDestroy
import java.io.IOException
import java.io.InputStream
import java.nio.channels.Channels
import java.nio.channels.FileChannel
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.StandardOpenOption
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.locks.Condition
import java.util.concurrent.locks.ReentrantLock
import org.graalvm.nativeimage.ProcessProperties
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Component
import kotlin.concurrent.withLock
import kotlin.io.path.ExperimentalPathApi
import kotlin.io.path.createTempDirectory
import kotlin.io.path.deleteRecursively
import kotlin.io.path.div

@Component
internal class TlaRunner {
    companion object {
        private const val LIMIT: Int = 2 * 1024 * 1024
        private const val TRACE_PREFIX: String = "behavior"
        private const val POSIX_SIGKILL_STATUS: Int = 137
        private val ownedOption: Regex =
            """^--?(?:simulate|modelcheck|workers|depth|metadir|cleanup|recover|help|h)(?:=|$)""".toRegex()
        private val sanyError: Regex =
            """\n(?:\*{3}Parse Error\*{3}|Semantic errors[: ]|Fatal errors (?:in|while) |\*{3} Errors:)"""
                .toRegex(RegexOption.IGNORE_CASE)

        internal fun createTrace(directory: Path): FileChannel =
            FileChannel.open(
                directory / "${TRACE_PREFIX}_0_0",
                StandardOpenOption.CREATE_NEW,
                StandardOpenOption.READ,
                StandardOpenOption.WRITE,
                LinkOption.NOFOLLOW_LINKS
            )

        internal fun readBehavior(trace: FileChannel): String {
            check(trace.size() in 1..LIMIT.toLong()) { "Behavior must be a nonempty regular file of at most 2 MiB" }
            val bytes = Channels.newInputStream(trace.position(0)).readNBytes(LIMIT + 1)
            check(bytes.size in 1..LIMIT) { "Behavior is empty or exceeds the 2 MiB response limit" }
            return String(bytes, Charsets.UTF_8)
        }

        private fun accessible(path: Path) {
            try {
                path.fileSystem.provider().checkAccess(path)
            } catch (_: NoSuchFileException) {
                throw IOException("ENOENT: no such file or directory, access '$path'")
            }
        }

        private fun capture(stream: InputStream, sany: Boolean): Captured {
            val text = StringBuilder()
            var truncated = false
            var diagnostic = false
            var tail = "\n"
            stream.reader().use { reader ->
                val buffer = CharArray(8192)
                while (true) {
                    val length = reader.read(buffer)
                    if (length < 0) {
                        break
                    }
                    if (sany && !diagnostic) {
                        val chunk = tail + String(buffer, 0, length)
                        diagnostic = sanyError.containsMatchIn(chunk)
                        tail = chunk.takeLast(256)
                    }
                    val kept = minOf(length, LIMIT - text.length)
                    text.append(buffer, 0, kept)
                    truncated = truncated || kept < length
                }
            }
            return Captured(text.toString(), truncated, diagnostic)
        }
    }

    private val logger: Logger = LoggerFactory.getLogger(TlaRunner::class.java)
    private val lifecycleLock: ReentrantLock = ReentrantLock()
    private val idle: Condition = lifecycleLock.newCondition()
    private val activeRequests: MutableSet<Thread> = mutableSetOf()
    private var closing: Boolean = false

    fun run(tool: Tool, input: ToolInput): Execution {
        val thread = Thread.currentThread()
        lifecycleLock.withLock {
            check(!closing) { "The server is closing" }
            activeRequests.add(thread)
        }
        try {
            logger.debug("MCP tool {} virtualThread={}", tool.toolName, thread.isVirtual)
            return execute(tool, input)
        } finally {
            lifecycleLock.withLock {
                activeRequests.remove(thread)
                if (activeRequests.isEmpty()) {
                    idle.signalAll()
                }
            }
        }
    }

    @PreDestroy
    fun close() = lifecycleLock.withLock {
        closing = true
        activeRequests.forEach(Thread::interrupt)
        while (activeRequests.isNotEmpty()) {
            idle.awaitUninterruptibly()
        }
    }

    @OptIn(ExperimentalPathApi::class)
    private fun execute(tool: Tool, input: ToolInput): Execution {
        accessible(input.file)
        input.config?.let(::accessible)
        val directory = createTempDirectory("tlaplus-plugin-")
        return try {
            val command = command(tool, input, directory)
            val cwd = input.file.parent ?: input.file
            if (tool == Tool.EXPLORE) {
                explore(command, cwd, directory)
            } else {
                runProcess(command, cwd, tool == Tool.SANY)
            }
        } finally {
            directory.deleteRecursively()
        }
    }

    private fun explore(command: List<String>, cwd: Path, directory: Path): Execution =
        createTrace(directory).use { trace ->
            val execution = runProcess(command, cwd, sany = false)
            if (execution.failed) {
                return execution
            }
            try {
                check(!execution.truncated) { "Explore output exceeds the response limit" }
                execution.copy(behavior = readBehavior(trace))
            } catch (error: IOException) {
                execution.copy(failed = true, behaviorError = error.message)
            } catch (error: IllegalStateException) {
                execution.copy(failed = true, behaviorError = error.message)
            }
        }

    private fun command(tool: Tool, input: ToolInput, directory: Path): List<String> = buildList {
        if (tool == Tool.EXPLORE) {
            val reserved = input.options.firstOrNull(ownedOption::containsMatchIn)
            require(reserved === null) { "Explore owns this option: $reserved" }
        }
        add(ProcessProperties.getExecutableName())
        add(TlaWorker.MODE)
        add(if (tool == Tool.SANY) { "sany" } else { "tlc" })
        addAll(input.javaOptions)
        add("-Djava.io.tmpdir=$directory")
        add(TlaWorker.ARGUMENTS)
        if (tool == Tool.SANY) {
            add(input.file.toString())
        } else {
            addAll(listOf("-metadir", directory.toString(), "-workers", "1", "-noGenerateSpecTE"))
            input.config?.let { config -> addAll(listOf("-config", config.toString())) }
            if (tool == Tool.SMOKE || tool == Tool.EXPLORE) {
                add("-simulate")
                add(
                    when (tool) {
                        Tool.SMOKE -> "num=1"
                        else -> "num=1,file=${directory / TRACE_PREFIX}"
                    }
                )
                add("-depth")
                add((if (tool == Tool.EXPLORE) input.depth - 1 else input.depth).toString())
            }
            addAll(input.options)
            add(input.file.fileName?.toString().orEmpty())
        }
    }

    private fun runProcess(command: List<String>, cwd: Path, sany: Boolean): Execution =
        Executors.newVirtualThreadPerTaskExecutor().use { readers ->
            val worker = ProcessBuilder(command).directory(cwd.toFile()).start()
            try {
                worker.outputStream.close()
                val out = readers.submit<Captured> { capture(worker.inputStream, sany) }
                val err = readers.submit<Captured> { capture(worker.errorStream, sany) }
                try {
                    worker.onExit().get(120, TimeUnit.SECONDS)
                } catch (_: TimeoutException) {
                    error("The operation was aborted due to timeout")
                }
                val stdout = out.get()
                val stderr = err.get()
                val status = worker.exitValue()
                val killed = !ToolInput.isWindows && status == POSIX_SIGKILL_STATUS
                Execution(
                    status.takeUnless { killed },
                    if (killed) { "SIGKILL" } else { null },
                    stdout.text, stderr.text, stdout.truncated || stderr.truncated,
                    status != 0 || stdout.sanyError || stderr.sanyError
                )
            } finally {
                if (worker.isAlive) {
                    stop(worker)
                }
            }
        }

    private fun stop(worker: Process) {
        worker.destroy()
        try {
            worker.onExit().get(2, TimeUnit.SECONDS)
        } catch (_: TimeoutException) {
            worker.destroyForcibly().onExit().join()
        } catch (_: InterruptedException) {
            worker.destroyForcibly().onExit().join()
            Thread.currentThread().interrupt()
        }
    }

    private data class Captured(val text: String, val truncated: Boolean, val sanyError: Boolean)
}
