import { describe, expect, it } from 'vitest';
import {
  HumanPlusError,
  SsePostRelayTransport,
  SurfaceAttachment,
  SurfaceInvitation,
  ToolRefused,
  type RelayHttp,
  type RelayStream,
} from '../src/index.js';

/** What reaches the application when its own HTTP client fails. */

const TOKEN = 'secret-relay-token-0123456789';
const frame = { jsonrpc: '2.0', id: 7, method: 'tools/call' };
const answer = 'data: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n';

const attachment = new SurfaceAttachment(
  'surface_x',
  'session:one',
  new SurfaceInvitation({
    relayBaseUrl: 'https://8.8.8.8',
    sessionId: 'demo_001',
    token: TOKEN,
    surfaceId: 'sheet:budget',
    application: 'Budget',
  }),
  { id: 'agent:one', name: 'Agent', color: '#7c3aed' },
  'ts_client',
);

function relay(client: Partial<RelayHttp>): SsePostRelayTransport {
  return new SsePostRelayTransport(
    {
      post: async () => ({ status: 200, body: '' }),
      stream: async () => reading([answer]),
      ...client,
    },
    { allowedRelayHosts: ['8.8.8.8'], egressProxy: 'http://proxy.internal:3128' },
  );
}

function reading(chunks: string[], failure?: Error): RelayStream {
  return {
    status: 200,
    chunks: (async function* () {
      yield* chunks;
      if (failure) throw failure;
    })(),
  };
}

/** The shape of a real client's error: the address in its text, the request on it. */
function clientError(url: string): Error {
  return Object.assign(new Error(`connect failed for ${url}`, { cause: { url } }), { config: { url } });
}

async function caught(action: Promise<unknown>): Promise<unknown> {
  return action.then(
    () => null,
    (error: unknown) => error,
  );
}

describe("an error of the application's HTTP client", () => {
  const refusing: Partial<RelayHttp> = {
    post: async (url) => {
      throw clientError(url);
    },
  };

  it.each<[string, () => Promise<unknown>]>([
    ['the post of a call', () => relay(refusing).exchange(attachment, frame)],
    ['a notification', () => relay(refusing).notify(attachment, frame)],
    ['a detach', () => relay(refusing).detach(attachment)],
    [
      'opening the stream',
      () =>
        relay({
          stream: async (url) => {
            throw clientError(url);
          },
        }).exchange(attachment, frame),
    ],
    [
      'reading the stream, before the first chunk',
      () => relay({ stream: async (url) => reading([], clientError(url)) }).exchange(attachment, frame),
    ],
    [
      'reading the stream, after a chunk',
      () => relay({ stream: async (url) => reading([': hi\n\n'], clientError(url)) }).exchange(attachment, frame),
    ],
    [
      'a client that throws before it returns a promise',
      () =>
        relay({
          post: (url) => {
            throw clientError(url);
          },
        }).exchange(attachment, frame),
    ],
    [
      'a client that throws an error of this package',
      () =>
        relay({
          post: async (url) => {
            throw new ToolRefused(`refused ${url}`);
          },
        }).exchange(attachment, frame),
    ],
  ])('arrives as one fixed text and nothing else: %s', async (_name, action) => {
    const error = await caught(action());

    expect((error as Error).constructor).toBe(HumanPlusError);
    expect((error as Error).message).toBe('Fancy relay request failed.');
    expect('cause' in (error as Error)).toBe(false);
    // Every own property, also those that are not enumerable.
    for (const name of Object.getOwnPropertyNames(error)) {
      expect(String((error as unknown as Record<string, unknown>)[name])).not.toContain(TOKEN);
    }
  });

  it('does not hide an error of the relay itself', async () => {
    const error = await caught(relay({ stream: async () => reading([': hi\n\n']) }).exchange(attachment, frame));

    expect((error as Error).message).toBe(
      'Fancy relay stream ended before the correlated response arrived.',
    );
  });

  it.each(['{SURFACE WORDS', 'SURFACE WORDS', '{"id":7,"result":"SURFACE WORDS', '['.repeat(100_000)])(
    'an answer that is not valid JSON arrives as a fixed text: %#',
    async (words) => {
      const error = await caught(
        relay({ stream: async () => reading([`data: ${words}\n\n`]) }).exchange(attachment, frame),
      );

      expect((error as Error).constructor).toBe(HumanPlusError);
      expect((error as Error).message).toBe('Fancy relay returned an answer that is not valid JSON.');
      expect('cause' in (error as Error)).toBe(false);
      for (const name of Object.getOwnPropertyNames(error)) {
        expect(String((error as unknown as Record<string, unknown>)[name])).not.toContain('SURFACE');
      }
    },
  );

  it('does not lose an answer that has arrived when closing the stream fails', async () => {
    const chunks: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ done: false, value: answer }),
        return: async () => {
          throw clientError('https://8.8.8.8');
        },
      }),
    };

    await expect(
      relay({ stream: async () => ({ status: 200, chunks }) }).exchange(attachment, frame),
    ).resolves.toMatchObject({ result: { ok: true } });
  });

  it('closes the stream when the answer has arrived', async () => {
    let closed = 0;
    const chunks: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ done: false, value: answer }),
        return: async () => {
          closed += 1;
          return { done: true, value: undefined };
        },
      }),
    };

    await relay({ stream: async () => ({ status: 200, chunks }) }).exchange(attachment, frame);

    expect(closed).toBe(1);
  });
});

