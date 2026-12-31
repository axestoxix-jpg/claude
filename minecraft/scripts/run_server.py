#!/usr/bin/env python3
"""Run Fabric and the Playit agent together; save world data on graceful shutdown."""
from __future__ import annotations
import json, os, pathlib, shutil, signal, socket, subprocess, sys, threading, time

BASE = pathlib.Path(__file__).resolve().parents[1]
DATA, MODS, CONFIG = BASE / "data", BASE / "mods", BASE / "config"
LOGS = DATA / "logs"
PORT = 25565
STOP_REQUESTED = False


def request_stop(_signum, _frame):
    global STOP_REQUESTED
    STOP_REQUESTED = True


def pump(pipe, path: pathlib.Path, label: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", errors="replace") as log:
        for line in iter(pipe.readline, ""):
            log.write(line)
            log.flush()
            print(f"[{label}] {line}", end="", flush=True)
    pipe.close()


def start_pump(process, path, label):
    thread = threading.Thread(target=pump, args=(process.stdout, path, label), daemon=True)
    thread.start()
    return thread


def sync_inputs():
    (DATA / "mods").mkdir(parents=True, exist_ok=True)
    (DATA / "config").mkdir(parents=True, exist_ok=True)
    LOGS.mkdir(parents=True, exist_ok=True)
    desired = {p.name: p for p in MODS.glob("*.jar") if p.is_file()}
    for old in (DATA / "mods").glob("*.jar"):
        if old.name not in desired:
            old.unlink()
    for name, source in desired.items():
        shutil.copy2(source, DATA / "mods" / name)
    if CONFIG.is_dir():
        shutil.copytree(CONFIG, DATA / "config", dirs_exist_ok=True)
    (DATA / "eula.txt").write_text("# EULA accepted by workflow input.\neula=true\n", encoding="utf-8")
    properties = DATA / "server.properties"
    if not properties.exists():
        properties.write_text(
            "motd=Nebula Network | Fabric 1.21.11 Test\n"
            "server-port=25565\nonline-mode=true\nenforce-secure-profile=true\n"
            "max-players=10\nview-distance=6\nsimulation-distance=4\n"
            "spawn-protection=16\npvp=true\nenable-command-block=false\n"
            "allow-flight=false\nsync-chunk-writes=true\n",
            encoding="utf-8",
        )


def wait_ready(server, log_path, timeout=240):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if server.poll() is not None:
            raise RuntimeError(f"Minecraft exited during startup (code {server.returncode}).")
        try:
            log = log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            log = ""
        if "Done (" in log or "Done!" in log:
            with socket.socket() as probe:
                probe.settimeout(2)
                try:
                    probe.connect(("127.0.0.1", PORT))
                    print("Minecraft is ready on TCP port 25565.")
                    return
                except OSError:
                    pass
        time.sleep(2)
    raise TimeoutError("Minecraft did not become ready within 4 minutes.")


def tcp_check():
    with socket.socket() as probe:
        probe.settimeout(3)
        probe.connect(("127.0.0.1", PORT))


def write_summary(minutes, address):
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary:
        return
    lines = [
        "## Minecraft Fabric server", "",
        "- Minecraft: 1.21.11",
        "- Fabric: current stable loader",
        "- Java: 21",
        "- Local TCP port: 25565",
        f"- Session limit: {minutes} minutes",
        "- Playit agent process started and monitored.",
        "- Server will save and stop before its runtime data is cached.", "",
    ]
    lines.append(f"- Playit endpoint: {address}" if address else "- Get the public hostname and port from your Playit dashboard.")
    lines += [
        "",
        "Agent process health does not prove a public tunnel exists. In Playit, configure a Minecraft Java TCP tunnel to 127.0.0.1:25565.",
        "",
        "Temporary GitHub Actions test session; not 24/7 hosting.",
    ]
    with open(summary, "a", encoding="utf-8") as out:
        out.write("\n".join(lines) + "\n")


def stop_process(process, name, timeout=15):
    if process is None or process.poll() is not None:
        return
    print(f"Stopping {name}...")
    process.terminate()
    try:
        process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)


