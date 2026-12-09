import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const blueprint = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8')
) as {
  entities: Record<string, { required?: string[]; properties: Record<string, { maxLength?: number; enum?: string[] }> }>;
  firestore: Record<string, unknown>;
};

const rulesSource = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');

function assertDirtyPayloadRejected(payload: Record<string, unknown>, ownerUid: string, emailVerified: boolean): { allowed: boolean; reason: string } {
  if (!emailVerified) return { allowed: false, reason: 'PERMISSION_DENIED: unverified email' };
  if (payload.ownerId !== ownerUid) return { allowed: false, reason: 'PERMISSION_DENIED: ownerId mismatch' };
  const entity = blueprint.entities.RosterStudent;
  const required = entity.required || [];
  for (const key of required) {
    if (!(key in payload)) return { allowed: false, reason: `PERMISSION_DENIED: missing ${key}` };
  }
  const allowedKeys = Object.keys(entity.properties);
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.includes(key)) return { allowed: false, reason: `PERMISSION_DENIED: shadow field ${key}` };
  }
  for (const [key, prop] of Object.entries(entity.properties)) {
    const val = payload[key];
    if (typeof val === 'string' && prop.maxLength && val.length > prop.maxLength) {
      return { allowed: false, reason: `PERMISSION_DENIED: ${key} exceeds maxLength ${prop.maxLength}` };
    }
    if (prop.enum && typeof val === 'string' && !prop.enum.includes(val)) {
      return { allowed: false, reason: `PERMISSION_DENIED: ${key} invalid enum ${val}` };
    }
  }
  return { allowed: true, reason: 'OK' };
}

test('firestore.rules enforces catch-all deny, email_verified, Master Gate, and blueprint parity', () => {
  assert.match(rulesSource, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(rulesSource, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesSource, /isValidUserWorkspaceProfile\(incoming\(\)\)/);
  assert.match(rulesSource, /isValidRosterStudent\(incoming\(\)\)/);
  assert.match(rulesSource, /isValidExamResultRecord\(incoming\(\)\)/);
  assert.match(rulesSource, /isValidCustomQuestion\(incoming\(\)\)/);
  assert.match(rulesSource, /allow update: if false;/);
  assert.match(rulesSource, /existsAfter\(/);
  for (const collectionPath of Object.keys(blueprint.firestore)) {
    const segment = collectionPath.split('/').filter((s) => !s.startsWith('{')).pop()!;
    assert.ok(rulesSource.includes(segment), `Rules must match collection segment ${segment}`);
  }
});

test('Dirty Dozen adversarial payloads are rejected against blueprint constraints', () => {
  const baseValid = {
    ownerId: 'teacher1',
    nis: '2026001',
    name: 'Ahmad Fauzan',
    className: '8A',
    token: 'UJIAN-8A01',
    allowedSubject: 'semua',
    sourceType: 'google_sheets',
    sourceLabel: 'Daftar Siswa 8A',
    createdAt: 'REQUEST_TIME',
    updatedAt: 'REQUEST_TIME',
  };

  assert.equal(assertDirtyPayloadRejected(baseValid, 'teacher1', true).allowed, true);
  assert.equal(assertDirtyPayloadRejected(baseValid, 'teacher1', false).allowed, false);
  assert.equal(assertDirtyPayloadRejected({ ...baseValid, ownerId: 'attacker' }, 'teacher1', true).allowed, false);
  assert.equal(assertDirtyPayloadRejected({ ...baseValid, isAdmin: true }, 'teacher1', true).allowed, false);
  assert.equal(assertDirtyPayloadRejected({ ...baseValid, name: 'A'.repeat(120) }, 'teacher1', true).allowed, false);
  assert.equal(assertDirtyPayloadRejected({ ...baseValid, allowedSubject: 'fisika' }, 'teacher1', true).allowed, false);
});

test('CustomQuestion blueprint and rules support edited and deleted built-in questions', () => {
  const qEntity = blueprint.entities.CustomQuestion;
  assert.ok(qEntity.properties.sourceType.enum?.includes('builtin'));
  assert.ok(qEntity.properties.sourceType.enum?.includes('builtin_deleted'));
  assert.match(rulesSource, /'builtin_deleted'/);
  const nullGuards = rulesSource.match(/resource == null \|\| existing\(\)\.ownerId == request\.auth\.uid/g) || [];
  assert.ok(nullGuards.length >= 7, 'Expected resource == null guard on user doc and all subcollection get/delete rules');
});

test('UserWorkspaceProfile blueprint and rules validate optional subject durations', () => {
  const userEntity = blueprint.entities.UserWorkspaceProfile;
  assert.ok('durationMatematika' in userEntity.properties);
  assert.ok('durationIpa' in userEntity.properties);
  assert.ok('durationIps' in userEntity.properties);
  assert.match(rulesSource, /durationMatematika/);
  assert.match(rulesSource, /durationIpa/);
  assert.match(rulesSource, /durationIps/);
  assert.match(
    rulesSource,
    /hasOnly\(\[\s*'durationMatematika',\s*'durationIpa',\s*'durationIps',\s*'updatedAt'\s*\]\)/
  );
});


