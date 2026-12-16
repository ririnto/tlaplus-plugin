# TLA+ plugin

Run SANY and TLC from an MCP client without opening an editor.
The Node.js MCP server includes the TLA+ knowledge base, skills, and behavior viewer.
It starts a native SANY or TLC process for each verification request.

To check a model, call [`tlaplus_mcp_tlc_check`](#tools-and-references) in your MCP client.
To verify local package changes, [test the package](#test-the-package) from a checkout.

## Use the package

Install Node.js 24 or later.
Install `@tlaplus-plugin/mcp` to get the latest release from npm.
The MCP package depends on `@tlaplus-plugin/runtime`, which selects the native engine for the current platform through `optionalDependencies`.

The package supports these platforms.

- Linux x64 and ARM64 with glibc (`-gnu`) or musl (`-musl`).
- macOS x64 and ARM64.
- Windows x64.

Linux x64 and ARM64 each have separate glibc and musl packages.
On Alpine, npm selects the platform package with the `-musl` suffix.
See the [package matrix](.github/package-matrix.json) for the runners and Alpine images.
Older glibc systems must provide the interpreter, versioned symbols, and shared libraries recorded by the [native package checks](.github/workflows/package.yml).

> [!IMPORTANT]
>
> Liberica Native Image Kit for JDK 25 is unavailable for Windows ARM64 (`win32-arm64`), so the package cannot support that target.
> Add Windows ARM64 to the release matrices only after a native build passes the same Java-free consumer tests as the other platforms.

```sh
npm install @tlaplus-plugin/mcp
```

Run `tlaplus-mcp` when the executable is on `PATH`.
Otherwise, run `npm exec -- tlaplus-mcp` from the npm project that installed the package.

### Register the MCP server

Use these configurations when `tlaplus-mcp` is on the MCP client's `PATH`.
If it is absent, use `npx` as the command and `["-y", "@tlaplus-plugin/mcp"]` as the arguments.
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
The platform executable runs the TLA+ tools and includes the standard modules.
The server writes JSON-RPC to stdout and its own diagnostics to stderr.

> [!CAUTION]
>
> Only run trusted specifications and worker options.

### Install the editor plugin from a checkout

Claude Code and Cursor run the bundled [`mcp.ts`](mcp.ts) with Node.js 24 or later.
Codex uses the inline launcher in [`mcp.json`](mcp.json).
Both launchers run `tlaplus-mcp` with no arguments when it is on `PATH`.
If `tlaplus-mcp` is absent, they run `npx -y @tlaplus-plugin/mcp`.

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
With `--json`, the command prints the `Execution` result defined in [`src/runner.ts`](src/runner.ts).

Install `@tlaplus-plugin/runtime` for the raw `tlc` and `sany` commands or its Node API, which exports `resolveEngine` and `runTool`.
The CLI and MCP packages pin the runtime to the exact engine version.
The runtime pins one matching version of each of the seven `@tlaplus-plugin/runtime.<platform>` optional packages.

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

## Test the package

Run the tests from the checkout root on the target platform with Git, Node.js 24 LTS, Liberica Native Image Kit for JDK 25, and Maven.
For a musl build, use Alpine on the target architecture and install the official Liberica NIK musl distribution.
The Windows build uses x64 Visual Studio Build Tools 17.13.2 or later and the Windows 11 SDK.

```sh
pnpm install
npm test
```

Dependencies install with pnpm from the version catalog in `pnpm-workspace.yaml`.
Packing, the consumer test, and publishing use the npm CLI.

`npm test` type-checks the project and tests the editor launchers.
It packs the main and platform packages and tests the installed stdio entry point without Java on the consumer's `PATH`.

`pnpm check` runs the default test suites, type checking, type-aware linting, and workflow checks.
Use `pnpm check:test` for all default suites.
To run one suite, use `pnpm check:test:<suite>` with `consumer`, `markdown-rules`, `plugin`, `release`, or `workflows`.
`pnpm check:test:release` tests release preflight offline without a native build.

Run `npm run test:main` to install the main package with its published runtime and run the consumer suite without a native build.
The default consumer suite builds the native package unless you supply all four tarballs.
To test existing tarballs, run `pnpm check:test:consumer <mcp.tgz> <cli.tgz> <runtime.tgz> <platform.tgz>`.
This task starts the consumer test through npm so the isolated installation uses npm's own CLI.

Run `pnpm test:viewer` separately with Playwright Chromium installed.
The viewer tests open the source HTML directly and need no native build.

The [build script](scripts/build.ts) fetches upstream dependencies and bundles their licenses.
The package works offline after installation.

## Build a release

Run `npm run pack` from the checkout root to build and save all four tarballs.
The build writes the MCP package to `npm/main/`, the CLI package to `npm/cli/`, the runtime package to `npm/runtime/`, and the current platform package to `npm/platform/`.
Use `npm run build` to build the JavaScript packages and MCP resources without compiling a native engine.
Use `npm run build:runtime` to compile the engine for the current platform.
The CLI and MCP packages pin `@tlaplus-plugin/runtime` to the TLA+ tools version in [pom.xml](pom.xml).
The runtime pins all seven platform packages to that version.
The private workspace keeps the development catalog out of the published packages.

Use `YYYY.M.D-seq` for the plugin version, Git tag, and GitHub release.
Use a real UTC date with a four-digit year and no leading zeros in any field.
Start the sequence at `1` each UTC day and increment it for each release that day.
For example, the first release on January 2, 2026 uses `2026.1.2-1`.
Pushing that Git tag starts the publish workflow.
With TLA+ tools `1.8.0`, a changed client package uses version `1.8.0-2026.1.2.1` and the runtime version is `1.8.0`.
The MCP server reports the package version in its initialize response.
Use the manual workflow to publish the seven engines when the TLA+ version changes.
A Git tag publishes changed client packages after the workflow verifies the pinned runtime packages and their provenance.
Follow the [npm release procedure](docs/npm-release.md) to resume a partial run, promote a published version, or create the GitHub Release.

- [AgentSkills](https://github.com/tlaplus/AgentSkills)
- [VS Code extension](https://github.com/tlaplus/vscode-tlaplus)
- [TLA+ tools](https://github.com/tlaplus/tlaplus)