describe('a call that ends in an error closes the stream', () => {
  const endings: [string, number, string, string][] = [
    ['401', 401, answer, 'The Fancy surface attachment is unauthorized.'],
    ['409', 409, answer, 'The Fancy relay rejected the revision this call was pinned to.'],
    ['410', 410, answer, 'The Fancy surface is gone; this attachment cannot resume.'],
    ['500', 500, answer, 'Fancy relay failed with HTTP 500.'],
    [
      'too many bytes',
      200,
      ': x'.repeat(100_000),
      'Fancy relay response exceeded the frame byte budget: one event is larger than 262144 bytes. The option maxFrameBytes sets this limit.',
    ],
    ['no JSON', 200, 'data: {\n\n', 'Fancy relay returned an answer that is not valid JSON.'],
  ];
  const closes: [string, () => Promise<IteratorResult<string>>][] = [
    ['closing works', async () => ({ done: true, value: undefined })],
    ['closing never ends', () => new Promise(() => {})],
    [
      'closing rejects',
      async () => {
        throw clientError('https://8.8.8.8');
      },
    ],
    [
      'closing throws',
      () => {
        throw clientError('https://8.8.8.8');
      },
    ],
  ];

  it.each(endings.flatMap((ending) => closes.map((close) => [...ending, ...close] as const)))(
    '%s (%i), and the error is neither replaced nor delayed (%#)',
    async (_name, status, chunk, message, _how, close) => {
      const unhandled: unknown[] = [];
      const record = (reason: unknown) => void unhandled.push(reason);
      process.on('unhandledRejection', record);
      let closed = 0;
      const chunks: AsyncIterable<string> = {
        [Symbol.asyncIterator]: () => ({
          next: async () => ({ done: false, value: chunk }),
          return: () => {
            closed += 1;
            return close();
          },
        }),
      };

      const error = await Promise.race([
        caught(relay({ stream: async () => ({ status, chunks }) }).exchange(attachment, frame)),
        new Promise((resolve) => setTimeout(resolve, 500, new Error('still waiting'))),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 5));
      process.off('unhandledRejection', record);

      expect((error as Error).message).toBe(message);
      expect(closed).toBe(1);
      expect(unhandled).toEqual([]);
    },
  );

  it('and a refused stream without chunks still gives the error of its status', async () => {
    const stream = { status: 401 } as RelayStream;
    const error = await caught(relay({ stream: async () => stream }).exchange(attachment, frame));

    expect((error as Error).message).toBe('The Fancy surface attachment is unauthorized.');
  });

  it('and cancels a ReadableStream', async () => {
    let cancelled = 0;
    const chunks = new ReadableStream<string>({ cancel: () => void (cancelled += 1) });
    const error = await caught(
      relay({ stream: async () => ({ status: 410, chunks: chunks as unknown as AsyncIterable<string> }) }).exchange(attachment, frame),
    );

    expect((error as Error).message).toBe('The Fancy surface is gone; this attachment cannot resume.');
    expect(cancelled).toBe(1);
  });
});
