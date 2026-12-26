import { readFile } from "node:fs/promises";

import { expect, test } from "playwright/test";

test.use({ offline: true });

const viewer = new URL(
  "../apps/mcp/resources/viewer/behavior.html",
  import.meta.url
);
const sequence = `<< ${Array.from({ length: 50 }, (_, index) => index + 1).join(",\n   ")} >>`;

const initialViolation = {
  exitCode: 12,
  failed: true,
  stdout: `@!@!@STARTMSG 2107:1 @!@!@
Invariant Safety is violated by the initial state:
x = ${sequence}

@!@!@ENDMSG 2107 @!@!@
`
};

const sampledBehavior = {
  exitCode: 0,
  failed: false,
  behavior: String.raw`---- MODULE behavior_0_0 ----
STATE_1 ==
/\ x = ${sequence}
/\ z = 0

STATE_2 ==
/\ x = ${sequence}
/\ z = 1

====
`
};

const numberedCounterexample = {
  exitCode: 12,
  failed: true,
  stdout: String.raw`@!@!@STARTMSG 2217:4 @!@!@
1: <Initial predicate>
/\ x = ${sequence}
/\ z = 0

@!@!@ENDMSG 2217 @!@!@
@!@!@STARTMSG 2217:4 @!@!@
2: <Next>
/\ x = ${sequence}
/\ z = 1

@!@!@ENDMSG 2217 @!@!@
`
};

// Trace messages from TLC 1.8.0 checking eventual x = 2 for a fair 0/1 toggle.
const loopCounterexample = {
  exitCode: 13,
  failed: true,
  stdout: `@!@!@STARTMSG 2217:4 @!@!@
1: <Initial predicate>
x = 0

@!@!@ENDMSG 2217 @!@!@
@!@!@STARTMSG 2217:4 @!@!@
2: <Next line 5, col 9 to line 5, col 18 of module Loop>
x = 1

@!@!@ENDMSG 2217 @!@!@
@!@!@STARTMSG 2122:4 @!@!@
1: Back to state: <Next line 5, col 9 to line 5, col 18 of module Loop>

@!@!@ENDMSG 2122 @!@!@
`
};

const cases = [
  {
    name: "an initial invariant violation",
    result: initialViolation,
    heading: "Counterexample",
    states: 1
  },
  {
    name: "a sampled behavior",
    result: sampledBehavior,
    heading: "Sampled behavior",
    states: 2
  },
  {
    name: "a TLC 1.8 behavior with action locations",
    result: {
      ...sampledBehavior,
      behavior: sampledBehavior.behavior
        .replace(
          "STATE_1",
          String.raw`\* <Init line 4, col 9 to line 4, col 13 of module Counter>
STATE_1`
        )
        .replace(
          "STATE_2",
          String.raw`\* <Next line 5, col 9 to line 5, col 24 of module Counter>
STATE_2`
        )
    },
    heading: "Sampled behavior",
    states: 2
  },
  {
    name: "a numbered counterexample",
    result: numberedCounterexample,
    heading: "Counterexample",
    states: 2
  }
];

const resultFile = (result: Record<string, unknown>) => ({
  buffer: Buffer.from(
    JSON.stringify({
      signal: null,
      stdout: "",
      stderr: "",
      truncated: false,
      ...result
    })
  ),
  mimeType: "application/json",
  name: "result.json"
});

// State frames captured from the installed CLI using TLC 1.8.0 with -tool -difftrace.
const diffCounterexample = {
  exitCode: 13,
  failed: true,
  stdout: String.raw`@!@!@STARTMSG 2217:4 @!@!@
1: <Initial predicate>
/\ x = 0
/\ y = 7

@!@!@ENDMSG 2217 @!@!@
@!@!@STARTMSG 2217:4 @!@!@
2: <Next line 5, col 9 to line 5, col 33 of module Loop>
/\ x = 1

@!@!@ENDMSG 2217 @!@!@
@!@!@STARTMSG 2122:4 @!@!@
1: Back to state: <Next line 5, col 9 to line 5, col 33 of module Loop>

@!@!@ENDMSG 2122 @!@!@
`
};

