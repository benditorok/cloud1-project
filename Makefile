.DEFAULT_GOAL := help

STACK ?= campus
IMAGE_PREFIX ?= campus-pulse
IMAGE_TAG ?= dev
WEB_PORT ?= 38080
URL ?= http://localhost:$(WEB_PORT)
PYTHON ?= python3

export STACK IMAGE_PREFIX IMAGE_TAG WEB_PORT URL TUNNEL_TOKEN_FILE

.PHONY: help swarm-init build db-secrets local deploy-host deploy-public registry-images check-tunnel tunnel-secret status probe verify down
help:
	@printf '%s\n' \
	  'make swarm-init     Enable Swarm on a local Docker Engine' \
	  'make local          Build and deploy to a single-node local Swarm' \
	  'make status         Show running services and task history' \
	  'make probe          Sample the API until stopped (override URL for public HTTPS)' \
	  'make verify         Test writes, scaling, task recovery and database persistence locally' \
	  'make tunnel-secret  Store the Cloudflare token from TUNNEL_TOKEN_FILE' \
	  'make deploy-host    Deploy CI images behind an existing host-managed tunnel' \
	  'make deploy-public  Deploy CI images using IMAGE_PREFIX and IMAGE_TAG' \
	  'make down           Remove the stack and preserve its database volume'

swarm-init:
	@if [ "$$(docker info --format '{{.Swarm.LocalNodeState}}')" = inactive ]; then \
	  docker swarm init $(if $(ADVERTISE_ADDR),--advertise-addr "$(ADVERTISE_ADDR)") >/dev/null; \
	fi
	@docker node inspect self --format 'Swarm manager: {{.ID}}'

build:
	docker build --tag "$$IMAGE_PREFIX-web:$$IMAGE_TAG" web
	docker build --tag "$$IMAGE_PREFIX-api:$$IMAGE_TAG" api

db-secrets:
	@set -eu; \
	for role in owner app; do \
	  name="$${STACK}_db_$${role}_password"; \
	  if ! docker secret inspect "$$name" >/dev/null 2>&1; then \
	    password=$$(openssl rand -hex 32); \
	    printf '%s' "$$password" | docker secret create "$$name" -; \
	  fi; \
	done

local: build db-secrets
	@DB_NODE_ID="$$(docker node inspect self --format '{{.ID}}')" \
	  docker stack deploy --compose-file stack.yml --compose-file stack.local.yml \
	  --resolve-image never --prune "$$STACK"

tunnel-secret:
	@test -s "$$TUNNEL_TOKEN_FILE" || { printf '%s\n' 'Set TUNNEL_TOKEN_FILE to the path of a nonempty token file.' >&2; exit 1; }
	@docker secret create "$${STACK}_tunnel_token" "$$TUNNEL_TOKEN_FILE"

registry-images:
	@case "$$IMAGE_PREFIX" in ghcr.io/*/*) ;; *) printf '%s\n' 'Set IMAGE_PREFIX to ghcr.io/owner/repository.' >&2; exit 1;; esac
	@case "$$IMAGE_TAG" in ''|dev|latest) printf '%s\n' 'Set IMAGE_TAG to a published sha-* or v* tag.' >&2; exit 1;; esac

check-tunnel:
	@docker secret inspect "$${STACK}_tunnel_token" >/dev/null

deploy-host: STACK_OVERLAY := stack.local.yml
deploy-public: STACK_OVERLAY := stack.tunnel.yml
deploy-public: check-tunnel
deploy-host deploy-public: registry-images db-secrets
	@DB_NODE_ID="$${DB_NODE_ID:-$$(docker node inspect self --format '{{.ID}}')}" \
	  docker stack deploy --compose-file stack.yml --compose-file "$(STACK_OVERLAY)" \
	  --with-registry-auth --prune "$$STACK"

status:
	docker stack services "$$STACK"
	docker stack ps "$$STACK"

probe:
	@while :; do \
	  printf '%s ' "$$(date +%T)"; \
	  curl --fail --silent --show-error --max-time 7 "$$URL/api/spots" || true; \
	  sleep 2; \
	done

verify:
	$(PYTHON) scripts/verify-swarm.py "$$STACK" "$$URL"

down:
	docker stack rm "$$STACK"
