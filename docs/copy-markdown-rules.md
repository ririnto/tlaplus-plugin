# Copy the Markdown rules

Copy these files from this checkout and keep their directory layout.
Use the Node.js runtime and Markdownlint dependencies from [the package setup](../package.json).

| Rule | `rules/` | `tests/` |
| --- | --- | --- |
| `docs/prose-format` | `prose-format.ts`, `prose-format.LICENSE` | |
| `docs/no-box-drawing` | `no-box-drawing.ts`, `no-box-drawing.LICENSE` | `no-box-drawing.test.ts` |
| `docs/no-em-dash` | `no-em-dash.ts`, `markdown-prose.ts`, `no-em-dash.LICENSE` | `no-em-dash.test.ts` |

In [the source configuration](../.markdownlint-cli2.jsonc), find each rule you copied.
Merge its `config` entry and matching `customRules` path into the target project’s `.markdownlint-cli2.jsonc`.
Keep the target’s other rules and file selection.
If the old search-replace plugin checked box characters, remove that entry.
Remove the plugin registration and dependency only when no other rule uses them.

## Verify the copy

Run Markdownlint and the two character-rule tests from the project root.

```sh
bun run markdownlint-cli2
node --test tests/no-box-drawing.test.ts tests/no-em-dash.test.ts
```

If the target also enforces TypeScript scripts, copy the [check](../scripts/check-typescript-scripts.ts), its [allowlist](../scripts/typescript-script-allowlist.json) and the `check:typescript-scripts` entry in [package.json](../package.json).
Run `bun run check:typescript-scripts` from the target project root in a Git checkout.
For a host that requires a `.cjs` or `.mjs` file, record the exact project-relative path and a nonempty reason in the allowlist.