test("carries values only for an opted-in TLC -difftrace import", async ({
  page
}) => {
  await page.goto(viewer.href);
  const input = page.getByLabel("TLC result (.json)");
  const compressed = page.getByRole("checkbox", {
    name: /Import as -difftrace/u
  });
  const next = page.getByRole("button", { name: "Next", exact: true });
  const y = page.getByRole("row", { name: /^y\b/u });
  await input.setInputFiles(resultFile(diffCounterexample));
  await next.click();
  await expect(y.getByRole("cell")).toHaveText(["7", "Missing"]);

  await compressed.check();
  await input.setInputFiles(resultFile(diffCounterexample));
  await expect(compressed).not.toBeChecked();
  await expect(y.getByRole("cell")).toHaveText(["—", "7"]);
  await page.getByRole("button", { name: "Pin reference" }).click();
  await next.click();
  await expect(y.getByRole("cell")).toHaveText(["7", "7"]);
  await page.getByLabel("Variable", { exact: true }).selectOption("y");
  await expect(
    page.getByRole("button", { name: "Previous change" })
  ).toBeDisabled();
  await page.getByLabel("Changed only").check();
  await expect(y).toHaveCount(0);
  await expect(page.getByRole("row", { name: /^x\b/u })).toHaveCount(1);
});

test("preserves unknown values and refuses incomplete TLC -difftrace frames", async ({
  page
}) => {
  await page.goto(viewer.href);
  const compressed = page.getByRole("checkbox", {
    name: /Import as -difftrace/u
  });
  const input = page.getByLabel("TLC result (.json)");
  const y = page.getByRole("row", { name: /^y\b/u });
  await compressed.check();
  await input.setInputFiles(
    resultFile({
      ...diffCounterexample,
      stdout: diffCounterexample.stdout
        .replace(
          String.raw`/\ y = 7
`,
          ""
        )
        .replace(
          String.raw`/\ x = 1`,
          String.raw`/\ x = 1
/\ y = 7`
        )
    })
  );
  await expect(y).toHaveCount(0);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(y.getByRole("cell")).toHaveText(["Missing", "7"]);

  await compressed.check();
  await input.setInputFiles(
    resultFile({
      ...diffCounterexample,
      stdout: diffCounterexample.stdout.replace(
        /@!@!@ENDMSG 2217 @!@!@\n@!@!@STARTMSG 2122[\s\S]*$/u,
        ""
      )
    })
  );
  await expect(
    page.getByRole("heading", { name: "Violation without a readable trace" })
  ).toBeVisible();
  await expect(page.getByRole("table")).toBeHidden();

  await compressed.check();
  await input.setInputFiles(
    resultFile({ ...diffCounterexample, truncated: true })
  );
  await expect(
    page.getByRole("heading", { name: "Diagnostic failure" })
  ).toBeVisible();
  await expect(page.getByRole("table")).toBeHidden();
});

for (const { name, result, heading, states } of cases) {
  test(`imports the complete multiline value in ${name}`, async ({ page }) => {
    await page.goto(viewer.href);
    await page
      .getByLabel("TLC result (.json)")
      .setInputFiles(resultFile(result));
    await expect(page.getByRole("heading", { level: 2 })).toHaveJSProperty(
      "textContent",
      heading
    );
    const rows = page
      .getByRole("table", { name: "Variable values" })
      .getByRole("row");
    const x = rows.filter({
      has: page.getByRole("rowheader", { name: "x", exact: true })
    });
    await expect(x.getByRole("cell").last()).toHaveJSProperty(
      "textContent",
      sequence
    );
    if (states === 2) {
      await page.getByRole("button", { name: "Next", exact: true }).click();
      expect(await x.getByRole("cell").allTextContents()).toEqual([
        sequence,
        sequence
      ]);
      const z = rows.filter({
        has: page.getByRole("rowheader", { name: /^z/u })
      });
      expect(await z.getByRole("cell").allTextContents()).toEqual(["0", "1"]);
    }
  });
}

