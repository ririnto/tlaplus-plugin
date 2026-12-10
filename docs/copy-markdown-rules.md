# Copy the Markdown rules

Copy these files from this checkout and keep their directory layout.
Use the Node.js runtime and Markdownlint dependencies from [the package setup](../package.json).

| Rule | `rules/` | `tests/` |
| --- | --- | --- |
| `docs/prose-format` | `prose-format.ts`, `prose-format.LICENSE` | |
| `docs/no-box-drawing` | `no-box-drawing.ts`, `no-box-drawing.LICENSE` | `no-box-drawing.test.ts` |
| `docs/no-em-dash` | `no-em-dash.ts`, `markdown-prose.ts`, `no-em-dash.LICENSE` | `no-em-dash.test.ts` |

Merge these entries into your `.markdownlint-cli2.jsonc`.
When migrating the former box search-replace setup, remove its box entry and remove the plugin registration and dependency if no other search-replace rules use them.

```json
{
  "config": {
    "docs/no-box-drawing": true,
    "docs/no-em-dash": true,
    "docs/prose-format": true
  },
  "customRules": [
    "rules/no-box-drawing.ts",
    "rules/no-em-dash.ts",
    "rules/prose-format.ts"
  ]
}
```

## Verify the copy

Run Markdownlint and the two character-rule tests from the project root.

```sh
pnpm exec markdownlint-cli2
node --test tests/no-box-drawing.test.ts tests/no-em-dash.test.ts
```

Copy `scripts/check-typescript-scripts.ts` and `scripts/typescript-script-allowlist.json` with the profile's `check:typescript-scripts` package script.
Run `pnpm check:typescript-scripts` from the target project root in a Git checkout.
For a host that requires one of those extensions, record the exact project-relative path and a nonempty reason in the allowlist.
