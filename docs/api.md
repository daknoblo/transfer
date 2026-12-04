# HTTP API and resumable uploads

Every endpoint is private behind your external access boundary. There is no
application authentication or sharing token. JSON/text responses use no-store.
All mutation requests need `X-Transfer-Request: 1`; browser requests must also
be same-origin. JSON bodies need `Content-Type: application/json`.
Errors are JSON `{"error":"German message"}` with an appropriate non-2xx status.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/healthz` | 204 while HTTP is ready |
| GET | `/api/config` | Maximum file/content sizes, chunk size and version |
| GET | `/api/entries?q=…&sort=created&order=desc` | Summaries plus actual `disk_usage` in bytes; sort `created`, `expires`, `size`, `type`; `asc`/`desc` |
| POST | `/api/entries` | Create `{title,type,content,language,expires}`; type `code`, `markdown`, `rich`, `text`, `files`; nullable RFC3339 expiry |
| GET | `/api/entries/<id>` | Raw entry, sanitized server-rendered `html` and all file/offset metadata |
| DELETE | `/api/entries/<id>` | Delete entry and attachments |
| POST | `/api/entries/delete` | Bulk delete `{"ids":["…"]}` |
| GET | `/raw/<id>` | Exact saved source, `text/plain; charset=utf-8` |
| GET | `/download/<id>` | Exact saved source as attachment with format/language extension |
| POST | `/api/entries/<id>/files` | Initiate `{name,size,last_modified}`; size and browser lastModified are integer bytes/milliseconds |
| PUT | `/api/entries/<id>/files/<file>` | Append one exact binary chunk at `Upload-Offset` |
| POST | `/api/entries/<id>/files/<file>/complete` | Mark complete only when persisted offset equals declared size |
| DELETE | `/api/entries/<id>/files/<file>` | Remove an attachment, including an incomplete upload |
| GET | `/api/entries/<id>/files/<file>/download` | Stream a completed attachment; always octet-stream + attachment, original name |

IDs are random 32-character lowercase hexadecimal strings. Never construct
filesystem paths from user input. Expired/deleted/missing entries return 404;
an upload with a stale offset or an incomplete completion returns 409.
Expiry is absolute; a missing expiry means no automatic deletion.

## Upload sequence

1. Create an entry, then initiate each file. The result includes its random
   `id`, total `size`, persisted `offset` (initially 0), `chunks` and `complete`.
2. Fetch `chunk_size` from `/api/config` (currently 52,428,800 bytes).
3. PUT raw bytes with `Content-Length` and `Upload-Offset: <current offset>`.
   Body length must be exactly `min(chunk_size, size-offset)`; arbitrary tiny
   intermediate chunks and chunked-transfer bodies without a length are rejected.
   The response includes updated file metadata and an `Upload-Offset` header.
4. Only advance after success. On any failure/lost response, GET the parent
   entry, use its authoritative file offset, and resend the uncommitted chunk.
   Never assume that a lost response means the chunk was not committed.
5. POST `complete` after all bytes are acknowledged. This is idempotent.
   Empty files skip PUT and complete at offset 0.
6. Downloads are available only after completion. HTTP range/resumable downloads
   are not supported; upload resumption is independent from downloads.

The browser matches resumed selections by name, size and lastModified from the
original File metadata. This is a convenience check, not a cryptographic proof
that a reselected local file is identical: do not modify an original mid-upload.
There is no temporary-upload expiry separate from the parent entry's expiry.
Unfinished uploads are visible and can be individually removed.

`raw` for rich text returns the **sanitized stored HTML source**, not unsanitized
clipboard HTML. Syntax highlighting and Markdown rendering never mutate source
code/text; rendered HTML is a separate response field.
