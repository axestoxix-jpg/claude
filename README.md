# UPWARD — Summit Together

A 3D co-op climbing and physics adventure prototype for up to 20 players. It runs as a normal browser game for early testing and includes the Discord Embedded App SDK hook for Activity integration.

> **[▶ RUN UPWARD — START A 5-HOUR TEST SESSION](https://github.com/axestoxix-jpg/claude/actions/workflows/preview.yml)**
>
> Open that page, select **Run workflow** (top-right), choose the `main` branch, then press the green **Run workflow** button. If GitHub shows an **Enable Actions** prompt, enable Actions first.

## Current prototype features

- Three.js environment with procedural sky lighting, fog, PBR-style procedural terrain maps, terrain cracks, rocks, vegetation, and adjustable rendering quality.
- Rapier 3D physics for the local explorer and movable supply crates.
- PC keyboard/mouse controls and touchscreen joystick/buttons.
- Shared room multiplayer over WebSockets, capped at 20 players per room.
- Food and drink pickups, personal backpack, and nearby-player backpack inspection.
- Camera sensitivity, music volume/on-off, and graphics presets saved locally.
- Express server, health endpoint, optional Discord OAuth token exchange.
- GitHub Actions build validation and a manually launched 5-hour public preview tunnel.

## Run locally on your laptop

Install Node.js 22 or newer, then run:

    npm install
    npm run dev

Open http://localhost:5173. The web client uses Vite and proxies WebSocket/API requests to the game server on port 3000.

For a production-style run:

    npm run build
    npm start

Then open http://localhost:3000.

## Run a 5-hour GitHub test

1. Click the **Run UPWARD** link at the top of this README.
2. Click **Run workflow** at the top-right of the workflow page.
3. Select the `main` branch and press the green **Run workflow** button.
4. Open the new run and wait for the **Publish temporary test URL** step.
5. Open the `trycloudflare.com` URL from the run summary on your PC or phone.
6. The run stops automatically after five hours. Start a new run for another session.

If the Run workflow control is missing, confirm GitHub Actions is enabled for the repository and that you are signed in with permission to run workflows. The workflow includes `workflow_dispatch`, which enables manual runs.

This is a temporary test server, not permanent hosting. The public tunnel URL changes when a new run starts. Anyone with the URL can reach the prototype, so do not put private data in test rooms.

## Discord Activity setup

The game can run in standalone mode without Discord credentials. To make it launch inside Discord:

1. Create an application in the Discord Developer Portal and enable Activities.
2. Add the hosted HTTPS URL to the Activity URL mappings and configure the Activity Entry Point.
3. Add the application client ID as the Vite build variable VITE_DISCORD_CLIENT_ID.
4. Add the OAuth client secret as a GitHub Actions repository secret named DISCORD_CLIENT_SECRET.
5. Re-run the preview workflow and test from Discord desktop and mobile.

The OAuth client secret must only be stored as a repository secret. Never commit it to this repository.

## Controls

| Action | PC | Mobile |
|---|---|---|
| Move | WASD | Left joystick |
| Camera | Mouse drag / pointer lock | Swipe right side |
| Jump | Space | JUMP |
| Grab / collect | E | GRAB |
| Inspect nearby explorer bag | F | BAG |

## Performance design

The app defaults to Auto quality. It clamps device pixel ratio, shares procedural materials, limits dynamic shadow work, and avoids always-on screen-space post-processing in the mobile baseline. High quality increases shadow resolution and surface detail. Performance mode reduces render scale and shadow cost.

The production build splits Three.js, Rapier, and the Discord SDK into separate vendor chunks to avoid one oversized JavaScript bundle. A stable 60 FPS target depends on the actual phone/PC GPU, browser, battery saver, thermal state, scene complexity, and Discord client. Use the in-game FPS display and test on the actual devices; the project does not claim every device will hold 60 FPS.

## Multiplayer scope

The current server provides shared rooms, presence, movement snapshots, shared pickup state, and bag inspection. It is a prototype foundation—not yet a finished commercial-grade authoritative physics server. For a public release, add Discord session validation, anti-cheat/server-authoritative movement, rate limits, persistent accounts, and moderation/report controls.

## Research references

- Discord Activities: https://docs.discord.com/developers/activities/overview
- Discord Activity lifecycle and launch: https://docs.discord.com/developers/activities/how-activities-work
- Discord Embedded App SDK: https://www.npmjs.com/package/@discord/embedded-app-sdk
- Three.js PBR materials: https://threejs.org/docs/pages/MeshStandardMaterial.html
- React Three Fiber performance guidance: https://r3f.docs.pmnd.rs/advanced/scaling-performance
- Three.js shadow costs: https://threejs.org/manual/pages/shadows.html
- Rapier fixed timestep guidance: https://rapier.rs/docs/user_guides/javascript/integration_parameters/
- Community performance discussions: https://www.reddit.com/r/threejs/
- Discord Activity walkthrough: https://www.youtube.com/watch?v=5kpcOTfRhOE
- Three.js optimization walkthrough: https://www.youtube.com/watch?v=dc5iJVInpPY
