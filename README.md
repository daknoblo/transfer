# transfer

[![CI](https://github.com/daknoblo/transfer/actions/workflows/ci.yml/badge.svg)](https://github.com/daknoblo/transfer/actions/workflows/ci.yml)
[![CodeQL](https://github.com/daknoblo/transfer/actions/workflows/codeql.yml/badge.svg)](https://github.com/daknoblo/transfer/actions/workflows/codeql.yml)
[![Go](https://img.shields.io/github/go-mod/go-version/daknoblo/transfer)](go.mod)
[![GHCR](https://img.shields.io/badge/ghcr.io-transfer-blue?logo=docker)](https://github.com/daknoblo/transfer/pkgs/container/transfer)

**transfer** is a private, self-hosted pastebin and file drop for one person.
It is a pure-Go, single-binary application with an entirely German interface,
designed for Docker behind **Traefik and Cloudflare Access**.

> [!WARNING]
> There is deliberately **no application login** and there are no sharing links.
> Protect the **entire hostname** with Cloudflare Access and prevent direct
> access to the origin. Anyone who can reach the app can read and delete
> everything. Never expose it unprotected to the internet.

## Features

- **Code** in CodeMirror 6, with language selection, automatic detection, Tab
  indentation, syntax highlighting and line numbers. Source-file import,
  clipboard, `/raw/<id>` and downloads preserve tabs, CRLF/mixed line endings,
  UTF-8 BOM and trailing whitespace; no formatter runs.
- **Markdown** with server-side GFM rendering, highlighted code blocks and HTML
  sanitizing. Copy either source or rendered HTML plus plain text.
- **Rich text** pasted from Word or websites: headings, emphasis, links, lists
  and tables, sanitized before storage. Copy formatted text or plain text only.
- **Plain text** without formatting or content changes.
- **Multiple files per entry**, drag and drop, progress and resumable 50-MiB
  upload chunks. Files up to **5 GiB each** by default, without exceeding
  Cloudflare's 100-MB request limit. Downloads always use attachment disposition
  and the original filename.
- **Encryption at rest** for contents, titles, filenames and files: Argon2id
  derives the key, AES-256-GCM protects metadata and bounded-memory streams.
  Missing/wrong passphrases stop startup explicitly.
- **No automatic deletion by default**. Optional expiry per entry, enforced on
  reads and by the background deletion job.
- Search over titles, text contents and filenames; sort by creation, expiry,
  size or type; single/bulk deletion and actual on-disk storage usage.
- Embedded, self-hosted JS/CSS, no CDN or external runtime services.
  Strict script CSP, same-origin mutation protection, security headers,
  validated random IDs and non-root distroless Docker image.

> [!IMPORTANT]
> **Lost passphrase = lost data.** There is no recovery key or reset procedure.
> Keep an encrypted backup of the entire data directory and store its passphrase
> separately. Changing the environment variable does not rotate existing keys.

## Run locally

Go 1.26 or newer is sufficient; the compiled browser assets are committed.
Use a private localhost listener, not a public interface:

```bash
go build -o bin/transfer ./cmd/transfer
read -rs -p "Passphrase: " TRANSFER_PASSPHRASE; echo
export TRANSFER_PASSPHRASE
TRANSFER_ADDR=127.0.0.1:8080 TRANSFER_DATA_DIR=./data ./bin/transfer
```

Open <http://localhost:8080>. Clipboard APIs work on localhost; elsewhere HTTPS
is required. On shells without `read -p`, set the secret with your shell's
equivalent or use `TRANSFER_PASSPHRASE_FILE`.

## Docker with Traefik

```bash
cp deploy/docker-compose.example.yml compose.yml
cp .env.example .env
umask 077
mkdir -p secrets
openssl rand -base64 48 > secrets/transfer_passphrase
# Rootful Compose does not remap file-backed secret ownership.
sudo chown 65532:65532 secrets/transfer_passphrase
sudo chmod 0400 secrets/transfer_passphrase
```

Back up that secret separately, then configure the domain, Traefik network and
certificate resolver in `.env`, **enable Cloudflare Access first**, and run:

```bash
docker compose up -d
docker compose logs -f transfer
```

Images are published to `ghcr.io/daknoblo/transfer`: `latest` from `main`, `dev`
from `develop`, version tags (`X.Y.Z`, `X.Y`, also accepting `vX.Y.Z` Git tags)
and immutable `sha-…`/`sha-dev-…` build tags. Production should pin a release
or digest. Linux amd64 and arm64 are supported.

See [installation](docs/installation.md) for Cloudflare/origin protection,
Traefik upload timeouts, secret permissions, updates and backups.

## Development

```bash
npm ci
npm run build                  # rebuild committed CodeMirror/DOMPurify bundle
make check                     # gofmt check, vet, race tests, JS tests, static build
npx playwright install chromium
npm run test:e2e               # actual browser: clipboard, uploads, resume, CSP
```

Node is only needed when rebuilding assets or running browser tests, not in the
runtime image. The CI verifies that generated assets match their sources.

## Documentation

- [Configuration](docs/configuration.md)
- [Installation: Traefik + Cloudflare Access](docs/installation.md)
- [Architecture and encryption](docs/architecture.md)
- [HTTP and resumable upload protocol](docs/api.md)

## Scope and limitations

This is a personal MVP, not a multi-user file service. There are no users,
public shares, file previews, editing of saved text entries or automatic
passphrase rotation. Search decrypts metadata into process memory at startup;
the expected collection is small. Rich text intentionally excludes scripts,
inline styling and embedded media; pasted images are removed and remote image
loading is blocked by CSP. Deletion is not secure
erasure of SSDs, snapshots or backups. Interrupted uploads remain resumable
until their file or entry is deleted or the entry expires.

The server is trusted: encryption protects stored data and backups, **not**
an attacker controlling the running server, its environment or the passphrase.
Do not treat AI-generated code as an independently audited cryptographic product.