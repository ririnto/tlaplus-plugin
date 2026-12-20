# Upstream TLA+ skills

The MCP package bundles the skills at the AgentSkills revision in `scripts/mcp-resources.json`.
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
