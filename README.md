# TLA+ plugin

Run SANY and TLC from an MCP client without opening an editor.
The Node.js MCP server includes the TLA+ knowledge base, skills, and behavior viewer.
It starts a native SANY or TLC process for each verification request.

To check a model, call [`tlaplus_mcp_tlc_check`](#tools-and-references) in your MCP client.
To check local package changes, [test the package](#test-the-package) from a checkout.

## Use the package

Use Node.js 24 or later.
You do not need Java or a separate TLA+ download.
Keep optional dependencies enabled so npm can install the native engine for your system.

Install `tlaplus-plugin` for both the CLI and MCP server.

Run the server with `tlaplus-mcp` after installation, or install the standalone MCP package.

```sh
npm install @tlaplus-plugin/mcp
npm exec -- tlaplus-mcp
```

Check the [platform matrix](.github/package-matrix.json) for your OS and CPU.
On Linux, npm selects the musl build on Alpine and the GNU build on glibc systems.
For loader errors on older glibc systems, compare the installed interpreter, versioned symbols and shared libraries with the [native package checks](.github/workflows/package.yml).
Windows ARM64 remains unsupported until a native build passes the Java-free consumer tests.

### Register the MCP server

Choose one registration method to avoid starting two servers.
The examples below assume the intended `tlaplus-mcp` executable is on the client's `PATH`.
If it is absent or belongs to an older package, use `npx` with `["--yes", "--ignore-scripts", "@tlaplus-plugin/mcp"]`.
That command uses the package installed in the current npm project or resolves the latest release.

In Claude Code, add the server from the terminal.

```sh
claude mcp add tlaplus -- tlaplus-mcp
```

For Codex, add the server to `~/.codex/config.toml`.

```toml
[mcp_servers.tlaplus]
command = "tlaplus-mcp"
```

For Cursor, add the server to `~/.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "tlaplus": {
      "command": "tlaplus-mcp"
    }
  }
}
```

Use the same command and arguments in other stdio MCP clients.
To launch the installed MCP server directly, run `node node_modules/@tlaplus-plugin/mcp/dist/server.mjs`.
The engine includes the standard TLA+ modules.
The server writes JSON-RPC to stdout and its own diagnostics to stderr.

The installed package with MCP SDK 2.6.0 rejects an unsupported protocol revision before the stdio connection selects a revision, including after a discovery probe.
After a request selects `2026-07-28`, the SDK may accept subsequent requests declaring an unsupported revision without actually supporting that revision.
Use the selected revision for subsequent requests. [MCP TypeScript SDK issue #3179](https://github.com/modelcontextprotocol/typescript-sdk/issues/3179)

> [!CAUTION]
>
> Only run trusted specifications and worker options.

### Run the stdio server in Docker

Build the [Dockerfile](Dockerfile) from the repository root with `docker build -t tlaplus-mcp .`.
The image starts `tlaplus-mcp` as a non-root user with the native Linux engine.
Glama and other MCP clients can list tools and read resources without a model, Java or any required environment variables.

To check a trusted model, mount its directory read-only and use the following command in your stdio client:

```sh
docker run --rm -i --network none \
  --mount "type=bind,src=/absolute/path/to/models,dst=/project,readonly" tlaplus-mcp
```

Pass absolute paths inside the container, not paths on the client machine.
For example, call `tlaplus_mcp_tlc_check` with the following arguments for the [Counter model](packages/runtime/src/test/resources/models/Counter.tla):

```json
{ "fileName": "/project/Counter.tla", "cfgFile": "/project/Counter.cfg" }
```

### Install the editor plugin from a checkout

Claude Code and Cursor run the bundled [`mcp.ts`](mcp.ts) with Node.js 24 or later.
Portable Agent Plugins clients use the bundled launcher in their writable plugin data directory.
The native Codex fallback retains its inline launcher for older hosts.
Both plugin formats discover the bundled Agent Skills.
Both launchers run `npx -y @tlaplus-plugin/mcp` even when an older `tlaplus-mcp` executable is on `PATH`.

From the checkout root, run the command for your editor.

```sh
claude --plugin-dir .
codex plugin marketplace add .
codex plugin add tlaplus-plugin@tlaplus-plugin
```

For Cursor, copy `.cursor-plugin/` and `mcp.ts` into `~/.cursor/plugins/local/tlaplus-plugin/` and reload the window.

## Command-line tools

Install `@tlaplus-plugin/cli` to run the tools from a terminal or CI.

```sh
npm install @tlaplus-plugin/cli
npm exec -- tlaplus check model.tla --config model.cfg --json
```

Use `tlaplus parse`, `check`, `smoke`, or `explore` with a model file.
Use `--config <file>` for TLC commands and `--depth <number>` for `smoke` or `explore`.
Pass extra TLC arguments after `--`.
With `--json`, the command prints the `Execution` result defined in [`packages/runtime/src/runner.ts`](packages/runtime/src/runner.ts).

Run the raw `tlc` and `sany` commands installed with `@tlaplus-plugin/cli`, or install `@tlaplus-plugin/runtime` for those commands and its Node API, which exports `resolveEngine` and `runTool`.
The CLI and MCP use the same exact runtime version.
If installation succeeds but the engine is missing, check whether your package manager omitted optional dependencies.

## Replay implementation traces

The CLI and MCP packages include [Replay.tla](https://github.com/ririnto/tlaplus-plugin/blob/main/examples/replay/Replay.tla).
It reads `trace.ndjson` beside the model with TLC’s `ndJsonDeserialize`.
Write one JSON record per line in observation order.
TLC 1.8.0 accepts signed 32-bit integers.
Choose an explicit representation for larger identifiers, timestamps, fractions and null values.
The replay starts at the first record, visits every record, then stutters on the last one.
An empty trace fails.
The `TraceAccepted` postcondition checks that the search reached every recorded position, including repeated states.

The [installed MCP test](https://github.com/ririnto/tlaplus-plugin/blob/main/tests/installed-mcp.ts) checks a counter, introduces an invariant violation, then repairs the counter.
It records whether each input contains the violation and takes `isError`, `failed` and `exitCode` from the corresponding response.
To replay this example, copy `dist/replay` from either scoped package and save these observations as `replay/trace.ndjson`.

```jsonl
{"violation":false,"isError":false,"failed":false,"exitCode":0}
{"violation":true,"isError":true,"failed":true,"exitCode":12}
{"violation":false,"isError":false,"failed":false,"exitCode":0}
```

Run `npm exec -- tlaplus check replay/Responses.tla --json` or call `tlaplus_mcp_tlc_check` with the absolute path to `Responses.tla` as `fileName`.
Changing only the second `isError` to `false` violates the invariant.
Removing the recovery record violates the example’s input assumption.

For your own model, add `EXTENDS Replay` to a separate module and configure `INIT Start`, `NEXT Advance` and `POSTCONDITION TraceAccepted`.
Check predicates on `Current` as invariants.
For a state machine with variable `phase`, map `Model == INSTANCE Gate WITH phase <- Current.phase` and check `Refines == Model!Spec` as a `PROPERTY`.
This checks the initial state and transitions against the specification, including any stuttering it permits.
Use the replay index as the only state variable so search depth counts observations.
Check completeness against an independent count, input sequence or end marker.
For a run that must reach a live state, add `ASSUME Events[Len(Events)].phase = "Live"`.
The postcondition alone cannot detect a missing suffix.
A passing replay covers only the recorded observations and their order.
It cannot establish liveness or equivalence for all executions.

## Tools and references

| MCP tool | Operation |
| --- | --- |
| `tlaplus_mcp_sany_parse` | Parse a module and check its semantics. |
| `tlaplus_mcp_tlc_check` | Exhaustively check a model and its configured properties. |
| `tlaplus_mcp_tlc_smoke` | Run one bounded random simulation. |
| `tlaplus_mcp_tlc_explore` | Return one bounded behavior, including its initial state and ordered variable values. |

Pass an absolute `fileName`.
TLC tools also accept these fields.

- `cfgFile`: absolute path to the configuration file.
- `extraOpts`: array of individual TLC arguments.
- `extraJavaOpts`: array of individual native runtime arguments.

The `extraJavaOpts` field accepts native runtime options such as `-Xmx256m` and system properties such as `-Dkey=value`.
Explore accepts a positive `behaviorLength` and defaults to 100.

Use the [offline TLC Behavior Viewer](docs/behavior-viewer.md) to compare states or jump between changes to a variable in a saved explore result or TLC counterexample.
Requests support cancellation and have a two-minute execution limit.
Results include process status, diagnostics, and truncation information.

MCP clients can list and read the bundled Markdown articles at `tlaplus://knowledge/<filename>`, for example `tlaplus://knowledge/tlc-config-files.md`.

## Source layout

- [CLI](apps/cli) owns command parsing and the standalone CLI entry point.
- [MCP](apps/mcp) owns the server, tool definitions, and behavior viewer.
- [Integrated plugin](apps/plugin) owns the compatibility entry points built by the repository root package.
- [Runtime](packages/runtime) owns native engine discovery and execution, worker launchers shared with the CLI, and the Kotlin native worker.
- The platform packages in [packages](packages) hold the seven native distributions.

## Test the package

Run the tests from the checkout root on the target platform with Git, Node.js 24 LTS, Liberica Native Image Kit for JDK 25, and Maven.
For a musl build, use Alpine on the target architecture and install the official Liberica NIK musl distribution.
The Windows build uses x64 Visual Studio Build Tools 17.13.2 or later and the Windows 11 SDK.

```sh
bun install --frozen-lockfile
bun run check:test:distribution
```

Use Bun 1.5.0 for workspace setup and packing.
The published packages run on Node 24 and can be installed with npm or pnpm.
`bun run check:test:distribution` checks types and editor launchers, builds five tarballs and tests the installed commands without Java on the consumer’s `PATH`.

Choose the [test command](package.json) that matches the change.

- Run `bun run check` for the full checks, including the native build and the Chromium viewer suite.
- Run `bun run check:test` for the default test suites or `bun run check:test:<suite>` for one suite.
- Run `bun run check:test:release` for offline publication and recovery checks.
- Run `bun run check:test:distribution:published` to test both clients with the published runtime without building a native executable.
- To reuse four local archives, run `bun run check:test:distribution:consumer <mcp.tgz> <cli.tgz> <runtime.tgz> <platform.tgz>`.

Install Chromium with `bun run playwright install chromium` before running the full checks or viewer suite.
Run `bun run check:test:viewer` to check only the viewer.
The viewer tests open the source HTML directly and need no native build.

The [build script](scripts/build.ts) fetches upstream dependencies and bundles their licenses.
The package works offline after installation.

## Build a release

Run `bun run pack` to build the integrated package, both scoped clients and both runtime tarballs for the host platform.
Use `bun run pack:main` for the integrated package and both scoped clients or `bun run pack:runtime` for the shared runtime and host engine.
For unpacked output, use `bun run build` for JavaScript and resources or `bun run build:runtime` for the native engine.

Choose a UTC Git tag in `YYYY.M.D-seq` format without leading zeros.
Start at `1` each UTC day and increment the sequence for each release.
For example, with TLA+ tools `1.8.0`, the tag `2026.1.2-1` produces client version `1.8.0-2026.1.2.1`.
The MCP server reports its package version during initialization.
Update the editor plugin version only when the plugin experience changes.

Follow the [npm release procedure](docs/npm-release.md) to publish a new runtime, release changed clients, recover a partial run or create the GitHub Release.

## Upstream sources

- [AgentSkills](https://github.com/tlaplus/AgentSkills)
- [VS Code extension](https://github.com/tlaplus/vscode-tlaplus)
- [TLA+ tools](https://github.com/tlaplus/tlaplus)
