# TLA+ plugin

Run SANY and TLC from an MCP client without opening an editor.
The npm package includes a native Spring AI stdio server with the official TLA+ tools and the TLA+ knowledge base from the VS Code extension.

To check a model, call [`tlaplus_mcp_tlc_check`](#tools-and-references) in your MCP client.
To verify local package changes, [test the package](#test-the-package) from a checkout.

## Use the package

Install Node.js 24 or later.
Install `@tlaplus-mcp/tlaplus-mcp` to get the latest release from npm.
The package pulls the native server binary for the current platform through `optionalDependencies`.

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
npm install @tlaplus-mcp/tlaplus-mcp
```

Run `tlaplus-mcp` when the executable is on `PATH`.
Otherwise, run `npm exec -- tlaplus-mcp` from the npm project that installed the package.

### Register the MCP server

Use these configurations when `tlaplus-mcp` is on the MCP client's `PATH`.
If it is absent, use `npx` as the command and `["-y", "@tlaplus-mcp/tlaplus-mcp"]` as the arguments.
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
In an npm project, you can also launch the server in either of these ways.

- Set `command` to `node` and pass `node_modules/@tlaplus-mcp/tlaplus-mcp/dist/server.mjs` as its argument.
- Run the binary in `node_modules/@tlaplus-mcp/tlaplus-mcp-<platform>/`.
  Replace `<platform>` with the suffix of the installed platform package.
  Use `tlaplus-server.exe` on Windows and `tlaplus-server` on other platforms.

The executable includes the TLA+ standard modules and the knowledge base.
The server writes JSON-RPC to stdout and its own diagnostics to stderr.

> [!CAUTION]
>
> Only run trusted specifications and worker options.

### Install the editor plugin from a checkout

Claude Code and Cursor run the bundled [`mcp.ts`](mcp.ts) with Node.js 24 or later.
Codex uses the inline launcher in [`mcp.json`](mcp.json).
Both launchers run `tlaplus-mcp` with no arguments when it is on `PATH`.
If `tlaplus-mcp` is absent, they run `npx -y @tlaplus-mcp/tlaplus-mcp`.

From the checkout root, run the command for your editor.

```sh
claude --plugin-dir .
codex plugin marketplace add .
codex plugin add tlaplus-plugin@tlaplus-plugin
```

For Cursor, copy `.cursor-plugin/` and `mcp.ts` into `~/.cursor/plugins/local/tlaplus-plugin/` and reload the window.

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

The consumer suite builds the native package unless you supply both tarballs.
To test existing tarballs, run `pnpm check:test:consumer <main.tgz> <platform.tgz>`.
This task starts the consumer test through npm so the isolated installation uses npm's own CLI.

Run `pnpm test:viewer` separately with Playwright Chromium installed.
The viewer tests open the source HTML directly and need no native build.

The [build script](scripts/build.ts) fetches upstream dependencies and bundles their licenses.
The package works offline after installation.

## Build a release

Run `npm run pack` from the checkout root to build and save both tarballs.
The build writes the main package to `npm/main/` and the current platform package to `npm/platform/`.
The main package pins all seven native packages to its own version.
The private workspace keeps the development catalog out of both tarballs.

Use `YYYY.M.D-seq` for the plugin version, Git tag, and GitHub release.
Use a real UTC date with a four-digit year and no leading zeros in any field.
Start the sequence at `1` each UTC day and increment it for each release that day.
For example, the first release on January 2, 2026 uses `2026.1.2-1`.
Pushing that Git tag starts the publish workflow.
With TLA+ tools `1.8.0`, the corresponding npm version is `1.8.0-2026.1.2.1`.
The MCP server reports the package version in its initialize response.
The workflow publishes the seven native packages and then the main package using npm trusted publishing.
It verifies all eight registry tarballs and their provenance before updating consumer dist-tags.
Follow the [npm release procedure](docs/npm-release.md) to resume a partial run, promote a published version, or create the GitHub Release.

- [AgentSkills](https://github.com/tlaplus/AgentSkills)
- [VS Code extension](https://github.com/tlaplus/vscode-tlaplus)
- [TLA+ tools](https://github.com/tlaplus/tlaplus)
- [Spring AI MCP Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-server-boot-starter-docs.html)
