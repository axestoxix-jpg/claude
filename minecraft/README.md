# Nebula Network — Fabric 1.21.11 test server

This is separate from the UPWARD browser game in the repository. It starts manually through GitHub Actions for temporary testing; it is not 24/7 hosting.

## One-time setup

1. Open repository **Settings → Secrets and variables → Actions → New repository secret**.
2. Create a Playit agent secret privately in your Playit account. Add it to GitHub as PLAYIT_SECRET. Never place the value in a committed file, workflow, issue, or chat.
3. In Playit, create a Minecraft Java TCP tunnel whose local target is 127.0.0.1 and port is 25565. Do this once; the agent secret reconnects that agent in later sessions.
4. Open **Actions → Minecraft Fabric test server → Run workflow**.
5. Tick the EULA confirmation and select a session length (maximum 285 minutes).
6. When the run starts, copy the public hostname and port from your Playit dashboard and use them in Minecraft Java Edition.

The repository is public. The workflow intentionally does not print a one-time Playit claim URL to public Actions logs. A reader of public logs could otherwise claim the agent. Use a private agent secret instead.

## Add mods

Put server-compatible Fabric 1.21.11 mod JAR files in minecraft/mods/ and commit them. Put mod configuration files in minecraft/config/. Do not add client-only mods. Add Fabric API to minecraft/mods/ if a mod requires it, using the compatible server version.

The workflow copies committed JAR files into the runtime mods folder at each startup. Removing a JAR from minecraft/mods/ removes it on the next run. Generated configs remain in cached runtime data unless replaced by a committed config.

## World persistence and cache checks

The workflow restores minecraft/data/ before server startup and writes it back to the Actions cache after a graceful server shutdown. This includes the world, player data, server properties, generated mod configs, and Fabric libraries. A manifest verifies file sizes and SHA-256 fingerprints before startup and after saving. Small files are hashed fully; larger files use first/last 64 KiB plus file size to keep checks reasonably fast.

GitHub Actions cache is not a permanent backup. Cache entries can be evicted, and a forced runner cancellation can interrupt a save. Keep independent backups of any world you care about. Cache restore/save is a best-effort convenience, not guaranteed storage.

## Defaults

- Minecraft 1.21.11; latest stable Fabric loader is resolved from Fabric metadata on each run.
- Java 21, online-mode authentication enabled.
- TCP port 25565, view distance 6, simulation distance 4, maximum 10 players.
- Java heap maximum 4 GB.
- Session choices: 60, 120, 180, 240, or 285 minutes.

The workflow checks local TCP readiness and monitors the Minecraft and Playit processes. A running Playit agent does not prove a public tunnel has been created or is reachable. Check the tunnel status and endpoint in the Playit dashboard. Optional repository variable PLAYIT_TUNNEL_ADDRESS adds your configured endpoint to the run summary.

## EULA

The workflow requires the person launching it to confirm they have read and agree to the Minecraft EULA. Review it at https://www.minecraft.net/eula.
