import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { execa } from "execa";

const run = async (args: string[], env = process.env) =>
  await execa("pnpm", ["run", "check:workflows", ...args], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    extendEnv: false,
    reject: false,
    env
  });

const identifiers = (output: string) =>
  Array.from(
    output.matchAll(
      /^(?<file>.*):(?<line>\d+):(?<column>\d+): R35 (?<reference>\S+) (?<input>\S+) \[(?<category>[\w-]+)\]/gmu
    ),
    ({ groups }) => ({
      category: groups?.category,
      column: Number(groups?.column),
      file: groups?.file,
      input: groups?.input,
      line: Number(groups?.line),
      reference: groups?.reference
    })
  );

const gitLocalVariables = new Set(
  execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf-8" })
    .trim()
    .split(/\r?\n/u)
);
const fixtureGitEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !gitLocalVariables.has(name.toUpperCase())
  )
);

const gitFixture = (directory: string, ...args: string[]): void => {
  execFileSync("git", args, {
    cwd: directory,
    encoding: "utf-8",
    env: fixtureGitEnv
  });
};

await describe("workflow inputs", { concurrency: 2 }, async () => {
  await test("R35 compares the defaults the runner receives and protects shared inputs", async (context) => {
    const directory = mkdtempSync(path.join(tmpdir(), "workflow-inputs-"));
    context.after(() => {
      rmSync(directory, { force: true, recursive: true });
    });
    const file = path.join(directory, "probe.yml");
    const empty = path.join(directory, "empty.yml");
    const comments = path.join(directory, "comments.yml");
    const noJobs = path.join(directory, "no-jobs.yml");
    const noSteps = path.join(directory, "no-steps.yml");
    writeFileSync(empty, "");
    writeFileSync(comments, "# workflow comment\n");
    writeFileSync(noJobs, "name: No jobs\n");
    writeFileSync(
      noSteps,
      "jobs:\n  verify:\n    uses: ./.github/workflows/package.yml\n"
    );
    const controls = `name: Workflow inputs
on: push
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: &checkout actions/checkout@v7
        with:
          clean: false
          fetch-depth: "\${{ 1 }}"
          repository: example/repo
          path: ""
      - uses: actions/setup-node@v7
        with:
          package-manager-cache: false
      - uses: actions/checkout@v6
        with: &shared
          clean: true
          ssh-user: &git git
      - uses: example/checkout@v7
        with: *shared
      - uses: actions/checkout@v7
        with:
          clean: "TRUE"
          fetch-depth: 1.0000000000000051
`;
    writeFileSync(file, controls);

    const passing = await run([empty, comments, noJobs, noSteps, file]);
    assert.equal(passing.exitCode, 0, passing.stderr);
    assert.equal(identifiers(passing.stderr).length, 0);

    writeFileSync(
      file,
      `${controls}      - uses: *checkout
        with: *shared
      - &step
        uses: *checkout
        with: &inputs
          CLEAN: &unused TRUE
          fetch-depth: &depth 0x1
          ssh-user: *git
          filter: null
      - *step
      - uses: actions/checkout@v6
        with:
          fetch-depth: *depth
      - uses: actions/setup-node@v7
        with:
          package-manager-cache: true
      - uses: actions/upload-artifact@v7
        with:
          archive: false
          name: artifact
          path: build/output.txt
      - uses: graalvm/setup-graalvm@v1
        with:
          distribution: ""
          version: ""
          components:
      - uses: pnpm/action-setup@v6
        with:
          dest: ~/setup-pnpm
      - uses: actions/checkout@v7
        with:
          clean: &solo true
          sparse-checkout: ~
          fetch-depth: 1.0000000000000049
`
    );
    const failing = await run([empty, comments, noJobs, noSteps, file]);
    assert.equal(failing.exitCode, 1, failing.stderr);
    const expected = [
      [27, 15, "actions/checkout@v7", "clean", "shared-definition"],
      [27, 15, "actions/checkout@v7", "ssh-user", "shared-definition"],
      [31, 11, "actions/checkout@v7", "CLEAN", "hand-edit"],
      [32, 11, "actions/checkout@v7", "fetch-depth", "hand-edit"],
      [33, 21, "actions/checkout@v7", "ssh-user", "hand-edit"],
      [34, 11, "actions/checkout@v7", "filter", "hand-edit"],
      [35, 9, "actions/checkout@v7", "CLEAN", "hand-edit"],
      [35, 9, "actions/checkout@v7", "fetch-depth", "hand-edit"],
      [35, 9, "actions/checkout@v7", "ssh-user", "hand-edit"],
      [35, 9, "actions/checkout@v7", "filter", "hand-edit"],
      [41, 11, "actions/setup-node@v7", "package-manager-cache", "omit"],
      [45, 11, "actions/upload-artifact@v7", "name", "omit"],
      [49, 11, "graalvm/setup-graalvm@v1", "distribution", "omit"],
      [50, 11, "graalvm/setup-graalvm@v1", "version", "omit"],
      [51, 11, "graalvm/setup-graalvm@v1", "components", "omit"],
      [54, 11, "pnpm/action-setup@v6", "dest", "omit"],
      [57, 11, "actions/checkout@v7", "clean", "omit"],
      [58, 11, "actions/checkout@v7", "sparse-checkout", "omit"],
      [59, 11, "actions/checkout@v7", "fetch-depth", "omit"]
    ].map(([line, column, reference, input, category]) => ({
      category,
      column,
      file,
      input,
      line,
      reference
    }));
    const diagnostics = identifiers(failing.stderr);
    assert.equal(diagnostics.length, expected.length, failing.stderr);
    assert.deepEqual(
      new Set(diagnostics.map((entry) => JSON.stringify(entry))),
      new Set(expected.map((entry) => JSON.stringify(entry)))
    );

    const listing = await run(["--metadata"]);
    assert.equal(listing.exitCode, 0, listing.stderr);
    assert.match(
      listing.stdout,
      /\bactions\/checkout@v7 repository contextual\b/u
    );

    writeFileSync(
      file,
      `jobs:
  first:
    steps: &steps
      - &step
        &uses uses: actions/checkout@v7
        &with with: &inputs
          &clean clean: &enabled true
      - ? *uses
        : actions/checkout@v7
        ? *with
        :
          ? *clean
          : *enabled
  second:
    steps: *steps
`
    );
    const aliased = await run([file]);
    assert.equal(aliased.exitCode, 1, aliased.stderr);
    const aliasDiagnostics = identifiers(aliased.stderr);
    assert.deepEqual(
      aliasDiagnostics.toSorted((first, second) => first.line - second.line),
      [
        {
          category: "hand-edit",
          column: 18,
          file,
          input: "clean",
          line: 7,
          reference: "actions/checkout@v7"
        },
        {
          category: "hand-edit",
          column: 13,
          file,
          input: "clean",
          line: 13,
          reference: "actions/checkout@v7"
        },
        {
          category: "hand-edit",
          column: 12,
          file,
          input: "clean",
          line: 15,
          reference: "actions/checkout@v7"
        },
        {
          category: "hand-edit",
          column: 12,
          file,
          input: "clean",
          line: 15,
          reference: "actions/checkout@v7"
        }
      ]
    );
    const reportedLines = new Set(
      Array.from(
        aliased.stderr.matchAll(/:(?<line>\d+):\d+\b/gu),
        ({ groups }) => Number(groups?.line)
      )
    );
    assert.deepEqual(reportedLines, new Set([3, 6, 7, 10, 12, 13, 15]));
  });

  await test("R35 compares explicitly tagged workflow inputs as Actions scalars", async (context) => {
    const directory = mkdtempSync(path.join(tmpdir(), "workflow-tags-"));
    context.after(() => {
      rmSync(directory, { force: true, recursive: true });
    });
    const file = path.join(directory, "probe.yml");
    writeFileSync(
      file,
      `name: Tagged workflow inputs
on: push
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          clean: !!bool TRUE
          filter: !!null null
          fetch-depth: !!float 1
      - uses: actions/checkout@v7
        with:
          fetch-depth: !!int 0x1
          sparse-checkout: !!null
      - uses: actions/checkout@v7
        with:
          clean: !!bool false
          filter: !!str null
          fetch-depth: !!float 1.0000000000000051
      - uses: actions/checkout@v7
        with:
          clean: !!bool "true"
          filter: !unknown ""
          fetch-depth: !!float 0x1
`
    );

    const result = await run([file]);
    assert.equal(result.exitCode, 1, result.stderr);
    const diagnostics = identifiers(result.stderr);
    assert.deepEqual(
      diagnostics.toSorted((first, second) => first.line - second.line),
      [
        [9, "clean"],
        [10, "filter"],
        [11, "fetch-depth"],
        [14, "fetch-depth"],
        [15, "sparse-checkout"]
      ].map(([line, input]) => ({
        category: "omit",
        column: 11,
        file,
        input,
        line,
        reference: "actions/checkout@v7"
      }))
    );
  });

  await test("R35 compares local action defaults only from a proven workflow revision", async (context) => {
    const directory = mkdtempSync(path.join(tmpdir(), "workflow-revision-"));
    context.after(() => {
      rmSync(directory, { force: true, recursive: true });
    });
    mkdirSync(path.join(directory, "local"));
    mkdirSync(path.join(directory, ".github", "workflows"), {
      recursive: true
    });
    const file = path.join(directory, ".github", "workflows", "probe.yml");
    writeFileSync(
      path.join(directory, "local", "action.yml"),
      `name: Local action
inputs:
  workflow-midpoint:
    default: 1234567890123440
  metadata-midpoint:
    default: !!int 1234567890123445
  upper-neighbor:
    default: 1234567890123450
  radix:
    default: -1
  tagged-bool:
    default: !!bool True
  tagged-null:
    default: !!null ~
runs:
  using: composite
  steps: []
`
    );
    writeFileSync(
      file,
      `name: Local action
on: push
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: ./local
        with:
          workflow-midpoint: !!float 1234567890123445
          metadata-midpoint: 1234567890123440
          upper-neighbor: 1234567890123445
          radix: 0xffffffff
          tagged-bool: true
          tagged-null: ""
      - uses: ./unavailable
        with:
          mode: test
  replaced:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          ref: another-revision
      - uses: ./local
        with:
          workflow-midpoint: 1234567890123445
  unknown:
    runs-on: ubuntu-latest
    steps:
      - run: echo arbitrary-step
      - uses: ./local
        with:
          workflow-midpoint: 1234567890123445
`
    );
    gitFixture(directory, "init", "--quiet", "--template=");
    gitFixture(directory, "add", ".");
    gitFixture(
      directory,
      "-c",
      "user.name=Workflow test",
      "-c",
      "user.email=workflow@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "-m",
      "Record workflow fixture"
    );
    const result = await run([file], {
      ...process.env,
      GIT_DIR: path.join(directory, "unrelated.git")
    });
    assert.equal(result.exitCode, 1, result.stderr);
    const diagnostics = identifiers(result.stderr);
    assert.deepEqual(
      diagnostics.toSorted((first, second) => first.line - second.line),
      [
        {
          category: "omit",
          column: 11,
          file,
          input: "workflow-midpoint",
          line: 10,
          reference: "./local"
        },
        {
          category: "omit",
          column: 11,
          file,
          input: "metadata-midpoint",
          line: 11,
          reference: "./local"
        },
        {
          category: "omit",
          column: 11,
          file,
          input: "radix",
          line: 13,
          reference: "./local"
        },
        {
          category: "omit",
          column: 11,
          file,
          input: "tagged-bool",
          line: 14,
          reference: "./local"
        },
        {
          category: "omit",
          column: 11,
          file,
          input: "tagged-null",
          line: 15,
          reference: "./local"
        }
      ]
    );
  });
});
