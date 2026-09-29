# File Sharing App Upskill Lab

This guide turns the Dropbox-lite app into a training lab for presigned S3 flows, folder hierarchies, quota enforcement, secure share links, resumable upload basics, and interview-ready storage-system reasoning.

## Fast Track

**Inferred commands:** from [server/package.json](../server/package.json) and [client/package.json](../client/package.json).

| Goal | Command | Status |
| --- | --- | --- |
| Install | `npm install` from repo root | Inferred, not run |
| Run API | `npm run dev -w @learning/file-sharing-app-server` | Inferred, not run |
| Run UI | `npm run dev -w @learning/file-sharing-app-client` | Inferred, not run |
| Seed | `npm run seed -w @learning/file-sharing-app-server` | Inferred, not run |

First files to open:

1. [schema.prisma](../server/prisma/schema.prisma) - users, nodes, upload sessions, share links.
2. [s3.ts](../server/src/storage/s3.ts) - presigned URL boundary.
3. [quota.ts](../server/src/files/quota.ts) - quota invariant.
4. [files/service.ts](../server/src/files/service.ts) - folder listing and upload initiation/completion.
5. [shares/service.ts](../server/src/shares/service.ts) - secure link token/password/expiry flow.
6. [App.tsx](../client/src/App.tsx) - drag-drop upload progress mock.

Fast win: add a "quota exceeded" UI state. Teach-back: explain why the UI can display quota but [quota.ts](../server/src/files/quota.ts) must enforce it.

## System Map

```text
React drag-drop upload
  -> API initiate upload
    -> quota check + FileNode + UploadSession
      -> presigned S3 URL
        -> browser uploads bytes to S3
          -> API complete upload
```

| Layer | Owns | Anchors | Must not own |
| --- | --- | --- | --- |
| UI | File selection and progress | [App.tsx](../client/src/App.tsx) | Storage authority |
| File service | Folder tree, quota, upload sessions | [files/service.ts](../server/src/files/service.ts) | S3 signing details |
| Storage adapter | Presigned URLs and keys | [s3.ts](../server/src/storage/s3.ts) | User authorization |
| Share service | Tokens, expiry, passwords, download URLs | [shares/service.ts](../server/src/shares/service.ts) | Folder listing |
| Persistence | User quota, file nodes, sessions, links | [schema.prisma](../server/prisma/schema.prisma) | Binary file bytes |

## Key Flows

### Flow: Initiate Upload

| Step | Owner | File | What happens | Risk |
| --- | --- | --- | --- | --- |
| Parent check | Service | [files/service.ts](../server/src/files/service.ts) | Parent must be owned folder | IDOR |
| Quota check | Service | [quota.ts](../server/src/files/quota.ts) | Used + new size must fit quota | Race if concurrent uploads start |
| File record | DB | [schema.prisma](../server/prisma/schema.prisma) | Creates file node and upload session | Orphan record if upload never completes |
| Presign | Storage | [s3.ts](../server/src/storage/s3.ts) | Returns temporary PUT URL | Content-type and key constraints matter |

### Flow: Complete Upload

| Step | Owner | File | What happens | Risk |
| --- | --- | --- | --- | --- |
| Session lookup | Service | [files/service.ts](../server/src/files/service.ts) | Owner and status scoped | Session spoofing |
| Metadata | Service | [files/service.ts](../server/src/files/service.ts) | Stores checksum | Should verify object exists in production |
| Quota commit | Service | [files/service.ts](../server/src/files/service.ts) | Increments used bytes | Double-complete must be rejected |

### Flow: Share Link Download

| Step | Owner | File | What happens | Risk |
| --- | --- | --- | --- | --- |
| Token hash | Share service | [shares/service.ts](../server/src/shares/service.ts) | Looks up hash, not raw token | Token leakage |
| Expiry/password | Share service | [shares/service.ts](../server/src/shares/service.ts) | Validates expiry and optional password | Brute force |
| Download URL | Storage | [s3.ts](../server/src/storage/s3.ts) | Returns short-lived GET URL | URL forwarding |

## Stack Mastery

**Presigned URLs:** The API signs permissions; S3 receives bytes. Junior answer: "server gives upload URL." Mid-level: "server enforces quota before signing." Senior: "completion should verify object metadata, handle abandoned sessions, and prevent concurrent quota races."