test("distinguishes a STATE_ variable from sampled state headers", async ({
  page
}) => {
  await page.goto(viewer.href);
  await page.getByLabel("TLC result (.json)").setInputFiles(
    resultFile({
      ...sampledBehavior,
      behavior: `---- MODULE behavior_0_0 ----
STATE_1 ==
STATE_count = 0

STATE_2 ==
STATE_count = 1

====`
    })
  );
  await page.getByRole("button", { name: "Next change" }).click();
  const row = page.getByRole("row", { name: /STATE_count/u });
  expect(await row.getByRole("cell").allTextContents()).toEqual(["0", "1"]);
});

test("shows why TLC could not return a sampled behavior", async ({ page }) => {
  await page.goto(viewer.href);
  const input = page.getByLabel("TLC result (.json)");
  await input.setInputFiles(resultFile(sampledBehavior));
  const table = page.getByRole("table", { name: "Variable values" });
  await expect(table).toBeVisible();
  const behaviorError =
    "Behavior must be a nonempty regular file of at most 2 MiB";
  await input.setInputFiles(
    resultFile({ exitCode: 0, failed: true, behaviorError })
  );
  const diagnostic = page.getByRole("region", { name: "Diagnostic failure" });
  await expect(diagnostic.getByText(behaviorError)).toBeVisible();
  await expect(table).toBeHidden();
});

test("compares earlier states with a pinned loop state and restores adjacent changes", async ({
  page
}) => {
  await page.goto(viewer.href);
  const literal = '"<b>pending</b>"';
  await page.getByLabel("TLC result (.json)").setInputFiles(
    resultFile({
      ...numberedCounterexample,
      exitCode: 13,
      stdout:
        numberedCounterexample.stdout +
        String.raw`@!@!@STARTMSG 2217:4 @!@!@
3: <Next>
/\ x = ${sequence}
/\ y = ${literal}

@!@!@ENDMSG 2217 @!@!@
@!@!@STARTMSG 2122:4 @!@!@
2: Back to state
@!@!@ENDMSG 2122 @!@!@
`
    })
  );
  const pin = page.getByRole("button", { name: "Pin reference" });
  const next = page.getByRole("button", { name: "Next", exact: true });
  const previous = page.getByRole("button", { name: "Previous", exact: true });
  const rows = page.getByRole("row");
  const y = rows.filter({ has: page.getByRole("rowheader", { name: /^y/u }) });
  const z = rows.filter({ has: page.getByRole("rowheader", { name: /^z/u }) });
  await pin.press("Enter");
  await next.press("Enter");
  await next.press("Enter");
  await page.getByRole("checkbox", { name: "Changed only" }).press("Space");
  await expect(page.getByRole("rowheader")).toHaveCount(2);
  await expect(page.getByText("0 changes between states")).toBeVisible();
  await expect(y.getByRole("cell")).toHaveText(["Missing", literal]);
  await expect(z.getByRole("cell")).toHaveText(["0", "Missing"]);
  await pin.press("Enter");
  await previous.press("Enter");
  await previous.press("Enter");
  await expect(
    page.getByRole("columnheader", { name: "Reference (state 3)" })
  ).toBeVisible();
  await expect(y.getByRole("cell")).toHaveText([literal, "Missing"]);
  await expect(z.getByRole("cell")).toHaveText(["Missing", "0"]);
  await next.press("Enter");
  await page.getByRole("button", { name: "Clear reference" }).press("Enter");
  await expect(
    page.getByRole("columnheader", { name: "Previous" })
  ).toBeVisible();
  await expect(page.getByRole("rowheader")).toHaveCount(1);
  await expect(z.getByRole("cell")).toHaveText(["0", "1"]);
  await expect(
    page.getByText("The counterexample loops back to state 2.")
  ).toBeVisible();
});

