import { expect, it } from 'vitest';
import { SsePostRelayTransport, SurfaceAttachment, SurfaceInvitation } from '../src/index.js';

/** What a stream may bring: how large one event may be, how much all of it, and in how small chunks. */

const attachment = new SurfaceAttachment(
  'surface_1',
  'session:one',
  new SurfaceInvitation({
    relayBaseUrl: 'https://8.8.8.8',
    sessionId: 'demo_001',
    token: 'a'.repeat(32),
    surfaceId: 'sheet:one',
    application: 'Demo',
  }),
  { id: 'agent:one', name: 'One', color: '#000000' },
  'ts_client',
);

function answerIn(chunks: Iterable<string>, maxFrameBytes?: number) {
  return new SsePostRelayTransport(
    {
      post: async () => ({ status: 200, body: '' }),
      stream: async () => ({
        status: 200,
        chunks: (async function* () {
          yield* chunks;
        })(),
      }),
    },
    { allowedRelayHosts: ['8.8.8.8'], egressProxy: 'http://proxy.internal:3128', ...(maxFrameBytes === undefined ? {} : { maxFrameBytes }) },
  ).exchange(attachment, { jsonrpc: '2.0', id: 7, method: 'tools/call' });
}

const event = (message: object) => `data: ${JSON.stringify(message)}\n\n`;

it('reads one long event in one-byte chunks without reading it again for each', async () => {
  const text = 'x'.repeat(250_000);
  const before = process.cpuUsage();
  const answer = await answerIn(event({ id: 7, result: { text } }));
  const { user, system } = process.cpuUsage(before);

  expect(answer['result']).toEqual({ text });
  // Processor time in seconds. Reading everything again for each chunk took more than ten.
  expect((user + system) / 1e6).toBeLessThan(3);
}, 60_000);

it.each([1, 2, 3, 5, 7, 1000])('finds the answer behind other events in chunks of %i', async (size) => {
  const all = `: hello\n\n${event({ id: 6, result: {} })}\n\n${event({ id: 7, result: { ok: true } })}${event({ id: 7, result: { ok: false } })}`;
  const chunks = ['', ...(all.match(new RegExp(`[^]{1,${size}}`, 'g')) ?? [])];

  expect((await answerIn(chunks))['result']).toEqual({ ok: true });
});

/** These chunks, and how many bytes of them were read. */
function counted(chunk: string, times = Infinity) {
  const read = { bytes: 0 };

  return {
    read,
    chunks: (function* () {
      for (let i = 0; i < times; i++) {
        read.bytes += chunk.length;
        yield chunk;
      }
    })(),
  };
}

it('takes the answer behind 500 KB of other healthy events', async () => {
  const other = event({ id: 6, result: { text: 'x'.repeat(1000) } });
  const chunks = [...Array<string>(500).fill(other), event({ id: 7, result: { ok: true } })];

  expect((await answerIn(chunks))['result']).toEqual({ ok: true });
  // The same in one chunk.
  expect((await answerIn([chunks.join('')]))['result']).toEqual({ ok: true });
});

it('refuses one event over the limit while it is read', async () => {
  const { chunks, read } = counted('x'.repeat(1000), 5000);

  await expect(answerIn(chunks)).rejects.toThrowError(/one event is larger than 262144 bytes.*maxFrameBytes/);
  expect(read.bytes).toBeLessThan(264_000);
});

it('ends an endless stream of small events at 64 times the limit of one event', async () => {
  const { chunks, read } = counted(': still here\n\n');

  await expect(answerIn(chunks, 1024)).rejects.toThrowError(/more than 65536 bytes in one exchange.*maxFrameBytes/);
  expect(read.bytes).toBeGreaterThan(65_536);
  expect(read.bytes).toBeLessThan(65_600);
});

it.each([1, 7, 1000])('counts an event with the blank line that ends it, in chunks of %i', async (size) => {
  const answer = event({ id: 7, result: { ok: 'é' } });
  const chunks = answer.match(new RegExp(`[^]{1,${size}}`, 'g')) ?? [];
  const bytes = Buffer.byteLength(answer, 'utf8');

  expect((await answerIn(chunks, bytes))['result']).toEqual({ ok: 'é' });
  await expect(answerIn(chunks, bytes - 1)).rejects.toThrowError(/one event is larger/);
});
