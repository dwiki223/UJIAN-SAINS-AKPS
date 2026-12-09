# Security Specification — UjianPintar SMP (Firestore)

## 1. Data Invariants
1. Every teacher workspace document at `/users/{userId}` can only be read, created, or updated by the verified authenticated user whose `request.auth.uid == userId` and `ownerId == request.auth.uid`.
2. Subcollections `/users/{userId}/roster/{studentId}` and `/users/{userId}/submissions/{submissionId}` obey the Master Gate: the parent `/users/{userId}` document must exist and have `ownerId == request.auth.uid`.
3. All document IDs (`userId`, `studentId`, `submissionId`) must satisfy `^[a-zA-Z0-9_\-]+$` with length <= 128.
4. No unverified email accounts (`request.auth.token.email_verified != true`) can read or write workspace documents.
5. `createdAt` and `ownerId` are immutable once written; all `createdAt`/`updatedAt` timestamps must equal `request.time`.
6. No arbitrary shadow/ghost fields allowed on create (`keys().hasOnly(...)`) or update (`affectedKeys().hasOnly(...)`).
7. All numeric grades (`score` 0..100, counts >= 0) and enum strings (`allowedSubject`, `subject`, `sourceType`) are strictly bounded.
8. Completed exam result records (`ExamResultRecord`) are terminal snapshots and cannot have scores or answers mutated after creation.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Read/Write**: `auth = null` attempting `get /users/u1`. Expected: `PERMISSION_DENIED`.
2. **Unverified Email Spoof**: `auth = { uid: 'u1', token: { email_verified: false } }` writing `/users/u1`. Expected: `PERMISSION_DENIED`.
3. **Cross-Tenant Identity Spoof (Owner Mismatch)**: User `u2` writing `/users/u1` with `ownerId: 'u2'`. Expected: `PERMISSION_DENIED`.
4. **Shadow/Ghost Field Injection on Create**: Creating `/users/u1` with extra `isAdmin: true` field. Expected: `PERMISSION_DENIED`.
5. **Client Timestamp Forgery**: Creating `/users/u1/roster/s1` with backdated `createdAt` instead of `request.time`. Expected: `PERMISSION_DENIED`.
6. **ID Poisoning**: Creating `/users/u1/roster/bad$id..150chars` violating `^[a-zA-Z0-9_\-]+$` or >128 chars. Expected: `PERMISSION_DENIED`.
7. **Orphan Subcollection Write**: Creating `/users/u1/roster/s1` when parent `/users/u1` does not exist. Expected: `PERMISSION_DENIED`.
8. **PII Cross-User Read**: User `u2` attempting `get /users/u1` to read `u1`'s email. Expected: `PERMISSION_DENIED`.
9. **Blanket List Query Scraping**: User `u2` querying `/users/u1/submissions` (`list`). Expected: `PERMISSION_DENIED`.
10. **String Resource Exhaustion**: Writing `name` of 500 chars (exceeding `maxLength: 80`). Expected: `PERMISSION_DENIED`.
11. **Immutable Field / Score Tampering**: Attempting to update `score` or `ownerId` on an existing `/users/u1/submissions/sub1`. Expected: `PERMISSION_DENIED`.
12. **Invalid Enum Injection**: Writing `allowedSubject: 'fisika'` or `subject: 'kimia'` outside allowed enum. Expected: `PERMISSION_DENIED`.
