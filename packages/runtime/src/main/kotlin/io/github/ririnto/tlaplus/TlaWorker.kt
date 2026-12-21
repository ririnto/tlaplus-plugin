package io.github.ririnto.tlaplus

import tla2sany.SANY
import tlc2.TLC
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    val command = args.getOrNull(1)
    if (args.firstOrNull() != "--tla-worker" || (command != "sany" && command != "tlc")) {
        System.err.println("Usage: tlaplus-server --tla-worker sany|tlc --tla-arguments ...")
        exitProcess(1)
    }
    val firstOption = args.getOrNull(2)
    if (firstOption != "--tla-arguments") {
        System.err.println("Unrecognized option: $firstOption")
        exitProcess(1)
    }
    val arguments = args.copyOfRange(3, args.size)
    when (command) {
        "sany" -> SANY.main(arguments)
        "tlc" -> TLC.main(arguments)
    }
}
