# Inspect a TLC behavior

## Open the viewer offline

From a checkout, open [`apps/mcp/resources/viewer/behavior.html`](../apps/mcp/resources/viewer/behavior.html) as a local file in your browser.
In a project with `@tlaplus-plugin/mcp` installed, export the viewer with the MCP command.

```sh
npm exec --offline -- tlaplus-mcp --behavior-viewer > behavior.html
```

Open the exported `behavior.html` as a local file in your browser.

## Load a saved TLC result

1. Run the TLC tool for the result you want to inspect.
   - For a bounded behavior, call `tlaplus_mcp_tlc_explore` with the absolute path to your model and, if needed, its configuration.
     - Set `behaviorLength` to the desired bound.
   - For a counterexample, call `tlaplus_mcp_tlc_check` with `extraOpts` set to `["-tool"]`.
2. Save the JSON object from the response's `content[0].text` as a `.json` file.
3. Choose the file in the viewer.
4. Use **Previous**, **Next**, or the **State** field to inspect a state and compare its variables with the preceding state.

A sampled behavior is one bounded simulation.
A counterexample contains a trace for a violation TLC found during model checking.
For diagnostic failures, use the original tool response to see TLC's messages.
The viewer displays variable names and values as TLC printed them.
For a counterexample exported with `-tool -difftrace`, select **Import as -difftrace** before choosing the file.
Use this option for traces that show plain state variables without a custom `VIEW` or `ALIAS`.
The viewer carries known values forward when TLC omits them from the next state.
A variable stays **Missing** until the trace first supplies its value.
The option resets after each import.
It leaves out file names, source locations, and log text from the response metadata.

Each browser tab keeps its own result in memory.
Use **Clear** or close the tab to discard it.

## Compare two states

1. Go to the state you want to use as a baseline and choose **Pin reference**.
2. Enter another state number in **State**.
   The reference column stays fixed even when you move to an earlier state.
3. Select **Changed only** to hide matching values.
   **Missing** means the variable does not appear in that state.
4. Choose **Clear reference** to compare each state with its predecessor again.

## Find when a variable changed

Choose a **Variable** and use **Next change** or **Previous change**.
Each jump lands on a state where the variable appeared, disappeared, or changed value since the preceding state.
The first state has no predecessor.
The buttons stop at the ends of the trace, even if TLC reports a loop.

For example, suppose a counter reads 0, 1, 1, 0.
Pin state 1 and jump forward twice to reach states 2 and 4.
At state 4 the counter matches the reference, so **Changed only** hides it.
The change count still shows two changes between the states.
A variable that stayed constant shows zero.
Clear the reference to see the change from 1 to 0.

Loading another file or choosing **Clear** resets the comparison.

## Open the viewer in an MCP host

Set `TLAPLUS_BEHAVIOR_VIEWER=1` in the server process environment to expose the viewer as a [thread entrypoint](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint).
If the host supports thread entrypoints, open **TLC Behavior Viewer** in the current thread.
The tab starts empty and accepts the same saved JSON files.
Run TLC separately by selecting the model and configuration in the TLC tool.

When the host supports sharing text with the thread, **Share selected state** sends the selected state number and all its variables, including those hidden by **Changed only**.
If the host has not acknowledged the request after 15 seconds, the viewer reports that sharing was unconfirmed and allows another attempt.
Opening the tab, loading a file, and stepping through states leave the thread context untouched.
The host manages any state you already shared when you clear or close the viewer.
