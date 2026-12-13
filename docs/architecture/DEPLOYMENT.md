# Deployment and operations

## Runtime topology

The Compose base runs PostgreSQL with pgvector and Redis. The application overlay builds Nginx with the Vite bundle, an Express API, the job worker, the synthetic sandbox and the protected test image. The migration service exits after applying checked-in migrations. The worker and sandbox share a network namespace so the sandbox remains on worker loopback. The API and database use the private Compose network.

| Setting | Local full-stack default | Production setting |
| --- | --- | --- |
| `CONTAINER_WEB_ORIGIN` | `http://localhost:8080` | Exact public `https://` origin including any non-default port |
| `WEB_PORT` | `8080` | Loopback-only listener for the host TLS proxy |
| `JWT_SECRET` | Generated development secret | Unique secret with at least 32 characters |
| `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `SANDBOX_DB_PASSWORD` | Local examples | Separate high-entropy values. Hex values avoid URL escaping in generated connection strings |
| `ORG_SLUG` | `demo-collections` | Organisation provisioned for this deployment |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional | Supply credentials securely and choose an available model. The evaluated model is `gemini-3.5-flash-lite` |
| `KNOWLEDGE_EMBEDDINGS` | `disabled` | Choose `gemini`, `openai` or `disabled`. Reindex previous documents after changing providers |
| `DOCKER_SOCKET_PATH`, `DOCKER_SOCK_GID` | `/var/run/docker.sock`, `0` | Use the dedicated Docker engine socket and its group ID |

The worker can control the Docker engine through its socket. Run the project on a dedicated trusted host or VM with synthetic data. Use Docker access only for the worker. The model has no socket access and the worker dispatches one fixed harness command after exact approval. Treat external provider calls as disclosures of the relevant request or knowledge text.

## HTTPS deployment

1. Install Docker Engine and Compose v2.24.4 or newer. Put the production values above in an ignored file such as `.env.production` with mode 0600. Use a separate Compose project and fresh volume for a new installation. Use the same project and preserve the PostgreSQL volume for upgrades.
2. Point an HTTPS reverse proxy on the host at `http://127.0.0.1:8080` and preserve the public host and `Origin` header. For example, a Caddy host entry can use the following.

   ```caddyfile
   workspace.example.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```

3. Run these commands in Bash. Use a different `-p` value when running multiple stacks.

   ```sh
   compose=(docker compose -p ai-workspace --env-file .env.production
     -f docker-compose.yml -f compose.app.yml -f compose.production.yml --profile apps)
   "${compose[@]}" config --quiet
   "${compose[@]}" up -d --build --wait --wait-timeout 180 web worker
   "${compose[@]}" ps -a
   ```

4. Provision a named administrator once. Export `ADMIN_ORGANISATION`, `ADMIN_NAME`, `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` using your shell or secret manager. The provisioner rejects existing email addresses and makes no changes to existing memberships or passwords.

   ```sh
   "${compose[@]}" exec -T -e ADMIN_ORGANISATION -e ADMIN_NAME -e ADMIN_EMAIL -e ADMIN_PASSWORD \
     api node scripts/deploy/provision-admin.mjs
   unset ADMIN_PASSWORD
   curl -fsS https://workspace.example.com/api/v1/health/ready
   "${compose[@]}" exec -T worker docker image inspect ai-product-collection-runner:local --format '{{.Id}}'
   ```

   The deployment validates HTTPS configuration and issues a Secure, HTTP-only host cookie. The API uses one trusted proxy hop behind the private Nginx ingress. At a public edge, enforce login rate limits there as well. The container sees the host proxy as the source when traffic passes through it. The demo account seed is a separate explicit command and is intended for disposable evaluation stacks.

## Restart, backups and verification

- Use the same Compose arguments for `logs --tail 100 api worker sandbox`, `restart` and `down`. `down` preserves named volumes. Back up PostgreSQL before upgrades and verify migration success before changing traffic.
- Keep the sandbox runner image and sandbox fixture source at the same revision. Rebuild both as part of deployment. A baseline or fixture hash mismatch blocks candidate validation.
- The provider model and embedding key are optional for startup. The worker records an explicit unconfigured-model state if live decisions are unavailable.
- CI performs a fresh npm installation, compile, type check, unit and integration tests, and a production Compose smoke run with disposable infrastructure. A separate opt-in evaluation uses a real provider key. [GitHub Actions Node.js guidance](https://docs.github.com/en/actions/tutorials/build-and-test-code/nodejs) · [Compose startup order](https://docs.docker.com/compose/how-tos/startup-order)
