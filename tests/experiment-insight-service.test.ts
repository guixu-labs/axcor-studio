import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import {
  openExperimentInsight,
  getExperimentInsightStatus,
  uploadExperimentInsight,
} from '../src/observability/experimentInsight';

test('uploads a single recording and checks fresh Lake read permission before listing or importing', async () => {
  const calls: Array<Record<string, unknown>> = [];
  let denied = false;
  let redirect = false;
  const server = createServer(async (req, res) => {
    const json = (body: unknown) => res.end(JSON.stringify(body));
    if (req.url === '/api/settings/lake-config') {
      return json({ configured: true, address: 'https://git.example.test/context', branch: 'main' });
    }
    if (req.url !== '/api/ingest/lake') {
      assert.fail('Unexpected request ' + req.url);
    }
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    const body = JSON.parse(raw);
    calls.push(body);
    if (body.action === 'upload') {
      assert.equal(body.description, '提交人: Author\n内容描述: Axcor experiment experiment');
      assert.equal(body.taskId, 'sid');
      assert.equal(body.framework, 'claude');
      assert.equal(body.withNative, false);
      return json({ sid: 'sid', folder: 'testing/sid.native/', unchanged: true });
    }
    if (body.action === 'test') {
      if (redirect) {
        res.writeHead(307, { Location: '/should-never-be-requested' }).end();
        return;
      }
      return json(
        denied ? { success: false, message: 'fatal: Authentication failed for repository' } : { success: true },
      );
    }
    if (body.action === 'list') return json({ sessions: [{ sid: 'sid', recording: 'native' }] });
    if (body.action === 'import') {
      assert.equal(body.recording, 'native');
      return json({ result: { query: 'Fixture prompt' }, insightUrl: '/run/solo:sid?framework=claude' });
    }
    assert.fail('Unexpected Lake action');
  }).listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const url = 'http://127.0.0.1:' + address.port;
    const signal = new AbortController().signal;
    const reference = await uploadExperimentInsight(
      url,
      'experiment',
      'Author',
      async () => ({
        ok: true,
        sessionId: 'sid',
        framework: 'claude',
      }),
      signal,
    );
    assert.deepEqual(
      { ...reference, lakeIdentity: undefined },
      {
        schemaVersion: 1,
        lakeIdentity: undefined,
        sid: 'sid',
        recording: 'native',
      },
    );
    assert.match(reference.lakeIdentity, /^[a-f0-9]{64}$/);
    assert.equal(await getExperimentInsightStatus(url, reference, signal), 'available');
    assert.deepEqual(await openExperimentInsight(url, reference, signal), {
      status: 'available',
      path: '/run/solo:sid?framework=claude',
    });
    denied = true;
    assert.deepEqual(await openExperimentInsight(url, reference, signal), { status: 'unauthorized' });
    redirect = true;
    assert.equal(await getExperimentInsightStatus(url, reference, signal), 'unavailable');
    assert.deepEqual(
      calls.map(call => call.action),
      ['upload', 'test', 'list', 'test', 'list', 'import', 'test', 'test'],
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
