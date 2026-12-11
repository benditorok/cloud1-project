# Campus Pulse

Campus Pulse is a public study-space occupancy board. Visitors can report **Quiet**, **Some seats**, or **Full** and view each spot’s 24-hour history. Reports become stale after one hour. The seat filter shows spots reported **Quiet** or **Some seats** within that hour. The board also shows the API task that served the last refresh.

[Presentation theory and defense questions (Hungarian PDF)](docs/campus-pulse-elmeleti-hatter.pdf)

## Architecture

```mermaid
flowchart LR
    Browser -->|HTTPS| Tunnel[Cloudflare Tunnel]
    Tunnel --> Web[NGINX frontend · 1 task]
    Web -->|app overlay · API VIP| API[Flask API · 2 tasks]
    API -->|internal data overlay| DB[PostgreSQL · 1 task]
    DB --> Volume[(Node-local named volume)]
```

NGINX proxies `/api/` to the Swarm service VIP, which distributes connections across the stateless API tasks. PostgreSQL uses a named volume pinned to one node. Swarm secrets hold the database passwords and the stack-managed tunnel token.

## Run from source

Requires Docker with Linux containers, Make, and OpenSSL. `make local` builds and deploys to a single-node Swarm.

The history schema requires a fresh PostgreSQL volume when upgrading from the original single-report schema.

```sh
make swarm-init
make local
make status
```

Open `http://localhost:38080` on the Swarm host. Set `WEB_PORT` to change the published port and `ADVERTISE_ADDR` if Swarm needs an explicit manager address.

For Python development, run `mise install` and `mise exec -- uv sync --locked --project api`.

### Temporary Docker access on Linux

Grant your user access to the Docker socket and verify it with `docker info`.

```sh
sudo setfacl -m "u:$(id -un):rw" /var/run/docker.sock
docker info
```

Revoke access when finished. The grant gives processes running as your user root-equivalent Docker access until you revoke it or the socket is recreated.

```sh
sudo setfacl -x "u:$(id -un)" /var/run/docker.sock
```

## Deploy from GHCR

GitHub Actions verifies the stack on a single-node Swarm, then publishes `-web` and `-api` images for Linux amd64 and arm64 on the default branch and `v*` tags. Run `make swarm-init` if needed and select an image tag from a successful run.

```sh
export IMAGE_PREFIX=ghcr.io/benditorok/cloud1-project
export IMAGE_TAG=sha-PUBLISHED_COMMIT
```

| Cloudflare connector | Deploy command | Cloudflare origin |
| --- | --- | --- |
| Runs on the Swarm host | `make deploy-host` | `http://localhost:38080` or the configured `WEB_PORT` |
| Runs in the stack | `make deploy-public` | `http://web:8080` |

For a stack-managed connector, run `make tunnel-secret TUNNEL_TOKEN_FILE=/path/to/token` before deploying. Keep the token file outside the repository. Add the public hostname in Cloudflare and verify its HTTPS URL from a separate network. On a multi-node Swarm, set `DB_NODE_ID` to the node that holds the database volume.

## Demonstrate recovery

1. Submit two reports for one spot, refresh the board, and confirm that the latest status and both history entries appear. Use **Live updates** or `make probe URL=https://HOSTNAME` to watch requests during recovery.
2. Run `docker service scale campus_api=3` and use `make status` to check the replica count.
3. Use `docker ps --filter label=com.docker.swarm.service.name=campus_api` to find an API container, then `docker container kill CONTAINER_ID` to crash it. Compare `docker service ps --no-trunc campus_api` with **Last API task** on the board.
4. Run `docker service update --force campus_postgres` and confirm the report history returns. Run `docker service scale campus_api=2` to restore the baseline.

`mise exec -- make verify` automates the checks on a single-node Swarm. The demo exercises task recovery on a running node. In-flight requests can fail during replacement, and PostgreSQL is unavailable while its only task restarts. `make down` removes the stack and keeps the database volume.