def main():
    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    secret = os.environ.get("PLAYIT_SECRET", "").strip()
    launcher = DATA / "fabric-server-launcher.jar"
    if not secret:
        print("PLAYIT_SECRET is missing; add it as a repository Actions secret.", file=sys.stderr)
        return 2
    if not launcher.is_file():
        print(f"Fabric launcher not found: {launcher}", file=sys.stderr)
        return 2
    if shutil.which("docker") is None:
        print("Docker is unavailable on this runner; cannot start Playit.", file=sys.stderr)
        return 2
    try:
        minutes = int(os.environ.get("SESSION_MINUTES", "285"))
    except ValueError:
        print("Invalid SESSION_MINUTES value.", file=sys.stderr)
        return 2
    if minutes not in {60, 120, 180, 240, 285}:
        print("SESSION_MINUTES must be 60, 120, 180, 240, or 285.", file=sys.stderr)
        return 2

    sync_inputs()
    try:
        metadata = json.loads((DATA / "fabric-server.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        metadata = {}

    server_log, agent_log = LOGS / "session-server.log", LOGS / "playit-agent.log"
    server = agent = None
    server_thread = agent_thread = None
    tunnel_name = "minecraft-playit-agent"
    try:
        xmx = os.environ.get("JAVA_XMX", "4G")
        if xmx not in {"2G", "3G", "4G", "5G"}:
            raise ValueError("JAVA_XMX must be 2G, 3G, 4G, or 5G.")
        command = ["java", "-Xms1G", f"-Xmx{xmx}", "-XX:+UseG1GC", "-jar", str(launcher), "nogui"]
        print("Starting Fabric server...")
        server = subprocess.Popen(
            command, cwd=DATA, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True, bufsize=1,
        )
        server_thread = start_pump(server, server_log, "Minecraft")
        wait_ready(server, server_log)

        subprocess.run(["docker", "rm", "-f", tunnel_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        docker_cmd = [
            "docker", "run", "--rm", "--network", "host", "--name", tunnel_name,
            "-e", "SECRET_KEY", "ghcr.io/playit-cloud/playit-agent:latest",
        ]
        agent_env = os.environ.copy()
        agent_env["SECRET_KEY"] = secret
        print("Starting Playit agent; secret is not printed.")
        agent = subprocess.Popen(
            docker_cmd, env=agent_env, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True, bufsize=1,
        )
        agent_thread = start_pump(agent, agent_log, "Playit")
        time.sleep(15)
        if agent.poll() is not None:
            raise RuntimeError(f"Playit agent exited at startup (code {agent.returncode}); inspect its log.")

        write_summary(minutes, os.environ.get("PLAYIT_TUNNEL_ADDRESS", "").strip() or None)
        print(f"Minecraft and Playit are running for up to {minutes} minutes.")
        end = time.monotonic() + minutes * 60
        next_check = 0.0
        while time.monotonic() < end and not STOP_REQUESTED:
            if server.poll() is not None:
                raise RuntimeError(f"Minecraft stopped unexpectedly (code {server.returncode}).")
            if agent.poll() is not None:
                raise RuntimeError(f"Playit agent stopped unexpectedly (code {agent.returncode}).")
            now = time.monotonic()
            if now >= next_check:
                tcp_check()
                next_check = now + 300
                print("Minecraft TCP health check passed.")
            time.sleep(10)
        print("Session finished; saving the world before shutdown.")
        return 0
    except Exception as exc:
        print(f"Minecraft session failed: {exc}", file=sys.stderr)
        return 1
    finally:
        if server is not None and server.poll() is None and server.stdin is not None:
            try:
                server.stdin.write("save-all flush\n")
                server.stdin.flush()
                time.sleep(3)
                server.stdin.write("stop\n")
                server.stdin.flush()
                server.wait(timeout=45)
            except (BrokenPipeError, OSError, subprocess.TimeoutExpired):
                stop_process(server, "Minecraft", 10)
        stop_process(agent, "Playit", 15)
        subprocess.run(["docker", "rm", "-f", tunnel_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        if server_thread:
            server_thread.join(timeout=3)
        if agent_thread:
            agent_thread.join(timeout=3)


if __name__ == "__main__":
    raise SystemExit(main())
