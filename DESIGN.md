# Design

The TLC Behavior Viewer is an offline data inspector, not a modeling environment.
Use [Carbon](https://carbondesignsystem.com/) as the primary reference for data comparison, [spacing](https://carbondesignsystem.com/elements/spacing/overview/) and semantic color roles.
Keep the existing blue accent, the browser's native canvas colors and the viewer's self-contained document.

## Layout and controls

- Use the spacing, color, radius and control-size tokens in `apps/mcp/resources/viewer/behavior.html`.
- Group state navigation, variable jumps and reference options in one control surface.
- Keep the Previous and Current columns visible side by side and preserve complete multiline values even at narrow widths.
- Identify changed rows with their text label and accent treatment.
- Use accessible labels, native controls, a visible focus indicator and 44px-high action targets at default text size.
- Keep file import and sharing explicit.
  Do not transmit loaded values or add remote dependencies.

## Review

Open the actual offline viewer and load a representative saved TLC result in wide, tablet and narrow panes in both color schemes.
Inspect navigation, reference comparison, changed-only filtering, complete values and keyboard interaction.
Run `bun run check:test:viewer` for the existing consumer behavior checks.
