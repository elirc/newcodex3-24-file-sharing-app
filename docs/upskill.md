# File Sharing App Upskill Lab

This guide turns the Dropbox-lite app into a training lab for presigned S3 flows, folder hierarchies, quota enforcement, secure share links, and multipart upload design. It is written for a junior engineer working toward mid-level ownership: every claim points at a line you can open, and every exercise has a **Check** you can run or grep.

## Contents

1. [Before You Start](#before-you-start)
2. [System Map](#system-map)
3. [The Request Lifecycle](#the-request-lifecycle)
4. [Endpoint Catalog](#endpoint-catalog)
5. [Feature Traces](#feature-traces)
6. [Concept Chapters](#concept-chapters)
7. [Senior Review Findings](#senior-review-findings)
8. [Debugging Scenarios](#debugging-scenarios)
9. [Exercise Ladder](#exercise-ladder)
10. [Compared With The .NET Twin](#compared-with-the-net-twin)
11. [Interview Prep From This Code](#interview-prep-from-this-code)
12. [Verification Notes](#verification-notes)

## Before You Start

This repo is a standalone copy of `apps/24-file-sharing-app` from the monorepo [elirc/newcodex3](https://github.com/elirc/newcodex3). It needs three things that live only there:

- `@learning/shared` ([packages/shared](https://github.com/elirc/newcodex3/tree/main/packages/shared)): `asyncRoute` and `errorHandler` ([http.ts](https://github.com/elirc/newcodex3/blob/main/packages/shared/src/http.ts)), `requireAuth` and `SessionUser` ([rbac.ts](https://github.com/elirc/newcodex3/blob/main/packages/shared/src/rbac.ts)), `ConflictError` and `NotFoundError` ([errors.ts](https://github.com/elirc/newcodex3/blob/main/packages/shared/src/errors.ts)).
- `../../../tsconfig.base.json`, which both [server/tsconfig.json](../server/tsconfig.json) and [client/tsconfig.json](../client/tsconfig.json) extend.
- The monorepo root `package.json` for the `-w` commands.

At runtime it also needs PostgreSQL (`DATABASE_URL`) and, for the presigner, AWS credentials plus `S3_BUCKET` and `AWS_REGION` ([s3.ts L4-L5](../server/src/storage/s3.ts#L4-L5); the defaults are `learning-file-sharing` and `us-east-1`). There are no tests and no `prisma/migrations` folder.

**Inferred commands (not run; from the newcodex3 root):**

| Goal | Command |
| --- | --- |
| Install | `npm install` |
| Run API (port 4024 unless `PORT`, [index.ts L23](../server/src/index.ts#L23)) | `npm run dev -w @learning/file-sharing-app-server` |
| Run UI | `npm run dev -w @learning/file-sharing-app-client` |
| Seed (destructive: deletes all rows first) | `npm run seed -w @learning/file-sharing-app-server` |

Every exercise below runs with `grep` or with `node --test` on a scratch `.mjs` file into which you copy a pure function from the source. Nothing needs installing.

## System Map

```text
client/src/App.tsx           drop zone + simulated progress (setInterval), static nodes, no fetch

server/src/index.ts          helmet, cors, json(1mb), header-based demo user, /health, errorHandler
  -> files/routes.ts         5 routes, all requireAuth, all zod-parsed
     -> files/service.ts     assertFolder, createFolder, listFolder, initiateUpload, completeUpload, createResumableUploadSession
        -> files/quota.ts    assertWithinQuota (bigint arithmetic)
        -> storage/s3.ts     storageKeyFor, presigned PUT (900 s), presigned GET (300 s)
  -> shares/routes.ts        create (requireAuth) + public resolve
     -> shares/service.ts    random token, sha256 hash, bcrypt password, expiry, maxDownloads
```

The browser is meant to talk to two different servers: the API for metadata and S3 for bytes.

```text
browser --POST /api/files/uploads--> API  (quota check, FileNode + UploadSession rows, presign)
browser <---- uploadUrl ------------ API
browser --PUT bytes----------------> S3   (API not involved)
browser --POST .../complete--------> API  (session COMPLETED, usedBytes += declared size)
```

File inventory (`wc -l`):

| File | Lines | Role |
| --- | --- | --- |
| [server/src/index.ts](../server/src/index.ts) | 25 | Wiring and demo identity |
| [server/src/files/routes.ts](../server/src/files/routes.ts) | 44 | Folder and upload routes |
| [server/src/files/service.ts](../server/src/files/service.ts) | 102 | Folder tree, upload lifecycle |
| [server/src/files/quota.ts](../server/src/files/quota.ts) | 12 | Quota invariant |
| [server/src/storage/s3.ts](../server/src/storage/s3.ts) | 25 | S3 key and presign adapter |
| [server/src/shares/routes.ts](../server/src/shares/routes.ts) | 23 | Share routes |
| [server/src/shares/service.ts](../server/src/shares/service.ts) | 58 | Share create and resolve |
| [server/prisma/schema.prisma](../server/prisma/schema.prisma) | 88 | `User`, `FileNode`, `UploadSession`, `ShareLink` |
| [server/prisma/seed.ts](../server/prisma/seed.ts) | 28 | One user, one folder, one file |
| [client/src/App.tsx](../client/src/App.tsx) | 57 | Upload UI mock |

## The Request Lifecycle

[index.ts](../server/src/index.ts) registers, in order: `helmet()` ([L10](../server/src/index.ts#L10)); CORS for one origin with credentials ([L11](../server/src/index.ts#L11)); `express.json({ limit: "1mb" })` ([L12](../server/src/index.ts#L12)); a demo-identity middleware ([L13-L16](../server/src/index.ts#L13-L16)) that sets `req.user.id` to the `x-user-id` header or `files-user-1`; the two routers ([L19-L20](../server/src/index.ts#L19-L20)); and the shared `errorHandler` ([L21](../server/src/index.ts#L21)).

Because `req.user` is always set, `requireAuth` never returns 401. Because the id comes from a header, anyone can act as anyone.

### Error to status mapping

The shared `errorHandler` turns an `AppError` into its `statusCode` and **everything else into a bare 500**.

| Error | Thrown at | Status |
| --- | --- | --- |
| Folder not found / not yours / not a folder | [files/service.ts L11](../server/src/files/service.ts#L11) | 404 |
| User row missing | [L39](../server/src/files/service.ts#L39) | 404 |
| Upload session not found, not yours, or not `INITIATED` | [L75](../server/src/files/service.ts#L75) | 404 |
| Negative size | [quota.ts L4](../server/src/files/quota.ts#L4) | 409 (a 400 would fit better) |
| Quota exceeded | [quota.ts L6-L10](../server/src/files/quota.ts#L6-L10) | 409 with `usedBytes`, `quotaBytes`, `additionalBytes` as strings |
| File not found / no storage key (create share) | [shares/service.ts L15](../server/src/shares/service.ts#L15) | 404 |
| Share missing or expired | [L41](../server/src/shares/service.ts#L41) | 404 |
| Download limit reached | [L42](../server/src/shares/service.ts#L42) | 409 |
| Missing or wrong password | [L45](../server/src/shares/service.ts#L45) | 409 (a 401 or 403 would fit better) |
| Any zod failure (missing `fileName`, bad `expiresAt`, short password) | route `.parse` calls | **500** |
| Duplicate name in the same folder (`@@unique([ownerId, parentId, name])`) | Prisma `P2002` | **500** |
| `JSON.stringify` on a response containing `BigInt` | `res.json` | **500** (Finding 1) |

## Endpoint Catalog

| Method + path | Lines | Auth | Validation | Service |
| --- | --- | --- | --- | --- |
| `GET /api/files?parentId=` | [files/routes.ts L8-L11](../server/src/files/routes.ts#L8-L11) | requireAuth | optional string | `listFolder` |
| `POST /api/files/folders` | [L13-L16](../server/src/files/routes.ts#L13-L16) | requireAuth | `name` min 1, optional `parentId` | `createFolder` |
| `POST /api/files/uploads` | [L18-L26](../server/src/files/routes.ts#L18-L26) | requireAuth | `fileName`, `mimeType` min 1; `sizeBytes` coerced to bigint | `initiateUpload` |
| `POST /api/files/uploads/resumable` | [L28-L37](../server/src/files/routes.ts#L28-L37) | requireAuth | as above plus optional positive-int `partSizeBytes` | `createResumableUploadSession` |
| `POST /api/files/uploads/:sessionId/complete` | [L39-L42](../server/src/files/routes.ts#L39-L42) | requireAuth | optional `checksum` | `completeUpload` |
| `POST /api/shares` | [shares/routes.ts L8-L16](../server/src/shares/routes.ts#L8-L16) | requireAuth | `fileNodeId`; ISO `expiresAt`; `password` min 8; positive-int `maxDownloads` | `createShareLink` |
| `POST /api/shares/public/:token/resolve` | [L18-L21](../server/src/shares/routes.ts#L18-L21) | none | optional `password` | `resolveShareLink` |

Missing on purpose or by omission: rename, move, delete, abort upload, list or revoke shares, and an owner download endpoint. `createPresignedDownloadUrl` is called only from the share resolver, so today an owner can only download their own file by creating a share link to it.

## Feature Traces

### Trace 1: List a folder

`GET /api/files?parentId=<folderId>`:

1. [files/routes.ts L9](../server/src/files/routes.ts#L9) parses `parentId` as an optional string.
2. [files/service.ts L27](../server/src/files/service.ts#L27): if a `parentId` is given, `assertFolder` ([L8-L12](../server/src/files/service.ts#L8-L12)) requires a row with that id, the caller as owner, and `type: "FOLDER"`. Another user's folder and a file id both produce 404.
3. [L28-L31](../server/src/files/service.ts#L28-L31) lists children; `parentId ?? null` turns "no parameter" into "root". Ordering is `type` then `name`. PostgreSQL sorts enum values in declaration order, so `FOLDER` (declared first, [schema.prisma L11](../server/prisma/schema.prisma#L11)) is expected to list before `FILE` (not run).
4. `res.json({ nodes })`. Every `FileNode` has a `sizeBytes BigInt` column ([schema.prisma L42](../server/prisma/schema.prisma#L42)), so any non-empty listing contains `bigint` values and serialization throws (Finding 1).

### Trace 2: Create a folder

`POST /api/files/folders` with `{ "name": "Contracts", "parentId": "<folderId>" }`: zod ([files/routes.ts L14](../server/src/files/routes.ts#L14)), parent check ([files/service.ts L15](../server/src/files/service.ts#L15)), insert ([L16-L23](../server/src/files/service.ts#L16-L23)). Uniqueness comes from `@@unique([ownerId, parentId, name])` ([schema.prisma L50](../server/prisma/schema.prisma#L50)): a duplicate inside a folder is a Prisma error (500). At the root `parentId` is `NULL`, and PostgreSQL treats `NULL`s as distinct in unique indexes by default, so two root folders named `Contracts` are both accepted.

### Trace 3: Start a single-part upload

`POST /api/files/uploads` with `{ "fileName": "deck.pdf", "sizeBytes": "2400000", "mimeType": "application/pdf" }`:

1. [files/routes.ts L19-L24](../server/src/files/routes.ts#L19-L24): `z.coerce.bigint()` turns `"2400000"` or `2400000` into `2400000n`.
2. [files/service.ts L35](../server/src/files/service.ts#L35): parent folder check, **outside** the transaction.
3. [L37](../server/src/files/service.ts#L37): `prisma.$transaction(async (tx) => ...)`, an interactive transaction.
4. [L38-L40](../server/src/files/service.ts#L38-L40): load the user and call `assertWithinQuota(used, quota, size)`. The check compares against `usedBytes`, which only grows on *completion* ([L81](../server/src/files/service.ts#L81)); in-flight uploads are not counted (Finding 2).
5. [L42-L51](../server/src/files/service.ts#L42-L51): create the `FILE` node immediately, with the declared size. There is no "pending" status on `FileNode`, so the file shows up in listings before a byte has been uploaded (Finding 5).
6. [L53-L54](../server/src/files/service.ts#L53-L54): compute `storageKey = ownerId/fileNodeId/fileName` ([s3.ts L7-L9](../server/src/storage/s3.ts#L7-L9)) and write it back. The node id in the middle makes keys unique even for identical file names.
7. [L56-L65](../server/src/files/service.ts#L56-L65): create the `UploadSession` with `expiresAt` one hour out.
8. [L67](../server/src/files/service.ts#L67): presign a `PutObjectCommand` with `Bucket`, `Key`, `ContentType`, valid for 900 seconds ([s3.ts L11-L17](../server/src/storage/s3.ts#L11-L17)). Signing happens inside the transaction.
9. [L68](../server/src/files/service.ts#L68) returns `{ fileNode, session, uploadUrl }`, the transaction commits, and the route calls `res.status(201).json(...)`. Both `fileNode.sizeBytes` and `session.sizeBytes` are `bigint`, so this is the point where Finding 1 turns a committed success into a 500.

### Trace 4: Complete an upload

`POST /api/files/uploads/:sessionId/complete` with `{ "checksum": "..." }`:

1. [files/service.ts L74-L75](../server/src/files/service.ts#L74-L75): find the session by id, owner, and `status: "INITIATED"`. A second call for the same session is a 404, so completion is not idempotent from the client's view.
2. [L77-L80](../server/src/files/service.ts#L77-L80): store the client's checksum on the node. Nothing compares it with anything.
3. [L81](../server/src/files/service.ts#L81): `usedBytes += session.sizeBytes`, the **declared** size from step 1 of Trace 3, not the size of the object in S3.
4. [L82](../server/src/files/service.ts#L82): mark the session `COMPLETED`.
5. Return the node, which again contains `bigint` fields.

Not checked: whether the object exists in S3 (no `HeadObjectCommand` anywhere), whether its size matches, whether the session's `expiresAt` ([schema.prisma L67](../server/prisma/schema.prisma#L67)) has passed.

### Trace 5: "Resumable" upload session

`POST /api/files/uploads/resumable` calls `initiateUpload` first ([files/service.ts L89](../server/src/files/service.ts#L89)), which commits its transaction, then computes `partCount = ceil(size / partSize)` ([L90-L91](../server/src/files/service.ts#L90-L91)) and returns that many entries that all carry **the same single-part `uploadUrl`** ([L96-L100](../server/src/files/service.ts#L96-L100); the comment at [L98](../server/src/files/service.ts#L98) says production would presign `UploadPart` per part). The custom `partSizeBytes` is not saved: the session row keeps its default of 5,242,880 ([schema.prisma L64](../server/prisma/schema.prisma#L64)), and `uploadId` and `completedParts` ([L60](../server/prisma/schema.prisma#L60), [L66](../server/prisma/schema.prisma#L66)) are never written by any code.

### Trace 6: Create a share link

`POST /api/shares` with `{ "fileNodeId": "...", "expiresAt": "2026-12-31T00:00:00Z", "password": "correct-horse", "maxDownloads": 3 }`:

1. [shares/routes.ts L9-L14](../server/src/shares/routes.ts#L9-L14): `expiresAt` must be an ISO datetime string (a past date is accepted); `password` at least 8 characters; `maxDownloads` a positive integer.
2. [shares/service.ts L14-L15](../server/src/shares/service.ts#L14-L15): the node must be the caller's and have a `storageKey`. Folders have none, so folders cannot be shared; a file whose upload never completed *does* have one (set at initiate), so it can be shared.
3. [L17](../server/src/shares/service.ts#L17): 32 random bytes, base64url-encoded (43 characters).
4. [L22](../server/src/shares/service.ts#L22): only `sha256(token)` is stored (`tokenHash @unique`, [schema.prisma L79](../server/prisma/schema.prisma#L79)). A database leak does not reveal usable tokens.
5. [L23](../server/src/shares/service.ts#L23): optional bcrypt hash with cost 12.
6. [L29-L32](../server/src/shares/service.ts#L29-L32): returns the raw token inside a URL **once**, plus the full `share` row, which includes `tokenHash` and `passwordHash` (Finding 11). `ShareLink` has no `BigInt` columns, so this response serializes fine.

### Trace 7: Resolve a share link

`POST /api/shares/public/:token/resolve` with `{ "password": "correct-horse" }`, all inside one transaction ([shares/service.ts L36](../server/src/shares/service.ts#L36)):

1. Hash the presented token and look it up by the unique hash, including the file ([L37-L40](../server/src/shares/service.ts#L37-L40)).
2. Missing or expired: 404 ([L41](../server/src/shares/service.ts#L41)). Using the same 404 for both avoids telling a guesser which tokens once existed.
3. Download limit: 409 ([L42](../server/src/shares/service.ts#L42)).
4. Password: `bcrypt.compare` when a hash exists; missing or wrong is 409 ([L43-L46](../server/src/shares/service.ts#L43-L46)).
5. Increment `downloadCount` ([L49](../server/src/shares/service.ts#L49)).
6. Presign a `GET` valid for 300 seconds with `Content-Disposition: attachment; filename="..."`, quotes stripped from the name ([s3.ts L19-L25](../server/src/storage/s3.ts#L19-L25)).
7. Return `fileName`, `sizeBytes` converted with `.toString()` (the one place the code handles `BigInt` correctly, [L54](../server/src/shares/service.ts#L54)), and `downloadUrl`.

The counter counts **URL issuances**, not downloads: one resolved URL can be fetched many times during its 300 seconds.

### Trace 8: The client mock

[App.tsx](../client/src/App.tsx) shows two hard-coded nodes ([L6-L9](../client/src/App.tsx#L6-L9)) and a 5 GiB quota constant ([L14](../client/src/App.tsx#L14)) that matches the seed user ([seed.ts L12](../server/prisma/seed.ts#L12)) but not the schema default of 10 GiB ([schema.prisma L25](../server/prisma/schema.prisma#L25)). Dropping files ([L32](../client/src/App.tsx#L32)) calls `addUpload` ([L16-L23](../client/src/App.tsx#L16-L23)): a `setInterval` adds 18 percentage points every 450 ms and a `setTimeout` clears it at 3,000 ms, which is six ticks (108, clamped to 100). Usage counts queued uploads immediately ([L13](../client/src/App.tsx#L13)), so the client is closer to "reserve on initiate" than the server is.

## Concept Chapters

### 1. Presigned URLs: authorization without proxying bytes

A presigned URL is a normal S3 request whose signature was computed by someone holding credentials, with the expiry baked into the query string. The API decides *whether* you may upload (quota, folder ownership) and then hands you a capability that S3 itself verifies. Here:

- Upload URLs are scoped to one `Bucket`, one `Key`, and one `ContentType` for 900 seconds ([s3.ts L12-L16](../server/src/storage/s3.ts#L12-L16)).
- Download URLs add `ResponseContentDisposition` so the browser saves rather than renders, for 300 seconds ([L20-L24](../server/src/storage/s3.ts#L20-L24)).

What the upload URL here does **not** pin is the size. The `PutObjectCommand` has no `ContentLength`, so the declared `sizeBytes` is just a number the server believed. Two standard ways to bind size: include `ContentLength` in the signed command (the client must then send exactly that many bytes), or use a presigned **POST** policy with a `content-length-range` condition. Either way, verifying with `HeadObject` at completion is the backstop.

### 2. Quota as a reservation problem

`assertWithinQuota` ([quota.ts L3-L12](../server/src/files/quota.ts#L3-L12)) is a correct pure function: `bigint` arithmetic avoids the 2^53 precision cliff of `number` for byte counts, negative sizes are rejected, and the error carries the numbers as strings for the client. The problem is the inputs. `usedBytes` only grows on completion, so the "used" figure ignores every upload that is in flight. Two parallel 4 GB initiates against a 5 GiB quota each see the same `usedBytes` and both pass (Exercise 8 runs exactly this).

Two fixes, from simple to robust:

1. **Reserve on initiate.** Add `reservedBytes`; at initiate, `UPDATE "User" SET "reservedBytes" = "reservedBytes" + $size WHERE id = $id AND "usedBytes" + "reservedBytes" + $size <= "quotaBytes"` and treat zero updated rows as "over quota". The condition and the write are one statement, so concurrent requests cannot both pass. On complete, move the actual size from reserved to used; on abort or expiry, release it.
2. **Lock the row.** `SELECT ... FOR UPDATE` inside the transaction serializes initiates per user. Prisma has no `forUpdate` option, so this needs `$queryRaw`.

Under PostgreSQL's default READ COMMITTED isolation, the current read-then-check code inside `$transaction` gives no protection against the race.

### 3. Share tokens: what to store, what to show

The share design gets the important parts right, and they are worth memorizing as a checklist:

- **Entropy:** `crypto.randomBytes(32)` is 256 bits ([shares/service.ts L17](../server/src/shares/service.ts#L17)). Guessing is not a realistic attack.
- **Storage:** only `sha256(token)` is stored ([L9-L11](../server/src/shares/service.ts#L9-L11), [L22](../server/src/shares/service.ts#L22)). A fast hash is appropriate here because the input is already high-entropy random data; a slow hash such as bcrypt is for low-entropy human passwords, which is exactly how the optional password is treated ([L23](../server/src/shares/service.ts#L23)).
- **Lookup:** by the unique hash ([L38](../server/src/shares/service.ts#L38)), which means no string comparison of secrets in application code.
- **Display:** the raw token appears once, in the creation response URL ([L31](../server/src/shares/service.ts#L31)).

The remaining gaps are lifecycle (no revoke, no list, no max expiry) and the response shape (Finding 11).

### 4. Multipart uploads, and what "resumable" would need

S3 multipart upload has three calls: `CreateMultipartUpload` returns an `UploadId`; each `UploadPart` (part numbers 1 to 10,000; every part except the last at least 5 MiB) returns an `ETag`; `CompleteMultipartUpload` sends the list of part numbers and ETags. Resuming after a network failure means asking which parts already succeeded (`ListParts`) or remembering their ETags yourself.

The schema already has the columns for that: `uploadId` ([schema.prisma L60](../server/prisma/schema.prisma#L60)), `partSizeBytes` ([L64](../server/prisma/schema.prisma#L64)), and `completedParts Json @default("[]")` ([L66](../server/prisma/schema.prisma#L66)). The service uses none of them. The default part size 5,242,880 is exactly 5 MiB, the S3 minimum. The route accepts any positive `partSizeBytes` ([files/routes.ts L34](../server/src/files/routes.ts#L34)), including 1, which S3 would reject and which makes the part array enormous (Finding 7).

### 5. `BigInt` at the JSON boundary

Prisma returns `BigInt` columns as JavaScript `bigint`. `JSON.stringify` throws `TypeError: Do not know how to serialize a BigInt` on any `bigint` it meets, and Express's `res.json` uses `JSON.stringify`. The three common fixes are: convert at the edge (`sizeBytes.toString()`, as [shares/service.ts L54](../server/src/shares/service.ts#L54) already does); map rows to DTOs that never expose raw Prisma types; or install a global `BigInt.prototype.toJSON`, which is quick but changes behaviour process-wide. Strings are safer than `Number(...)` for byte counts above 2^53.

### 6. Trees with adjacency lists

`FileNode.parentId` referencing `FileNode.id` ([schema.prisma L37-L39](../server/prisma/schema.prisma#L37-L39)) is the adjacency-list model: one row per node, children found by `parentId`. It is cheap to insert and to list one level ([files/service.ts L28-L31](../server/src/files/service.ts#L28-L31)). It gets harder for "move folder" (you must forbid moving a folder under its own descendant), "delete folder recursively", and breadcrumbs, which need a recursive CTE or a materialized path. None of those features exist here yet, which is why the model has not been stressed. Note also that nothing enforces "parent must be a FOLDER" at the database level; only `assertFolder` does.

## Senior Review Findings

Evidence is a line you can open; "verified" means also reproduced with `node --test` on extracted logic.

**1. `BigInt` makes most file endpoints fail after their writes commit.** `FileNode.sizeBytes` and `UploadSession.sizeBytes` are `BigInt` ([schema.prisma L42](../server/prisma/schema.prisma#L42), [L63](../server/prisma/schema.prisma#L63)). `listFolder` (non-empty), `createFolder`, `initiateUpload`, `createResumableUploadSession`, and `completeUpload` all return those rows to `res.json`, and `JSON.stringify` throws on `bigint` (verified). The shared handler turns that into a 500. For initiate and complete the transaction has already committed, so the client sees a failure while the node, session, and `usedBytes` increment are real. *Fix:* DTO mappers that stringify sizes, as `resolveShareLink` already does.

**2. Quota is checked against completed uploads only.** [files/service.ts L40](../server/src/files/service.ts#L40) checks `usedBytes`; [L81](../server/src/files/service.ts#L81) is the only place it grows. Parallel initiates oversubscribe the quota (verified with two 4 GB checks against 5 GiB). *Fix:* atomic reservation (Concept 2).

**3. Completion trusts the client's declared size and never checks S3.** [L81](../server/src/files/service.ts#L81) adds `session.sizeBytes`, which came from the request; the presigned PUT does not bind `ContentLength` ([s3.ts L12-L16](../server/src/storage/s3.ts#L12-L16)). Declaring 1 byte and uploading gigabytes bypasses the quota; completing without uploading creates a file whose object does not exist. *Fix:* `HeadObject` at completion; use its `ContentLength` for accounting; sign `ContentLength` or use a POST policy.

**4. Upload session expiry is stored but never enforced.** `expiresAt` is written ([files/service.ts L63](../server/src/files/service.ts#L63)) and never read: `grep -rn expiresAt server/src/files` prints only that line. `ABORTED` is never set (`grep -rn ABORTED server/src` prints nothing). *Fix:* reject completion after expiry; a sweeper that aborts expired sessions and deletes their nodes.

**5. Files are visible before they exist.** The `FILE` node is created at initiate ([L42-L51](../server/src/files/service.ts#L42-L51)) and `listFolder` has no status filter ([L28-L31](../server/src/files/service.ts#L28-L31)). Abandoned uploads leave permanent ghost entries that also block their name via the unique constraint. *Fix:* a `status` on `FileNode` (`PENDING`/`READY`) filtered in listings, or create the node at completion.

**6. The "resumable" endpoint is a single-part upload with a part list attached.** Every part gets the same URL ([L99](../server/src/files/service.ts#L99)); `uploadId` and `completedParts` are never written; the requested `partSizeBytes` is not persisted. *Fix:* real `CreateMultipartUpload` + per-part `UploadPart` presigns + a completion that sends ETags.

**7. `partSizeBytes` is unbounded below.** [files/routes.ts L34](../server/src/files/routes.ts#L34) accepts any positive integer. With `partSizeBytes: 1`, a 10 GiB file asks `Array.from` for 10,737,418,240 elements, which throws `RangeError: Invalid array length` (verified); a 1 MB file returns a million-entry response. Either way it happens after `initiateUpload` committed. *Fix:* `min(5 * 1024 * 1024)` and a cap of 10,000 parts.

**8. Share download limits can be exceeded under concurrency.** [shares/service.ts L42](../server/src/shares/service.ts#L42) reads the count and [L49](../server/src/shares/service.ts#L49) increments it later in the same READ COMMITTED transaction, so two concurrent resolves at `maxDownloads - 1` can both pass. And one presigned URL can be reused for 300 seconds. *Fix:* `updateMany({ where: { id, downloadCount: { lt: max } }, data: { increment } })` and check the affected count; shorter download URLs or a download proxy if the limit must be exact.

**9. Wrong passwords return 409 and are not rate-limited.** [L45](../server/src/shares/service.ts#L45) throws `ConflictError`; the public route ([shares/routes.ts L18-L21](../server/src/shares/routes.ts#L18-L21)) has no throttling. bcrypt cost 12 slows each guess but does not stop an online attack against a weak 8-character password. *Fix:* 401 or 403; per-token attempt counters with lockout.

**10. Share expiry is not validated.** `expiresAt` only needs to parse ([shares/routes.ts L11](../server/src/shares/routes.ts#L11)); a date in the past creates a dead link, and there is no maximum lifetime. *Fix:* require future dates and cap at a policy maximum.

**11. Share creation returns the stored hashes.** [shares/service.ts L29-L32](../server/src/shares/service.ts#L29-L32) returns the whole `share` row, including `tokenHash` and `passwordHash`. Only the owner sees it, but hashes should not leave the server. *Fix:* return `{ id, url, expiresAt, maxDownloads }`.

**12. Unfinished uploads can be shared.** [L15](../server/src/shares/service.ts#L15) only requires a `storageKey`, which is set at initiate ([files/service.ts L54](../server/src/files/service.ts#L54)). A share for a never-uploaded file resolves to a presigned GET for a missing object. *Fix:* require a completed status (Finding 5).

**13. Root-level names are not unique.** `@@unique([ownerId, parentId, name])` ([schema.prisma L50](../server/prisma/schema.prisma#L50)) does not stop duplicates when `parentId` is `NULL` in PostgreSQL. *Fix:* a partial unique index on `(ownerId, name) WHERE "parentId" IS NULL`, or `NULLS NOT DISTINCT` on PostgreSQL 15 and later.

**14. Validation and constraint errors are 500s.** zod `.parse` calls in both route files and Prisma `P2002` reach the generic branch of the shared `errorHandler`. *Fix:* map `ZodError` to 400 and `P2002` to 409.

**15. Header identity.** [index.ts L13-L16](../server/src/index.ts#L13-L16): `x-user-id` decides who you are, with a default user. Every ownership filter in the services (`ownerId: actor.id`) is therefore advisory. *Fix:* real authentication before anything else.

## Debugging Scenarios

**"Upload initiate returns 500, but the `FileNode` and `UploadSession` rows exist in the database, and now listing that folder returns 500 too."** Two facts combine: the transaction commits before `res.json` runs, and `res.json` throws on `bigint` (Finding 1). The folder listing now contains a `bigint` as well, so it fails the same way. Confirm the mechanism with `node -e "JSON.stringify({a:1n})"`.

**"Complete returns 500, the client retries, and now it gets 404 Upload session."** The first call did complete: it set `COMPLETED` and incremented `usedBytes`, then failed to serialize the node. The retry's lookup requires `status: "INITIATED"` ([files/service.ts L74](../server/src/files/service.ts#L74)). Fix serialization first; then consider returning the existing node when a completed session is completed again.

**"A user is over quota but uploads keep succeeding."** Look for many `INITIATED` sessions for the user created close together ([schema.prisma L70](../server/prisma/schema.prisma#L70) indexes `[ownerId, status]` for exactly this query). Each passed the check against the same `usedBytes` (Finding 2).

**"Usage says 1 KB but the bucket has a 2 GB object under that user's prefix."** The declared size was small and the PUT was not size-bound (Finding 3). Compare `UploadSession.sizeBytes` with the object's actual size.

**"The share link worked four times with `maxDownloads: 3`."** Either concurrent resolves raced (Finding 8) or one URL was fetched repeatedly within 300 seconds. The counter counts resolves, not fetches.

**"Downloads save as `download` without the right name in some browsers."** Check `ResponseContentDisposition` ([s3.ts L23](../server/src/storage/s3.ts#L23)): it uses the plain `filename="..."` form, which does not reliably carry non-ASCII names; RFC 6266 adds `filename*=UTF-8''...`.

**"Two root folders with the same name."** Expected with a nullable column in a composite unique index (Finding 13).

## Exercise Ladder

### Level 1: Read and locate

**Exercise 1: Public surface.** Goal: find the only unauthenticated route.
**Check:** `grep -rn "router\.\(get\|post\)" server/src | grep -v requireAuth` prints exactly one line, `shares/routes.ts:18`.

**Exercise 2: Who presigns downloads?** Goal: confirm owners have no direct download path.
**Check:** `grep -rn "createPresignedDownloadUrl" server/src` prints 3 lines: the definition in `storage/s3.ts`, and the import and call in `shares/service.ts`.

**Exercise 3: Dead schema columns.** Goal: find columns no code writes.
**Check:** `grep -rn "completedParts\|uploadId\|ABORTED" server/src` prints nothing.

**Exercise 4: Where `bigint` is made safe.** Goal: find every `.toString()` on a size.
**Check:** `grep -rn "toString()" server/src` prints 4 lines: 3 in `files/quota.ts` (error meta) and 1 in `shares/service.ts` line 54. No file route converts sizes.

### Level 2: Run the pure logic

Create `files.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";

class ConflictError extends Error { constructor(m, meta) { super(m); this.statusCode = 409; this.meta = meta; } }
// quota.ts L3-L12
function assertWithinQuota(usedBytes, quotaBytes, additionalBytes) {
  if (additionalBytes < 0n) throw new ConflictError("Additional bytes cannot be negative");
  if (usedBytes + additionalBytes > quotaBytes) {
    throw new ConflictError("Storage quota exceeded", { usedBytes: usedBytes.toString(), quotaBytes: quotaBytes.toString(), additionalBytes: additionalBytes.toString() });
  }
}
```

**Exercise 5: Quota boundary.** Goal: the seed user (used 1 MiB, quota 5 GiB, [seed.ts L12](../server/prisma/seed.ts#L12)) can upload exactly the remainder and not one byte more.
**Check:** `assertWithinQuota(1_048_576n, 5_368_709_120n, 5_368_709_120n - 1_048_576n)` does not throw; the same call with `- 1_048_575n` throws `/quota exceeded/`; `assertWithinQuota(0n, 10n, -1n)` throws `/negative/`. `node --test files.test.mjs` passes.

**Exercise 6: Reproduce the `BigInt` failure.** Goal: see Finding 1 without a database.
**Check:** `assert.throws(() => JSON.stringify({ sizeBytes: 0n }), TypeError)` passes, and `JSON.stringify({ sizeBytes: (0n).toString() })` equals `'{"sizeBytes":"0"}'`.

**Exercise 7: Part arithmetic.** Goal: port `Math.ceil(Number(size) / partSize)` from [files/service.ts L91](../server/src/files/service.ts#L91) with a 5 MiB default.
**Check:** sizes `0n`, `1n`, `5_242_880n`, `5_242_881n`, `10_737_418_240n` give `0`, `1`, `1`, `2`, `2048`. Then `assert.throws(() => Array.from({ length: Math.ceil(10_737_418_240 / 1) }), RangeError)` passes (Finding 7).

### Level 3: Reproduce and fix findings

**Exercise 8: The quota race.** Goal: show two in-flight uploads both pass.
**Check:** two calls `assertWithinQuota(1_048_576n, 5_368_709_120n, 4_000_000_000n)` both return without throwing, although together they request about 8 GB. Then write `reserve(state, size)` that checks `used + reserved + size <= quota`, mutates `reserved`, and assert the second call throws.

**Exercise 9: Token hygiene.** Goal: confirm the token format.
**Check:** with `import crypto from "node:crypto"`, `crypto.randomBytes(32).toString("base64url").length === 43` and the SHA-256 hex digest length is 64.

**Exercise 10: A size-safe DTO.** Goal: write `toFileDto(node)` that returns `{ id, name, type, sizeBytes: string, mimeType }`.
**Check:** `JSON.stringify(toFileDto({ id: "f", name: "a.pdf", type: "FILE", sizeBytes: 9_007_199_254_740_993n, mimeType: "application/pdf", storageKey: "k" }))` contains `"9007199254740993"` (note: larger than `Number.MAX_SAFE_INTEGER`, so `Number()` would round it) and does not contain `storageKey`.

**Exercise 11: Content-Disposition.** Goal: port the header builder from [s3.ts L23](../server/src/storage/s3.ts#L23).
**Check:** `cd('a"b.pdf') === 'attachment; filename="ab.pdf"'`. Then write an RFC 6266 version that adds `filename*=UTF-8''` with `encodeURIComponent` and assert `cdSafe("résumé.pdf")` contains `filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`.

**Exercise 12: Atomic download counting.** Goal: model Finding 8.
**Check:** write `tryConsume(share)` that increments and returns `true` only when `downloadCount < maxDownloads`, simulating the conditional update; calling it four times on `{ downloadCount: 0, maxDownloads: 3 }` returns `[true, true, true, false]`.

### Level 4: Design on paper (no source edits)

**Exercise 13: Real completion.** Goal: rewrite `completeUpload` as TypeScript in a scratch file outside the repo.
**Check:** your version calls `HeadObjectCommand` before touching the database, uses its `ContentLength` for `usedBytes`, rejects sessions past `expiresAt`, and returns a DTO without `bigint`.

**Exercise 14: Multipart design.** Goal: map S3's three calls onto the existing columns.
**Check:** your design writes `uploadId` at initiate, records `{ partNumber, etag }` into `completedParts`, enforces `partSizeBytes >= 5 MiB` and at most 10,000 parts, and explains how a client resumes (which endpoint returns completed parts).

**Exercise 15: Folder delete.** Goal: design `DELETE /api/files/folders/:id`.
**Check:** your design says how it finds descendants (recursive CTE or iterative), what happens to `ShareLink` rows (note `onDelete: Cascade` exists only on `ShareLink.fileNode`, [schema.prisma L78](../server/prisma/schema.prisma#L78)), how `usedBytes` is decremented, and when S3 objects are deleted relative to the database transaction.

## Compared With The .NET Twin

The twin ([elirc/newcodex3-24-file-sharing-app-net](https://github.com/elirc/newcodex3-24-file-sharing-app-net)) is one `Program.cs` with in-memory lists and fake presigned URLs. Read from source; not run.

| Concern | This TypeScript app | .NET twin |
| --- | --- | --- |
| Identity | `x-user-id` header with default user | `userId` / `OwnerId` sent as query or body fields |
| Folders | One `FileNode` table, type enum | Separate `Folder` and `FileObject` records |
| Quota source | `User.usedBytes` column, updated on complete | Sum of file sizes, recomputed per request; one global 5 GB constant |
| Presign | Real AWS SDK presigner | String URLs with `signature=demo` |
| Upload session | Persisted row, status, expiry (unused) | Returned to the client, never stored |
| Multipart | Part list reusing one URL | `UploadMode.Multipart` flag for files over 50 MB, nothing else |
| Completion | Looks up the stored session | Trusts every field in the body, including `ObjectKey` and `SizeBytes` |
| Share token | 32 random bytes, only SHA-256 stored | 24 random bytes as hex, stored and compared in plain text |
| Share password | bcrypt cost 12 | Unsalted SHA-256 |
| Share limits | Expiry and `maxDownloads` | Expiry only |
| Wrong password | 409 | 401 |
| Serialization risk | `BigInt` breaks `res.json` | `long` serializes as a JSON number |

The TS app is stronger on secrets (hashing tokens, bcrypt) and on not trusting completion input; the .NET twin happens to avoid the serialization bug because `long` is a normal JSON number.

## Interview Prep From This Code

- **"Why presigned URLs?"** Bytes go straight to S3 ([s3.ts](../server/src/storage/s3.ts)), so the API never buffers large files (its JSON limit is 1 MB, [index.ts L12](../server/src/index.ts#L12)). Then name what the URL does not constrain (size) and how you would bind it.
- **"How do you prevent quota bypass with parallel uploads?"** Walk Finding 2 and the atomic reservation statement from Concept 2.
- **"Hash the share token with bcrypt or SHA-256?"** SHA-256 for high-entropy random tokens, bcrypt for human passwords, and explain why ([shares/service.ts L9-L11](../server/src/shares/service.ts#L9-L11) vs [L23](../server/src/shares/service.ts#L23)).
- **"Your endpoint returns 500 but the data was saved. What happened?"** Finding 1 is a perfect story: serialization after commit, and why retries then fail.
- **"Design resumable uploads."** Use Concept 4 and the unused columns as your starting schema.

## Verification Notes

Refined on 2026-10-06 against the code at this commit; line references were read from source. Findings 1, 2, 7 and Exercises 5 to 9 and 11 were reproduced by running ported logic (`assertWithinQuota`, part arithmetic, `JSON.stringify` on `bigint`, token generation, `storageKeyFor`, the `Content-Disposition` builder, and the client's progress timer) with `node --test` on Node 22: 8 tests, all passing. Grep results in Level 1 and Finding 4 were produced by running them. Nothing was installed; Prisma, PostgreSQL, S3, and the client were not run, so status codes come from reading the shared `errorHandler` and the throw sites, and S3 limits (5 MiB minimum part, 10,000 parts) are from AWS documentation rather than observed here.
