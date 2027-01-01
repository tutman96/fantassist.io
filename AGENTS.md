<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Fantassist Project Instructions

## Development Workflow

- Use the Next.js development server and its live reload during implementation.
- Keep one development server running across ordinary source edits. Do not kill or restart it after code changes that Next.js can hot reload.
- Restart the server only when required by dependency, environment, Next.js configuration, build-mode, or server-process changes.
- Prefer focused tests at high-risk boundaries such as storage compatibility, scene-engine commands, renderer output, and deployment routing. Do not pursue exhaustive UI unit coverage solely for theoretical completeness.

## Browser Verification

- Use `agent-browser` for automated interaction checks when browser verification is useful.
- Avoid screenshots unless visual correctness specifically needs image inspection or the user requests one.
- For ordinary UI changes, verify behavior and accessibility structure programmatically, then give the user the route and concise steps for final visual approval.

## Architecture Boundaries

- Read `docs/v2-rebuild-plan.md` and the relevant `docs/adr` record before architectural work.
- React belongs in `src/app`, `src/features`, and `src/components` only.
- `src/engine` owns scene state, commands, previews, and history. It must not import React.
- `src/renderer` owns vgpu resources, render plans, and WGSL passes. It must not import React or IndexedDB.
- React may attach a renderer to a canvas but may not compose scene pixels or mutate scene objects.
- Editor and output profiles must share render-plan and shader implementations.
- Run `npm run check` after renderer or application changes.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
