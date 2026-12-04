# Configuration

All configuration uses environment variables with the `TRANSFER_` prefix.
Invalid values fail startup; there is no fallback to an unencrypted mode.

| Variable | Default | Description |
| --- | --- | --- |
| `TRANSFER_PASSPHRASE` | required unless `_FILE` is set | Nonempty secret used to derive the encryption key. Prefer a long, unique random passphrase. |
| `TRANSFER_PASSPHRASE_FILE` | unset | Read the passphrase from a UTF-8 file, e.g. `/run/secrets/transfer_passphrase`. One trailing LF or CRLF is removed; other whitespace is significant. Cannot be combined with `TRANSFER_PASSPHRASE`. |
| `TRANSFER_ADDR` | `:8080` | HTTP listen address. Use `127.0.0.1:8080` outside a private Docker network. |
| `TRANSFER_DATA_DIR` | `/data` | Persistent writable directory, owned by UID/GID 65532 in Docker. Only one process may use it at a time. |
| `TRANSFER_MAX_FILE_SIZE` | `5368709120` | Maximum bytes **per file** (5 GiB). Positive integer, maximum 1 TiB. |
| `TRANSFER_UPLOAD_TIMEOUT` | `15m` | Maximum read duration of one upload request; minimum `1s`. Align proxy timeouts. |
| `TRANSFER_CLEANUP_INTERVAL` | `1m` | Interval for deletion of expired entries; minimum `1s`. Expired entries become inaccessible immediately and are also removed at startup. |

Fixed protocol limits: 50 MiB per upload chunk, 10 MiB UTF-8 text per entry,
1024 bytes per title/filename (the title form conservatively allows 256
characters), 100 files per entry and 1000 entries per bulk-delete request.
The upload chunk size is advertised by `/api/config`.

Entries without an expiry are never automatically deleted. Incomplete uploads
also remain until explicitly removed or until their parent entry expires.
Changing retention configuration does not silently remove permanent entries.
The expiry picker uses the browser's local timezone and transmits an absolute
UTC timestamp; display follows the browser's locale/timezone.

The Compose-only variables `TRANSFER_HOST`, `TRANSFER_SECRET_FILE`,
`TRAEFIK_NETWORK` and `TRAEFIK_CERTRESOLVER` configure routing/secret mounts,
not the Go process; see `.env.example`.

`CF-Connecting-IP` is parsed as an IP address for HTTP logs only, with the direct
remote address as fallback. It is never authentication, authorization, a
trusted proxy decision or a rate-limit bypass. Logs omit request bodies, search
queries, passphrases, titles and filenames.

`transfer -version` prints linker-supplied version/commit/date.
`transfer -healthcheck` checks the local `/healthz` endpoint without loading the
passphrase or opening the database. Docker uses it automatically.
