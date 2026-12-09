import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const TEST_SESSION_SECRET = 'test-ujianpintar-session-secret-2026';

async function startIsolatedTestServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  process.env.VERCEL = '1';
  process.env.SESSION_SECRET = TEST_SESSION_SECRET;
  const tmpStore = path.join('/tmp', 'ujianpintar-data', 'exam-store.json');
  try {
    fs.rmSync(tmpStore, { force: true });
  } catch {
    // Ignore if absent
  }

  const mod = await import('../../api/index.ts');
  const app = mod.default;

  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => {
              try {
                fs.rmSync(tmpStore, { force: true });
              } catch {
                // Ignore cleanup failure
              }
              done();
            });
          }),
      });
    });
  });
}

function makeTeacherBearerToken(): string {
  const payload = {
    role: 'teacher',
    exp: Date.now() + 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', TEST_SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

test('Passcode endpoints are removed while /api/subjects and Google auth error contract work cleanly', async () => {
  const srv = await startIsolatedTestServer();
  try {
    const subjRes = await fetch(`${srv.baseUrl}/api/subjects`);
    assert.equal(subjRes.status, 200);
    assert.match(subjRes.headers.get('content-type') || '', /application\/json/);
    const subjJson = (await subjRes.json()) as {
      subjects: Array<{ id: string; durationMinutes: number }>;
    };
    assert.equal(subjJson.subjects.length, 3);

    const authStatusRes = await fetch(`${srv.baseUrl}/api/teacher/auth-status`);
    assert.equal(authStatusRes.status, 404);

    const loginRes = await fetch(`${srv.baseUrl}/api/teacher/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: '1234' }),
    });
    assert.equal(loginRes.status, 404);

    const setupRes = await fetch(`${srv.baseUrl}/api/teacher/setup-passcode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: '1234' }),
    });
    assert.equal(setupRes.status, 404);

    const missingGoogle = await fetch(`${srv.baseUrl}/api/teacher/google-login`, {
      method: 'POST',
    });
    assert.equal(missingGoogle.status, 401);
    const missingJson = (await missingGoogle.json()) as { error?: string };
    assert.ok(missingJson.error && missingJson.error.length > 0);
  } finally {
    await srv.close();
  }
});

test('Teacher endpoints reject unauthenticated callers and support duration updates & score deletion', async () => {
  const srv = await startIsolatedTestServer();
  const teacherToken = makeTeacherBearerToken();

  try {
    // 1. Unauthenticated access blocked
    const unauthDur = await fetch(`${srv.baseUrl}/api/teacher/subjects/durations`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ durations: { matematika: 90 } }),
    });
    assert.equal(unauthDur.status, 401);

    const unauthDel = await fetch(`${srv.baseUrl}/api/teacher/submissions/some-id`, {
      method: 'DELETE',
    });
    assert.equal(unauthDel.status, 401);

    const unauthBulk = await fetch(`${srv.baseUrl}/api/teacher/submissions/bulk-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: ['some-id'] }),
    });
    assert.equal(unauthBulk.status, 401);

    // 2. Reject invalid subject duration (> 300 or < 1)
    const badDur = await fetch(`${srv.baseUrl}/api/teacher/subjects/durations`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${teacherToken}`,
      },
      body: JSON.stringify({ durations: { matematika: 500 } }),
    });
    assert.equal(badDur.status, 400);

    // 3. Update subject durations & verify propagation to /api/subjects and /api/student/verify
    const updateDur = await fetch(`${srv.baseUrl}/api/teacher/subjects/durations`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${teacherToken}`,
      },
      body: JSON.stringify({ durations: { matematika: 80, ipa: 75, ips: 50 } }),
    });
    assert.equal(updateDur.status, 200);
    const durJson = (await updateDur.json()) as {
      subjects: Array<{ id: string; durationMinutes: number }>;
    };
    assert.equal(durJson.subjects.find((s) => s.id === 'matematika')?.durationMinutes, 80);
    assert.equal(durJson.subjects.find((s) => s.id === 'ipa')?.durationMinutes, 75);
    assert.equal(durJson.subjects.find((s) => s.id === 'ips')?.durationMinutes, 50);

    // 4. Create 2 student submissions using seed tokens
    const start1 = await fetch(`${srv.baseUrl}/api/student/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'UJIAN-8A01', subject: 'matematika' }),
    });
    assert.equal(start1.status, 200);
    const start1Json = (await start1.json()) as {
      sessionToken: string;
      subjectMeta: { durationMinutes: number };
    };
    assert.equal(start1Json.subjectMeta.durationMinutes, 80);

    const submit1 = await fetch(`${srv.baseUrl}/api/exam/submit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${start1Json.sessionToken}`,
      },
      body: JSON.stringify({ answers: { 'mtk-1': 'A' } }),
    });
    assert.equal(submit1.status, 200);
    const sub1Json = (await submit1.json()) as { submission: { id: string } };

    const start2 = await fetch(`${srv.baseUrl}/api/student/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'UJIAN-8A02', subject: 'ipa' }),
    });
    assert.equal(start2.status, 200);
    const start2Json = (await start2.json()) as { sessionToken: string };
    const submit2 = await fetch(`${srv.baseUrl}/api/exam/submit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${start2Json.sessionToken}`,
      },
      body: JSON.stringify({ answers: {} }),
    });
    assert.equal(submit2.status, 200);
    const sub2Json = (await submit2.json()) as { submission: { id: string } };

    // 5. Delete single submission and verify remaining count
    const delSingle = await fetch(
      `${srv.baseUrl}/api/teacher/submissions/${encodeURIComponent(sub1Json.submission.id)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${teacherToken}` },
      }
    );
    assert.equal(delSingle.status, 200);
    const delSingleJson = (await delSingle.json()) as {
      submissions: Array<{ id: string }>;
      stats: { totalSubmissions: number };
    };
    assert.equal(delSingleJson.submissions.length, 1);
    assert.equal(delSingleJson.stats.totalSubmissions, 1);
    assert.equal(delSingleJson.submissions[0].id, sub2Json.submission.id);

    // 6. Bulk delete remaining submission
    const bulkDel = await fetch(`${srv.baseUrl}/api/teacher/submissions/bulk-delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${teacherToken}`,
      },
      body: JSON.stringify({ ids: [sub2Json.submission.id] }),
    });
    assert.equal(bulkDel.status, 200);
    const bulkDelJson = (await bulkDel.json()) as {
      deletedCount: number;
      submissions: Array<{ id: string }>;
      stats: { totalSubmissions: number };
    };
    assert.equal(bulkDelJson.deletedCount, 1);
    assert.equal(bulkDelJson.submissions.length, 0);
    assert.equal(bulkDelJson.stats.totalSubmissions, 0);

    // 7. Reset durations back to defaults
    const resetDur = await fetch(`${srv.baseUrl}/api/teacher/subjects/durations`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${teacherToken}`,
      },
      body: JSON.stringify({ reset: true }),
    });
    assert.equal(resetDur.status, 200);
    const resetJson = (await resetDur.json()) as {
      subjects: Array<{ id: string; durationMinutes: number }>;
    };
    assert.equal(resetJson.subjects.find((s) => s.id === 'matematika')?.durationMinutes, 45);
  } finally {
    await srv.close();
  }
});
