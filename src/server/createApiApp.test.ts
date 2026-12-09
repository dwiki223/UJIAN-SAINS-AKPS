import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vercelApp from '../../api/index';

function startTestServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(vercelApp);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

test('Vercel API entrypoint serves /api/subjects and /api/teacher/auth-status as JSON', async () => {
  const srv = await startTestServer();
  try {
    const subjRes = await fetch(`${srv.baseUrl}/api/subjects`);
    assert.equal(subjRes.status, 200);
    assert.match(subjRes.headers.get('content-type') || '', /application\/json/);
    const subjJson = (await subjRes.json()) as { subjects: Array<{ id: string }> };
    assert.equal(subjJson.subjects.length, 3);

    const statusRes = await fetch(`${srv.baseUrl}/api/teacher/auth-status`);
    assert.equal(statusRes.status, 200);
    assert.match(statusRes.headers.get('content-type') || '', /application\/json/);
    const statusJson = (await statusRes.json()) as { hasPasscode: boolean };
    assert.equal(typeof statusJson.hasPasscode, 'boolean');
  } finally {
    await srv.close();
  }
});

test('/api/teacher/google-login returns structured JSON 401 when bearer token is missing or invalid', async () => {
  const srv = await startTestServer();
  try {
    const missingRes = await fetch(`${srv.baseUrl}/api/teacher/google-login`, {
      method: 'POST',
    });
    assert.equal(missingRes.status, 401);
    assert.match(missingRes.headers.get('content-type') || '', /application\/json/);
    const missingJson = (await missingRes.json()) as { error?: string };
    assert.ok(missingJson.error && missingJson.error.length > 0);

    const invalidRes = await fetch(`${srv.baseUrl}/api/teacher/google-login`, {
      method: 'POST',
      headers: { Authorization: 'Bearer invalid.jwt.token' },
    });
    assert.equal(invalidRes.status, 401);
    assert.match(invalidRes.headers.get('content-type') || '', /application\/json/);
    const invalidJson = (await invalidRes.json()) as { error?: string };
    assert.ok(invalidJson.error && invalidJson.error.length > 0);
  } finally {
    await srv.close();
  }
});
