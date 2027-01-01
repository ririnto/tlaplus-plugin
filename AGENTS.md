# Upstream TLA+ skills

The editor plugin and MCP package bundle the same upstream skills at the AgentSkills revision in `scripts/mcp-resources.json`.
Keep the imported skills and licenses byte-identical to that revision.
Exclude imported prose from project-specific formatting rules.
Update the upstream revision and imported files together.
Before changing the package or its interfaces, compare the current upstream skills with the pinned revision and the installed package.
Preserve each tool name and its input, output, and security constraints when a skill calls it.
Distinguish MCP tools from CLI commands.

At the pinned revision, `tlaplus-from-source` calls the MCP tools `tlaplus_mcp_sany_parse` and `tlaplus_mcp_tlc_check`.
Both require an absolute `fileName`.
The TLC tool also accepts an absolute `cfgFile`, `extraOpts`, and `extraJavaOpts`.
The structured result reports `failed`, process status, diagnostics, and truncation.
Run only trusted specifications and worker options.
The `tlaplus-add-variable` skill suggests `grep` to find `UNCHANGED` statements.
Neither `tlaplus-add-variable` nor `tlaplus-split-action` names an MCP tool.
Check actual skill calls and consumers before adding commands or aliases.
Examples alone do not require new interfaces.
Verify relevant calls through the installed package.

## Checks and guidance

Test observable behavior through actual consumers, commands, or rendered interfaces.
Verify changed package or host discovery through isolated installed consumers.
Use clean temporary copies to reproduce reachable failures.
Keep independent checks and writers separate when their inputs do not overlap.
Keep portable and native plugin releases aligned and preserve upstream skill fidelity.
Remove tests that merely compare fixed source or configuration strings or restate declared inputs.
Document workflows and non-obvious contracts instead of duplicating values discoverable in code, configuration, or CLI help.
Keep code self-explanatory and omit redundant comments.
Preserve mandatory notices, non-obvious safety constraints, and actual security or output contracts.
