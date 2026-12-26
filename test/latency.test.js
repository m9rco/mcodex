import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { measureLatency } from '../src/latency.js';

const tunnel = { origin: 'http://127.0.0.1:1234', key: 'dummy-local-key' };

test('latency probes use authenticated read-only catalog requests and count failures', async () => {
  let calls = 0;
  const result = await measureLatency(tunnel, { count: 3, request: async (url, options) => {
    assert.equal(url, `${tunnel.origin}/v1/models`);
    assert.equal(options.headers.Authorization, `Bearer ${tunnel.key}`);
    calls++;
    if (calls === 2) return new Response('{}', { status: 503 });
    return { ok: true, arrayBuffer: async () => { await delay(20); return new ArrayBuffer(0); } };
  } });
  assert.equal(calls, 3);
  assert.equal(result.failed, 1);
  assert.equal(result.samples[1].error, 'HTTP 503');
  assert.ok(result.min >= 15, 'measure complete responses, not just headers');
  assert.ok(result.average >= result.min && result.average <= result.max);
});

test('all failed requests produce no misleading latency and redact raw errors', async () => {
  const result = await measureLatency(tunnel, { count: 2, request: async () => { throw new Error(tunnel.key); } });
  assert.equal(result.failed, 2);
  assert.equal(result.average, null);
  assert.equal(JSON.stringify(result).includes(tunnel.key), false);
});

test('interrupting a probe stops the remaining requests', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(measureLatency(tunnel, { signal: controller.signal, request: async () => {
    calls++;
    controller.abort(new Error('interrupted'));
    throw controller.signal.reason;
  } }), /interrupted/);
  assert.equal(calls, 1);
});

test('optional diagnostics preserve old native transport compatibility', async () => {
  const { readDiagnostics, formatDiagnostics } = await import('../src/latency.js');
  const result = await readDiagnostics(tunnel, { request: async () => new Response('', { status: 404 }) });
  assert.equal(result.available, false);
  assert.match(formatDiagnostics(result)[0], /older native transport/);
});

test('diagnostics distinguish actual RTT from absent hop observations', async () => {
  const { readDiagnostics, formatDiagnostics } = await import('../src/latency.js');
  const result = await readDiagnostics(tunnel, { request: async () => Response.json({ schema_version: 1, connected: true, tunnel: { rtt: { latest_ms: 23.5, age_ms: 1000 } }, hops: [] }) });
  assert.match(formatDiagnostics(result)[0], /23.5 ms/);
  assert.match(formatDiagnostics(result)[1], /unavailable/);
  assert.match(formatDiagnostics({ ...result, connected: false })[0], /no current observation/);
  await assert.rejects(readDiagnostics(tunnel, { request: async () => Response.json({schema_version: 9}) }), /Invalid diagnostics/);
});

test('unified telemetry does not let optional probe failure invalidate a WSS link', async () => {
  const { collectTelemetry, formatTelemetry } = await import('../src/latency.js');
  const snapshot = await collectTelemetry(tunnel, {}, {
    diagnostics: async () => ({ available: true, connected: true, tunnel: { rtt: { latest_ms: 10, age_ms: 0 } }, hops: [] }),
    relay: async () => { throw new Error('private upstream details'); },
  });
  assert.equal(snapshot.path.available, false);
  assert.match(formatTelemetry(snapshot)[0], /10.0 ms/);
  assert.equal(JSON.stringify(snapshot).includes('private upstream'), false);
});

test('unified telemetry preserves cancellation', async () => {
  const { collectTelemetry } = await import('../src/latency.js');
  const controller = new AbortController();
  controller.abort(new Error('cancelled'));
  await assert.rejects(collectTelemetry(tunnel, {}, { signal: controller.signal, diagnostics: async () => { throw new Error('cancelled'); }, relay: async () => { throw new Error('cancelled'); } }), /cancelled/);
});

test('diagnostic snapshots exclude unknown metadata and clear disconnected RTT', async () => {
  const { readDiagnostics, formatDiagnostics } = await import('../src/latency.js');
  const body = { schema_version: 1, connected: true, secret: 'fixture-secret', tunnel: {
    secret: 'fixture-secret', rtt: { latest_ms: 12, age_ms: 0, min_ms: 10, average_ms: 11, max_ms: 12, samples: 2, secret: 'fixture-secret' },
  }, hops: [] };
  const result = await readDiagnostics(tunnel, { request: async () => Response.json(body) });
  assert.equal(JSON.stringify(result).includes('fixture-secret'), false);
  assert.match(formatDiagnostics(result)[0], /samples 2; min\/avg\/max 10.0\/11.0\/12.0/);
  const disconnected = await readDiagnostics(tunnel, { request: async () => Response.json({ ...body, connected: false }) });
  assert.equal(disconnected.tunnel.rtt, null);
  assert.match(formatDiagnostics(disconnected)[0], /no current observation/);
});

