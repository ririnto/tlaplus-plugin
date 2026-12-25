---
name: frontend-design
description: Design and review the TLC Behavior Viewer interface.
---

# Frontend design

Read the root `DESIGN.md` and the token source in `apps/mcp/resources/viewer/behavior.html` before editing UI.
Apply Modern Web Guidance to changed web platform behavior.
Reuse the viewer's tokens and native controls, preserving the offline document and explicit sharing behavior.
Inspect the actual viewer in wide, tablet and narrow panes in both color schemes with imported traces.
Fix observed layout or interaction defects, repeat the review and run `bun run check:test:viewer`.