test("jumps to adjacent transitions of a sparse variable independently of the reference", async ({
  page
}) => {
  await page.goto(viewer.href);
  const states = Array.from({ length: 10_000 }, (_, index) => {
    const flag = index >= 2500 && index < 9999 ? "\n/\\ flag = TRUE" : "";
    return `STATE_${index + 1} ==\n/\\ tick = ${index}${flag}`;
  });
  await page.getByLabel("TLC result (.json)").setInputFiles(
    resultFile({
      ...sampledBehavior,
      behavior: `---- MODULE behavior_0_0 ----\n${states.join("\n\n")}\n====\n`
    })
  );
  const state = page.getByRole("spinbutton", { name: "State" });
  const variable = page.getByRole("combobox", { name: "Variable" });
  const back = page.getByRole("button", { name: "Previous change" });
  const forward = page.getByRole("button", { name: "Next change" });
  await page.getByRole("button", { name: "Pin reference" }).press("Enter");
  await variable.selectOption({ label: "flag" });
  await expect(back).toBeDisabled();
  await forward.press("Enter");
  await expect(state).toHaveValue("2501");
  await expect(back).toBeDisabled();
  await forward.press("Enter");
  await expect(state).toHaveValue("10000");
  await expect(forward).toBeDisabled();
  await expect(
    page.getByText("2 changes between states (matches reference again)")
  ).toBeVisible();
  await back.press("Enter");
  await expect(state).toHaveValue("2501");
  await variable.selectOption({ label: "tick" });
  await back.press("Enter");
  await expect(state).toHaveValue("2500");
  await state.fill("10001");
  await state.press("Tab");
  await expect(state).toHaveValue("2500");
});

test("drops references on replacement and hides stale comparisons on invalid input", async ({
  page
}) => {
  await page.goto(viewer.href);
  const input = page.getByLabel("TLC result (.json)");
  const pin = page.getByRole("button", { name: "Pin reference" });
  await input.setInputFiles(resultFile(sampledBehavior));
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await pin.click();
  await input.setInputFiles(resultFile(numberedCounterexample));
  await expect(
    page.getByRole("heading", { name: "Counterexample" })
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Previous" })
  ).toBeVisible();
  await pin.click();
  await input.setInputFiles(
    resultFile({
      ...sampledBehavior,
      behavior: sampledBehavior.behavior.replace("z = 1", "x = 1")
    })
  );
  await expect(
    page.getByRole("heading", { name: "Diagnostic failure" })
  ).toBeVisible();
  await expect(page.getByRole("table")).toBeHidden();
  await expect(pin).toBeHidden();
});

const shareCases = [
  {
    action: "navigate",
    error: false,
    status: "State 1 shared with this thread."
  },
  {
    action: "navigate",
    error: true,
    status: "The host could not share state 1."
  },
  {
    action: "stay",
    error: false,
    status: "State 2 shared with this thread."
  },
  {
    action: "difftrace",
    error: false,
    status: "State 2 shared with this thread."
  },
  { action: "clear", error: false, status: "" },
  {
    action: "timeout",
    error: false,
    status: "The host did not confirm sharing state 1."
  },
  { action: "replace", error: true, status: "TLC result loaded." }
] as const;