test('synchronous optional collectors are isolated and failure is not mislabeled as old transport', async () => {
  const { collectTelemetry, formatTelemetry } = await import('../src/latency.js');
  const snapshot = await collectTelemetry(tunnel, {}, { diagnostics() { throw new Error('fixture secret'); }, relay() { throw new Error('fixture secret'); } });
  assert.equal(snapshot.diagnostics.available, false);
  assert.equal(snapshot.path.available, false);
  assert.equal(JSON.stringify(snapshot).includes('fixture secret'), false);
  assert.match(formatTelemetry(snapshot)[0], /probe failed/);
  assert.match(formatTelemetry(snapshot)[1], /probe failed/);
});

test('negotiated transport limits expose only whitelisted numeric observations and distinguish legacy fallback', async () => {
  const { readDiagnostics, formatDiagnostics } = await import('../src/latency.js');
  const transport = { protocol: 'mlab-tunnel-v2', effective_max_body_bytes: 16 * 1024 * 1024, configured_max_body_bytes: 16 * 1024 * 1024,
    request_body_budget_bytes: 128 * 1024 * 1024, private_metadata: 'fixture-transport-secret' };
  const body = { schema_version: 1, connected: true, transport, tunnel: { rtt: null }, hops: [] };
  const read = data => readDiagnostics(tunnel, { request: async () => Response.json(data) });
  const result = await read(body);
  assert.deepEqual(Object.keys(result.transport), ['protocol', 'effective_max_body_bytes', 'configured_max_body_bytes', 'request_body_budget_bytes']);
  assert.equal(JSON.stringify(result).includes('fixture-transport-secret'), false);
  assert.match(formatDiagnostics(result).join('\n'), /protocol v2; request-body cap 16.0 MiB \(16777216 bytes\)/);
  assert.doesNotMatch(formatDiagnostics(result).join('\n'), /Legacy v1 fallback/);
  assert.doesNotMatch(formatDiagnostics(result).join('\n'), /lower upload limit/);
  const lower = await read({ ...body, transport: { ...transport, configured_max_body_bytes: 32 * 1024 * 1024 } });
  assert.match(formatDiagnostics(lower).join('\n'), /gateway negotiated a lower upload limit/);
  const streaming = await read({ ...body, transport: { ...transport, configured_max_body_bytes: 32 * 1024 * 1024, streaming_uploads: true } });
  const description = formatDiagnostics(streaming).join('\n');
  assert.match(description, /streaming uploads enabled; no fixed request-body cap; single-frame threshold 16.0 MiB/);
  assert.doesNotMatch(description, /lower upload limit/);
  const malformed = await read({ ...body, transport: { ...transport, streaming_uploads: 'true' } });
  assert.doesNotMatch(formatDiagnostics(malformed).join('\n'), /no fixed request-body cap/);
  const legacy = await read({ ...body, transport: { ...transport, protocol: 'mlab-tunnel-v1', effective_max_body_bytes: 1024 * 1024 } });
  assert.match(formatDiagnostics(legacy).join('\n'), /protocol v1; request-body cap 1.0 MiB/);
  assert.match(formatDiagnostics(legacy).join('\n'), /Legacy v1 fallback/);
  const disconnected = await read({ ...body, connected: false });
  assert.equal(disconnected.transport, null);
  assert.doesNotMatch(formatDiagnostics(disconnected).join('\n'), /protocol v2|16777216/);
});

test('old, malformed or inconsistent transport limits stay unavailable without invalidating RTT diagnostics', async () => {
  const { readDiagnostics, formatDiagnostics } = await import('../src/latency.js');
  const valid = { protocol: 'mlab-tunnel-v2', effective_max_body_bytes: 16 * 1024 * 1024, configured_max_body_bytes: 16 * 1024 * 1024, request_body_budget_bytes: 128 * 1024 * 1024 };
  for (const transport of [undefined, null, {}, { ...valid, protocol: '2' }, { ...valid, protocol: 2 }, { ...valid, protocol: 'mlab-tunnel-v3' },
    { ...valid, effective_max_body_bytes: -1 }, { ...valid, effective_max_body_bytes: '16777216' },
    { ...valid, effective_max_body_bytes: 17 * 1024 * 1024 }, { ...valid, configured_max_body_bytes: 33 * 1024 * 1024 },
    { ...valid, protocol: 'mlab-tunnel-v1' }, { ...valid, request_body_budget_bytes: 1024 * 1024 * 1024 + 1 },
    { ...valid, request_body_budget_bytes: Number.MAX_SAFE_INTEGER + 1 }]) {
    const result = await readDiagnostics(tunnel, { request: async () => Response.json({ schema_version: 1, connected: true, transport,
      tunnel: { rtt: { latest_ms: 12, age_ms: 0 } }, hops: [] }) });
    assert.equal(result.transport, null);
    assert.match(formatDiagnostics(result)[0], /12.0 ms/);
    assert.match(formatDiagnostics(result).join('\n'), /Transport protocol\/body limits: unavailable/);
  }
});

