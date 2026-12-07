# Configuration

Application configuration uses environment variables with the `TRANSFER_`
prefix. Invalid values fail startup; there is no fallback to an unencrypted
mode. The Compose example sets only the required passphrase from `.env`.
**Lost passphrase = lost data**; there is no reset or recovery key.

| Variable | App default | Image default | Description |
| --- | --- | --- | --- |
| `TRANSFER_PASSPHRASE` | required unless `_FILE` is set | unset | Nonempty secret used to derive the encryption key. Prefer a long, unique random passphrase. |
| `TRANSFER_PASSPHRASE_FILE` | unset | unset | Optionally read the passphrase from a UTF-8 file, e.g. `/run/secrets/transfer_passphrase`. One trailing LF or CRLF is removed; other whitespace is significant. Cannot be combined with `TRANSFER_PASSPHRASE`. |
| `TRANSFER_ADDR` | `:8080` | `:8080` | HTTP listen address. Use `127.0.0.1:8080` when running the binary locally. Published Docker ports need separate host-level access protection. |
| `TRANSFER_DATA_DIR` | `/appdata` | `/appdata` | Persistent writable directory, owned by UID/GID 65532 in Docker. Prepare bind-mount ownership before startup. Only one process may use it at a time. |
| `TRANSFER_MAX_FILE_SIZE` | `5368709120` | app default | Maximum bytes **per file** (5 GiB). Positive integer, maximum 1 TiB. |
| `TRANSFER_UPLOAD_TIMEOUT` | `15m` | app default | Maximum read duration of one upload request; minimum `1s`. Align proxy timeouts. |
| `TRANSFER_CLEANUP_INTERVAL` | `1m` | app default | Interval for deletion of expired entries; minimum `1s`. Expired entries become inaccessible immediately and are also removed at startup. |
| `TZ` | system timezone | `Europe/Berlin` | Server/log timezone; IANA timezone data is embedded in the binary. Does not change browser-local date display. |
| `TMPDIR`, `SQLITE_TMPDIR` | system defaults | `/appdata` | Keep fallback temporary files inside the writable volume. Override together with a custom `TRANSFER_DATA_DIR`; SQLite temporary tables/sorts use memory. |

Fixed protocol limits: 50 MiB per upload chunk, 10 MiB UTF-8 text per entry,
1024 bytes per title/filename (the title form conservatively allows 256
characters), 100 files per entry and 1000 entries per bulk-delete request.
The upload chunk size is advertised by `/api/config`.

Entries without an expiry are never automatically deleted. Incomplete uploads
also remain until explicitly removed or until their parent entry expires.
Changing retention configuration does not silently remove permanent entries.
The expiry picker uses the browser's local timezone and transmits an absolute
UTC timestamp; display follows the browser's locale/timezone.

The image runs as nonroot UID/GID 65532. The Compose bind mount `./appdata`
must first be prepared with `mkdir -p appdata && sudo chown 65532:65532 appdata`;
bind mounts do not inherit image ownership. Startup tests writability and fails
with that command if it cannot write; it never starts as root. Fresh named
volumes still inherit the ownership of `/appdata`. The image writes only
under `/appdata` and works with an optional read-only root filesystem, without
a `/tmp` tmpfs. Uploads do not use multipart parsing: their encrypted atomic
temporary files live beside the destination chunks and are recovered at startup.
SQLite database/WAL files also live under `/appdata`.

The HTTP shutdown deadline is five seconds. At the deadline, connections close;
the app waits for handlers to finish before closing SQLite. Incomplete chunks
do not advance the saved offset and can be resent. No Compose
`stop_grace_period` override is needed: the container smoke test verifies shutdown
and database close in less than eight seconds, within Docker's default ten seconds.

`CF-Connecting-IP` is parsed as an IP address for HTTP logs only, with the direct
remote address as fallback. It is never authentication, authorization, a
trusted proxy decision or a rate-limit bypass. Logs omit request bodies, search
queries, passphrases, titles and filenames.

`transfer -version` prints linker-supplied version/commit/date.
`transfer -healthcheck` checks the local `/healthz` endpoint without loading the
passphrase or opening the database. Docker uses it automatically.