for (const { action, error, status } of shareCases) {
  const title =
    action === "timeout"
      ? "shares a state when the host does not reply"
      : `shares a state and handles the ${error ? "error" : "success"} reply after ${action}`;
  test(title, async ({ page }) => {
    if (action === "timeout") {
      await page.clock.install();
    }
    const html = await readFile(viewer, "utf-8");
    await page.evaluate(
      (source) => {
        const request = document.createElement("pre");
        const iframe = document.createElement("iframe");
        iframe.sandbox.add("allow-scripts");
        window.addEventListener(
          "message",
          (
            event: MessageEvent<{
              id: number;
              method: string;
              params?: { content: { type: string; text: string }[] };
            }>
          ) => {
            if (event.source === iframe.contentWindow) {
              if (event.data.method === "ui/initialize") {
                iframe.contentWindow?.postMessage(
                  {
                    jsonrpc: "2.0",
                    id: event.data.id,
                    result: {
                      hostCapabilities: { updateModelContext: { text: {} } }
                    }
                  },
                  "*"
                );
              } else if (event.data.method === "ui/update-model-context") {
                request.dataset.id = String(event.data.id);
                request.textContent = JSON.stringify(
                  event.data.params?.content.map(({ type, text }) => ({
                    type,
                    data: JSON.parse(text) as unknown
                  }))
                );
              }
            }
          }
        );
        iframe.srcdoc = source;
        document.body.append(request, iframe);
      },
      html.replace("</body>", "<script>connectViewer();</script></body>")
    );
    const app = page.frameLocator("iframe");
    const input = app.getByLabel("TLC result (.json)");
    const next = app.getByRole("button", { name: "Next", exact: true });
    const share = app.getByRole("button", { name: "Share selected state" });
    const feedback = app.locator("#status");
    const compressed = action === "difftrace";
    const second = compressed || action === "stay";
    if (compressed) {
      await app
        .getByRole("checkbox", { name: /Import as -difftrace/u })
        .check();
    }
    const ordinaryExample =
      action === "timeout" ? loopCounterexample : sampledBehavior;
    const example = compressed ? diffCounterexample : ordinaryExample;
    await input.setInputFiles(resultFile(example));
    if (second) {
      await next.click();
    }
    await share.click();
    const hostRequest = page.locator("pre[data-id]");
    await hostRequest.waitFor();
    const id = Number(await hostRequest.getAttribute("data-id"));
    const content: unknown = JSON.parse(
      (await hostRequest.textContent()) ?? ""
    );
    const ordinaryVariables =
      action === "timeout"
        ? { x: "0" }
        : { x: sequence, z: action === "stay" ? "1" : "0" };
    expect(content).toEqual([
      {
        type: "text",
        data: {
          kind:
            example === sampledBehavior ? "Sampled behavior" : "Counterexample",
          state: second ? 2 : 1,
          variables: compressed ? { x: "1", y: "7" } : ordinaryVariables
        }
      }
    ]);
    if (action === "navigate") {
      await next.click();
      await expect(app.locator("#position")).toHaveValue("2");
    } else if (action === "clear") {
      await app.getByRole("button", { name: "Clear", exact: true }).click();
    } else if (action === "replace") {
      await input.setInputFiles(resultFile(numberedCounterexample));
      await app.getByRole("heading", { name: "Counterexample" }).waitFor();
    }
    if (action === "timeout") {
      await expect(share).toBeDisabled();
      await page.clock.runFor(15_000);
      await expect(share).toBeEnabled();
      await expect(feedback).toHaveText(status);
      await next.click();
      await share.click();
      await expect(hostRequest).toHaveAttribute("data-id", String(id + 1));
    }
    const replies = [
      {
        jsonrpc: "2.0",
        id,
        ...(error
          ? { error: { code: -32_000, message: "Rejected" } }
          : { result: {} })
      }
    ];
    if (action === "timeout") {
      replies.push({ jsonrpc: "2.0", id: id + 1, result: {} });
    }
    await page
      .locator("iframe")
      .evaluate((iframe: HTMLIFrameElement, messages) => {
        for (const reply of messages) {
          iframe.contentWindow?.postMessage(reply, "*");
        }
      }, replies);
    await expect(app.locator("#share")).toBeEnabled();
    await expect(feedback).toHaveJSProperty(
      "textContent",
      action === "timeout" ? "State 2 shared with this thread." : status
    );
  });
}