test('connection diagnostics distinguish capacity and network failures without echoing arbitrary metadata', async () => {
  const { readConnectionFailure, formatConnectionFailure } = await import('../src/latency.js');
  const failure = { stage: 'handshake', code: 'tunnel_connection_limit', status: 429, retry_after_seconds: 1,
    message: 'Bearer fixture-private-token', headers: { Authorization: 'fixture-private-token' }, body: 'fixture-private-token' };
  const result = await readConnectionFailure(tunnel.origin, tunnel.key, { request: async () => Response.json({
    schema_version: 1, connected: false, hops: [], last_connection_error: failure,
  }) });
  assert.deepEqual(result, { stage: 'handshake', code: 'tunnel_connection_limit', status: 429, retry_after_seconds: 1 });
  assert.match(formatConnectionFailure(result), /connection limit reached.*HTTP 429; retry after 1 s/);
  assert.doesNotMatch(formatConnectionFailure(result), /fixture-private-token/);
  assert.match(formatConnectionFailure({ stage: 'write', code: 'write_timeout' }), /write deadline expired.*not replayed/);
  assert.match(formatConnectionFailure({ stage: 'handshake', code: 'tunnel_frame_budget_exhausted' }), /buffer budget is busy/);
  assert.equal(formatConnectionFailure({ stage: 'secret', code: 'fixture-private-token' }), null);
});

test('diagnostic failure observations clear on reconnect and reject unknown or malformed fields', async () => {
  const { readConnectionFailure, readDiagnostics, formatDiagnostics, parseConnectionFailure } = await import('../src/latency.js');
  const failure = { stage: 'write', code: 'write_io_error', status: 2000, retry_after_seconds: 'fixture-private-token' };
  assert.deepEqual(parseConnectionFailure(failure), { stage: 'write', code: 'write_io_error' });
  const body = { schema_version: 1, connected: true, tunnel: { rtt: null }, hops: [], last_connection_error: failure };
  assert.equal(await readConnectionFailure(tunnel.origin, tunnel.key, { request: async () => Response.json(body) }), null);
  const observed = await readDiagnostics(tunnel, { request: async () => Response.json({ ...body, connected: false }) });
  assert.match(formatDiagnostics(observed).join('\n'), /WSS connection failed while writing/);
  for (const last_connection_error of [null, {}, { ...failure, code: 'fixture-private-token' }, { ...failure, stage: 'fixture-private-token' }]) {
    assert.equal(await readConnectionFailure(tunnel.origin, tunnel.key, { request: async () => Response.json({ ...body, connected: false, last_connection_error }) }), null);
  }
  assert.equal(await readConnectionFailure(tunnel.origin, tunnel.key, { request: async () => new Response('private error', { status: 404 }) }), null);
  assert.equal(await readConnectionFailure(tunnel.origin, tunnel.key, { request: async () => { throw new Error('fixture-private-token'); } }), null);
});

test('diagnostics bound response bodies and preserve cancellation for connection failure probes', async () => {
  const { readConnectionFailure, readDiagnostics } = await import('../src/latency.js');
  await assert.rejects(readDiagnostics(tunnel, { request: async () => new Response('x'.repeat(32769)) }), /exceeded its limit/);
  assert.equal(await readConnectionFailure(tunnel.origin, tunnel.key, { request: async () => new Response('x'.repeat(32769)) }), null);
  const controller = new AbortController();
  controller.abort(new Error('cancelled'));
  await assert.rejects(readConnectionFailure(tunnel.origin, tunnel.key, { signal: controller.signal, request: async () => { throw new Error('private transport error'); } }), /cancelled/);
});

test('gateway versions are optional authenticated observations and never arbitrary printable strings', async () => {
  const { readDiagnostics, formatDiagnostics } = await import('../src/latency.js');
  const body = { schema_version: 1, connected: true, hops: [], transport: { protocol: 'mlab-tunnel-v2',
    effective_max_body_bytes: 16 * 1024 * 1024, configured_max_body_bytes: 16 * 1024 * 1024, request_body_budget_bytes: 128 * 1024 * 1024 } };
  const result = await readDiagnostics(tunnel, { request: async () => Response.json({ ...body, transport: { ...body.transport, server_version: '0.4.2' } }) });
  assert.match(formatDiagnostics(result).join('\n'), /Gateway version: 0.4.2/);
  for (const server_version of [null, 'fixture-private-token', '\u001b[31m0.4.2', '0.4.2\nAuthorization: secret']) {
    const safe = await readDiagnostics(tunnel, { request: async () => Response.json({ ...body, transport: { ...body.transport, server_version } }) });
    assert.match(formatDiagnostics(safe).join('\n'), /Gateway version: unavailable/);
    assert.doesNotMatch(JSON.stringify(safe), /fixture-private-token|Authorization|001b/);
  }
});
