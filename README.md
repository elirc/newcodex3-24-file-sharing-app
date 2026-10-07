# 24. File Sharing App

A Dropbox-lite learning scaffold: owners create folders, ask the API for a presigned S3 upload URL, confirm the upload, and hand out share links that can expire, require a password, and cap downloads.

## What is actually in the code

- **Folder hierarchy** as parent-child `FileNode` rows (`FOLDER` or `FILE`) with a per-owner, per-folder unique name: [server/prisma/schema.prisma](server/prisma/schema.prisma), [files/service.ts](server/src/files/service.ts).
- **Presigned S3 URLs** for `PUT` (15 minutes) and `GET` (5 minutes) through the AWS SDK v3 presigner: [storage/s3.ts](server/src/storage/s3.ts). The API never touches file bytes.
- **Per-user quota** stored as `BigInt` columns and checked when an upload starts: [files/quota.ts](server/src/files/quota.ts).
- **Upload sessions** with an `INITIATED -> COMPLETED` status, plus a "resumable" endpoint that computes part numbers but reuses one single-part URL for every part (the code comments say so).
- **Share links** with a 256-bit random token stored only as a SHA-256 hash, an optional bcrypt password hash, an expiry, and a download counter: [shares/service.ts](server/src/shares/service.ts).
- **Upload UI mock** with a drop zone and simulated progress bars; it never calls the API: [client/src/App.tsx](client/src/App.tsx).

## Before you run anything

This repo is a standalone copy of `apps/24-file-sharing-app` from the monorepo [elirc/newcodex3](https://github.com/elirc/newcodex3). Every server file imports `@learning/shared` (error classes, `requireAuth`, `asyncRoute`, `errorHandler`), and both `tsconfig.json` files extend `../../../tsconfig.base.json`; those only resolve inside the monorepo. The server also needs PostgreSQL (`DATABASE_URL`) and, for presigning, AWS credentials and a bucket. There are no tests and no migrations.

One finding matters before you try it: several file endpoints return Prisma rows that contain `BigInt` values, and `JSON.stringify` cannot serialize `BigInt`, so those responses are expected to fail with a 500 after the database work has committed. The guide explains and reproduces this with plain Node.

## Where to go next

[docs/upskill.md](docs/upskill.md) traces every endpoint with line references, teaches presigned uploads, quota reservations, share-token design, and multipart uploads from this code, lists 15 verified review findings, and gives an exercise ladder whose Checks run with `grep` or `node --test`. The .NET twin is [elirc/newcodex3-24-file-sharing-app-net](https://github.com/elirc/newcodex3-24-file-sharing-app-net).
