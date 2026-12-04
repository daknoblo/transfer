# Installation: Traefik + Cloudflare Access

## Prerequisites and access boundary

- Linux VPS, Docker Engine/Compose, amd64 (arm64 also supported).
- Traefik with Docker provider, a `websecure` HTTPS entrypoint, an existing
  external Docker network and a configured certificate resolver.
- Proxied Cloudflare DNS record and **Cloudflare Access self-hosted application**
  covering the **whole hostname and every path**, allowing only your identity.
- Prevent access to the origin except through Cloudflare: firewall the public
  origin to Cloudflare's published proxy ranges (keep those updated), use
  authenticated origin pulls where appropriate, or use a Cloudflare Tunnel.
  Merely hiding a DNS record does not protect the origin.

There is **no app login**, public share mode, authentication cookie or API key.
Raw/API/download endpoints require exactly the same external Access protection
as the UI. Do not exempt `/api`, `/raw`, `/download` or assets from Access.
Do not publish the container's port to the internet.

## Compose setup

Copy `deploy/docker-compose.example.yml` to your deployment directory as
`compose.yml` and `.env.example` as `.env`. Set the domain, existing Traefik
network name and certificate resolver. The example deliberately has no `ports`.

Create a secret on the host:

```bash
umask 077
mkdir -p secrets
openssl rand -base64 48 > secrets/transfer_passphrase
sudo chown 65532:65532 secrets/transfer_passphrase
sudo chmod 0400 secrets/transfer_passphrase
```

Back it up **separately** and securely. With rootful local Compose,
file-backed secrets are bind mounts: Compose `uid`, `gid` and `mode` declarations
do not remap host ownership. The file must actually be readable by the runtime
UID 65532. For rootless/user-namespace-remapped Docker, map ownership to the
corresponding host UID instead. A permission-denied startup is an error to fix,
not a reason to run the application as root.

The one-shot `init-permissions` container owns the named data volume for
65532:65532, following the owner's other applications. It has no network and
exits before the app starts. For a host bind mount, create/chown that directory
explicitly and adjust the example. Only `/data` is persistently writable.

```bash
docker compose config --quiet
docker compose up -d
docker compose logs -f transfer
```

The image is distroless: no shell/curl. Its embedded healthcheck invokes
`/app/transfer -healthcheck`; health endpoint is `/healthz`. `docker compose ps`
shows readiness. Missing/wrong secrets prevent startup before any HTTP listener.

## Upload limits and timeouts

Cloudflare's 100-MB request limit does **not** prevent a 5-GiB file: the browser
sends exact 50-MiB PUT chunks. Upload sessions/acknowledged offsets survive app
restarts, connection failures and browser reloads.

Do not attach a Traefik buffering middleware with a limit below 50 MiB.
Prefer **no body-buffering middleware at all**: buffering to proxy temporary
files could otherwise put plaintext on the proxy's disk. Disable request-body
logging/capture and search-query logging in every proxy. If infrastructure imposes another body limit,
allow at least 60 MiB per request; the app still enforces 50-MiB chunks.

Traefik's short default entrypoint read timeout can interrupt slow uploads.
Align the existing Traefik static configuration with the application's default
15-minute per-chunk read limit, for example:

```yaml
entryPoints:
  websecure:
    address: ":443"
    transport:
      respondingTimeouts:
        readTimeout: 900s
        writeTimeout: 0s
        idleTimeout: 900s
```

This is **Traefik static configuration**, not a container label. Adapt it to
your installed version and global timeout policy; do not blindly replace your
other entrypoint settings. Review backend/server forwarding timeouts and any
additional proxy/load balancer limits too. The app has no global write timeout
so large downloads can stream; upload read deadlines remain bounded.

If Cloudflare or another proxy interrupts a request sooner, completed chunks
remain intact. Re-authenticate if Access has expired, reopen the saved entry
and select the same original file again. Progress resumes from the last
acknowledged chunk, not from the unacknowledged byte within a chunk.

## Cloudflare and browser settings

- Use Full (strict) origin TLS, an Access allow policy for your identity and
  strong identity-provider authentication.
- Bypass Cloudflare caching for the **entire app hostname**, not just HTML.
  The application sends `Cache-Control: no-store`; do not override it.
- Disable Rocket Loader and script/HTML rewriting on this hostname, since they
  can conflict with the strict CSP and module bundle.
- Use HTTPS for Clipboard APIs; `http://localhost` is supported for development.
- Do not add a competing CSP that blocks the response nonce or editor styles.
- Keep the origin inaccessible outside your trusted proxy path even if the
  source IP appears to be Cloudflare. `CF-Connecting-IP` is logging only.

## Backups, restore and updates

Stop the app before a filesystem backup, then copy/archive the **entire data
volume** as a consistent unit (including `vault.json`, `transfer.db`, any WAL
sidecars and `blobs/`). Start it again afterward. A live file-by-file copy can
mix database and chunk generations and is not a supported backup strategy.

Store the passphrase separately from the encrypted archive. Test a restore into
an isolated private deployment using the same passphrase and correct ownership.
Never initialize a new empty volume over an expected existing data path just
because a startup check fails; inspect logs/mounts and restore a valid backup.

Pin a tested release/digest for production. Before updates, back up data and
secret, review release notes, then:

```bash
docker compose pull
docker compose up -d
docker compose ps
docker compose logs --tail=50 transfer
```

Do not run two app replicas against the same directory. There is deliberately
no automatic migration to a new passphrase, recovery key or password reset.
