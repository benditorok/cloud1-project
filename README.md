# Campus Pulse

Campus Pulse is a public board for four fictional campus study spaces. Anyone can submit **Quiet**, **Some seats**, or **Full**. The board keeps the latest report and its timestamp for each spot. It refreshes every 2.5 seconds while the page is visible and shows the Swarm API task that served the last successful refresh.

## Architecture

```mermaid
flowchart LR
    Browser -->|HTTPS| Cloudflare
    Cloudflare -->|Tunnel| Connector[cloudflared]
    Connector -->|edge overlay| Web[NGINX frontend · 1 task]
    Web -->|app overlay · API VIP| API[Flask API · 2 tasks]
    API -->|internal data overlay| DB[PostgreSQL · 1 task]
    DB --> Volume[(Node-local named volume)]
```

NGINX serves the UI and proxies same-origin `/api/` requests to the `api` service name. Swarm's virtual IP distributes the upstream connections over the API tasks. The API processes are stateless and open fresh database connections, so they can serve from any node on the overlays and reconnect after PostgreSQL restarts. The API health check measures process liveness. The board refresh reaches the database and measures whether a real read succeeds.

PostgreSQL stays on the selected node so a recreated task mounts the same local volume. Its initialization config creates the catalog and a limited database role for the API. Swarm secrets carry the database passwords and the optional tunnel credential.

## Run on a laptop

Use Docker Engine or Docker Desktop with Linux containers, plus Make and OpenSSL. Run from a Docker context with manager access. Docker handles application dependencies. For Python tooling on the laptop, `mise install` installs the versions in [mise.toml](mise.toml), and `mise exec -- uv sync --locked --project api` installs the locked API environment.

```sh
make swarm-init
make local
make status
```

Open **http://localhost:8080** once the services are ready. `make swarm-init ADVERTISE_ADDR=<manager-ip>` handles hosts with multiple interfaces. The local variant publishes the web port through Swarm ingress. Use `WEB_PORT=8081` if port 8080 is occupied. `make local` uses locally built images and is intended for a single-node Swarm.

## CI and GHCR

GitHub Actions runs the recovery tests on an actual single-node Swarm. Successful runs for the default branch and `v*` tags publish Linux amd64 and arm64 images using the built-in `GITHUB_TOKEN` with `packages: write`. Each run publishes a tag of the form `sha-<12-character-commit>`. A version tag such as `v0.1.0` is published when the corresponding Git tag triggers the workflow. The Actions summary lists the image names and exact SHA tags.

The image names are `ghcr.io/<owner>/<repository>-web` and `ghcr.io/<owner>/<repository>-api`. For private packages, log the Swarm manager in to GHCR with a credential that can read the packages. The deploy targets forward that registry authentication with `--with-registry-auth`. Public packages can be pulled anonymously.

## Deploy on the demo machine

Run `make swarm-init` on the local demo machine and use a tag from a successful Actions run.

```sh
export IMAGE_PREFIX=ghcr.io/benditorok/cloud1-project
export IMAGE_TAG=sha-REPLACE_WITH_PUBLISHED_TAG
```

### Existing host-managed Cloudflare Tunnel

Run `make deploy-host`. Add a published application route in Cloudflare for the chosen hostname with origin `http://localhost:8080` when the tunnel connector runs on the same host. If you choose a different `WEB_PORT`, use that port in the origin. Swarm ingress binds the web port on the host's interfaces. Use the host's firewall if only its local tunnel process should connect directly.

### Connector managed by the Swarm stack

Create a remotely managed Cloudflare Tunnel, add a public hostname on your domain and set its HTTP service URL to `http://web:8080`. Store the tunnel token alone in a private file outside the repository, then run:

```sh
make tunnel-secret TUNNEL_TOKEN_FILE=/absolute/path/to/tunnel-token
make deploy-public
make status
```

In this variant `cloudflared` and NGINX share the `edge` overlay, and the stack publishes zero host ports. If the deployment command runs from a different manager on a multi-node Swarm, set `DB_NODE_ID` to the node that owns the existing volume.

**Public URL** · Set the final HTTPS URL after the Cloudflare route is live and confirm it from a phone on mobile data. The demo machine and tunnel must remain online during the presentation.

## Demonstrate recovery

1. Submit an occupancy report in the browser. Refresh or open the board on another device and check the same status and timestamp.
2. Leave the board open with **Live updates** active. In a separate terminal, run `make probe URL=https://YOUR_HOSTNAME` for timestamped samples, or use `make probe` for a local stack.
3. Scale from two API tasks to three and capture the service output.

   ```sh
   docker service scale campus_api=3
   docker service ps --no-trunc campus_api
   ```

4. Crash one API container. Compare the full task IDs in the service history and the board's **Last API task**. A survivor can still serve requests while Swarm creates the replacement. Record any failed samples during convergence.

   ```sh
   docker ps --filter label=com.docker.swarm.service.name=campus_api
   docker container kill <one-api-container-id>
   docker service ps --no-trunc campus_api
   docker service ls --filter name=campus_api
   ```

5. Recreate PostgreSQL and confirm that the original report and timestamp come back. Restore the API to two replicas after the demo.

   ```sh
   docker service update --force campus_postgres
   docker service ps --no-trunc campus_postgres
   docker service scale campus_api=2
   ```

`mise exec -- make verify` automates the same HTTP and task checks on the local single-node stack. It writes one report, kills one API task, recreates PostgreSQL, and restores the original API replica count. Run it on a demo instance because it temporarily interrupts database access. `make status` shows task history and `make down` removes the stack while preserving the database volume. Stop the host-managed tunnel separately if you use one.

The demo exercises container replacement on a running node. In-flight requests can fail during the transition. PostgreSQL, the frontend, and the tunnel each have a single task in the packaged stack. A stopped node makes its local PostgreSQL volume unavailable until the node returns, and PostgreSQL replacement causes a brief interruption in database-backed reads and writes.