**Secure tokens:** [shares/service.ts](../server/src/shares/service.ts) stores a hash of the share token and optional password hash. Strong interview answer distinguishes bearer token entropy from password authentication.

**BigInt quota:** [schema.prisma](../server/prisma/schema.prisma) and [quota.ts](../server/src/files/quota.ts) use byte counts that can exceed normal small integers.

## Pattern Cards

### Pattern: API As Storage Control Plane

**Problem:** Large files should not stream through app servers.
**Real example:** [files/service.ts](../server/src/files/service.ts), [s3.ts](../server/src/storage/s3.ts).
**Failure modes:** uploading bytes to Express, skipping completion verification.

### Pattern: Hashed Share Token

**Problem:** Share links are bearer credentials.
**Real example:** [shares/service.ts](../server/src/shares/service.ts).
**Failure modes:** storing raw token, predictable token, no expiry.

### Pattern: Quota Reservation

**Problem:** Prevent users from exceeding storage limits.
**Real example:** [quota.ts](../server/src/files/quota.ts).
**Failure modes:** checking only after upload, concurrent upload race.

## Code Reading Gym

Annotation drills:

1. Annotate [files/service.ts](../server/src/files/service.ts): upload initiation transaction and quota invariant.
2. Annotate [shares/service.ts](../server/src/shares/service.ts): token/password/expiry checks.
3. Annotate [s3.ts](../server/src/storage/s3.ts): what the presigned URL authorizes.
4. Annotate [App.tsx](../client/src/App.tsx): client progress vs server truth.

Fake-code contrast:

```ts
// Illustrative fake code: not from this repo.
app.post("/upload", upload.single("file"), async (req) => saveBytes(req.file));
```

Better shape: create metadata and return a presigned URL through [files/service.ts](../server/src/files/service.ts) and [s3.ts](../server/src/storage/s3.ts).

## Quality Engineering

Testing recipes:

- Quota rejects used + additional over limit.
- Non-owner cannot list another folder.
- Upload complete is idempotency-safe by status.
- Expired share link fails.
- Password-protected share fails with wrong password.
- Download count cap is enforced.

Debug scenarios:

1. Upload succeeds but file missing: check completion path and S3 object verification.
2. User exceeds quota: inspect concurrent upload initiation.
3. Share link says invalid: inspect token hashing and expiry.
4. Download URL works too long: inspect presigned expiry in [s3.ts](../server/src/storage/s3.ts).

Security checklist:

- Never expose raw S3 credentials.
- Store only token hashes and password hashes.
- Scope folder reads/writes by owner.
- Enforce quota server-side.
- Expire upload sessions and share links.
- Consider malware scanning before sharing.

## Contribution Practice

Good first tickets:

1. Add expired upload session cleanup job.
2. Add share-link delete/revoke endpoint.
3. Add quota usage endpoint.
4. Add checksum required validation.
5. Add UI upload failure state.

Mid-level tickets:

1. Add multipart upload with per-part presigned URLs.
2. Add quota reservation table to prevent concurrent races.
3. Add folder breadcrumb recursive query.
4. Add share access audit log.

Senior projects:

1. Design resumable uploads end to end.
2. Design virus scanning and quarantine workflow.
3. Design storage lifecycle policies and cold archive.

## Interview Prep From This App

System design: Design Dropbox-lite. Junior: folders/files. Mid-level: presigned URLs, quotas, share tokens. Senior: resumable uploads, consistency after S3 failures, scanning, dedupe, audit logs, and quota reservations.

Code review: Block a PR that stores raw share tokens or skips owner filters.

Behavioral: "Tell me about reducing backend load." Use presigned upload architecture.

## Risk Register

| Risk | Evidence | Impact | Confidence | Suggested fix |
| --- | --- | --- | --- | --- |
| Concurrent quota race | [files/service.ts](../server/src/files/service.ts) checks then later increments | Over quota | Medium | Quota reservations |
| Completion does not verify S3 object | [files/service.ts](../server/src/files/service.ts) | Phantom files | High | HeadObject before completion |
| Resumable upload is simplified | [files/service.ts](../server/src/files/service.ts) | Not true multipart | High | Add multipart upload ids and part URLs |

## Verification Notes

Created on 2026-07-04. Commands were limited to filesystem writes/reads; no AWS, builds, uploads, or tests were run.
