"""Exercise the local, single-node Swarm stack through its HTTP entry point."""

import json
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import Request, urlopen


def docker(*command):
    result = subprocess.run(
        ["docker", *command], check=True, stdout=subprocess.PIPE, text=True, timeout=30
    )
    return result.stdout.strip()


def healthy_tasks(service):
    containers = docker(
        "ps", "--filter", f"label=com.docker.swarm.service.name={service}",
        "--filter", "health=healthy", "--format", '{{.Label "com.docker.swarm.task.id"}} {{.ID}}',
    )
    return dict(line.split() for line in containers.splitlines())


def wait_for(description, check):
    end = time.monotonic() + 120
    last_error = None
    while time.monotonic() < end:
        try:
            value = check()
            if value:
                return value
        except (URLError, TimeoutError) as error:
            last_error = error
        time.sleep(0.5)
    raise RuntimeError(f"Timed out waiting for {description}") from last_error


def get_json(url, payload=None):
    request = Request(url)
    if payload is not None:
        request = Request(
            url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}
        )
    with urlopen(request, timeout=7) as response:
        return json.load(response)


def main(stack, url):
    api = f"{stack}_api"
    db = f"{stack}_postgres"
    url = url.rstrip("/")

    def get_board():
        return get_json(f"{url}/api/spots")

    def tasks_at_count(service, count):
        tasks = healthy_tasks(service)
        return tasks if len(tasks) == count else None

    original_count = int(docker("service", "inspect", "-f", "{{.Spec.Mode.Replicated.Replicas}}", api))
    if original_count < 2:
        raise RuntimeError("The recovery demo needs at least two API replicas.")
    wait_for("healthy API replicas", lambda: tasks_at_count(api, original_count))
    board = wait_for(f"the study board at {url}", get_board)
    with urlopen(f"{url}/", timeout=7) as response:
        if b"Campus Pulse" not in response.read():
            raise RuntimeError("The frontend did not return the Campus Pulse page.")

    spot = board["spots"][0]
    earlier, saved = (
        get_json(f"{url}/api/reports", {"spot_id": spot["id"], "status": status})["report"]
        for status in ("quiet", "full")
    )

    def read_report():
        current = next(item for item in get_board()["spots"] if item["id"] == spot["id"])
        if (current["report_id"], current["status"], current["reported_at"]) != (
            saved["id"], saved["status"], saved["reported_at"]
        ):
            raise RuntimeError(f"Saved report changed or went missing: {current}")

        history = get_json(f"{url}/api/spots/{spot['id']}/history")["reports"]
        expected = [
            {field: report[field] for field in ("id", "status", "reported_at")}
            for report in (saved, earlier)
        ]
        if history[:2] != expected:
            raise RuntimeError(f"Reports are missing or out of order: {history[:2]}")

    read_report()
    print(f"Write and read passed for {spot['id']} with two reports in history", flush=True)

    try:
        new_count = original_count + 1
        docker("service", "scale", "--detach", f"{api}={new_count}")
        before = wait_for("the scaled API", lambda: tasks_at_count(api, new_count))
        print(f"Scale passed: {original_count} → {new_count} healthy API tasks", flush=True)

        killed_task, container = next(iter(before.items()))
        survivors = set(before) - {killed_task}
        seen = set()
        missed = 0
        docker("container", "kill", container)

        def verify_replacement():
            nonlocal missed
            try:
                seen.add(get_board()["replica"])
            except (URLError, TimeoutError):
                missed += 1
            current = tasks_at_count(api, new_count)
            if current and killed_task not in current:
                replacement = set(current) - set(before)
                if replacement & seen and survivors & seen:
                    return replacement
            return None

        replaced = wait_for("a healthy replacement serving traffic alongside a survivor", verify_replacement)
        print(f"Recovery passed: killed {killed_task}, observed {', '.join(sorted(replaced))}; "
              f"{missed} failed HTTP samples", flush=True)

        old_database = wait_for("exactly one healthy database", lambda: tasks_at_count(db, 1))
        docker("service", "update", "--detach", "--force", db)
        wait_for("a replacement database task", lambda: set(healthy_tasks(db)) - set(old_database))
        wait_for("the board after replacing PostgreSQL", get_board)
        read_report()
        print("Persistence passed: the replacement PostgreSQL task served the same report history", flush=True)
    finally:
        docker("service", "scale", "--detach", f"{api}={original_count}")
        wait_for("the original API replica count", lambda: tasks_at_count(api, original_count))


if __name__ == "__main__":
    main(*sys.argv[1:])
