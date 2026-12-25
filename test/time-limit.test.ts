import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HumanPlusError,
  HumanPlusManager,
  InMemoryAttachmentStore,
  SsePostRelayTransport,
  SurfaceAttachment,
  SurfaceInvitation,
  TrustPolicy,
  type JsonObject,
  type RelayHttp,
  type RelayResponse,
  type RelayStream,
} from '../src/index.js';

/** The time limit of an exchange. One second is the shortest there is, so these tests wait for it. */

const TIMED_OUT = 'Fancy relay timed out before the correlated response arrived.';
const invitation = new SurfaceInvitation({
  relayBaseUrl: 'https://8.8.8.8',
  sessionId: 'demo_001',
  token: 'a'.repeat(32),
  surfaceId: 'sheet:budget',
  application: 'Budget',
});
const participant = { id: 'agent:one', name: 'Agent', color: '#7c3aed' };
const attachment = new SurfaceAttachment('surface_x', 'session:one', invitation, participant, 'ts_client');
const frame = { jsonrpc: '2.0', id: 7, method: 'tools/call' };
const sse = (message: JsonObject) => `data: ${JSON.stringify(message)}\n\n`;
const never = <T>() => new Promise<T>(() => {});
const later = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms));

type Behaviour = Partial<Record<'post' | 'stream' | 'chunks', () => Promise<unknown>>>;

/**
 * A relay that works, behind a client written before there was a signal. It
 * queues answers, as the broker does. `stuck` changes how it meets a tool call.
 */
class Relay implements RelayHttp {
  stuck: Behaviour | null = null;

  streams = 0;

  readonly posts: string[] = [];

  readonly #queue: string[] = [];

  #last = '';

  async post(_url: string, _headers: Record<string, string>, body: string): Promise<RelayResponse> {
    const message = JSON.parse(body === '' ? '{}' : body) as JsonObject;
    this.#last = String(message['method']);
    this.posts.push(this.#last);
    if (this.#last === 'tools/call') await this.stuck?.post?.();
    if (message['id'] !== undefined) {
      const result =
        message['method'] === 'initialize'
          ? { protocolVersion: '2025-06-18' }
          : message['method'] === 'tools/list'
            ? { tools: [{ name: 'sheet_read', inputSchema: {} }] }
            : { content: [{ type: 'text', text: `answer ${this.posts.length}` }] };
      this.#queue.push(sse({ jsonrpc: '2.0', id: message['id'], result }));
    }
    return { status: 200, body: '' };
  }

  async stream(_url: string, _headers: Record<string, string>): Promise<RelayStream> {
    this.streams += 1;
    const stuck = this.#last === 'tools/call' ? this.stuck : null;
    await stuck?.stream?.();
    const queue = this.#queue;

    return {
      status: 200,
      chunks: (async function* () {
        while (stuck?.chunks) {
          await stuck.chunks();
          yield ': x\n\n';
        }
        while (queue.length > 0) yield queue.shift() as string;
      })(),
    };
  }
}

function transport(http: RelayHttp, timeoutSeconds?: number): SsePostRelayTransport {
  return new SsePostRelayTransport(http, {
    allowedRelayHosts: ['8.8.8.8'],
    egressProxy: 'http://proxy.internal:3128',
    ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
  });
}

async function join(http: RelayHttp, timeoutSeconds?: number) {
  const manager = new HumanPlusManager(
    transport(http, timeoutSeconds),
    new InMemoryAttachmentStore(),
    TrustPolicy.everyTool(),
  );
  const { id } = await manager.attach('session:one', invitation, participant);

  return () => manager.call('session:one', id, 'sheet_read');
}

/** One answer for `frame`, from a client that records its arguments. */
function answering(calls: unknown[][] = []): RelayHttp {
  return {
    post: async (...args: unknown[]) => {
      calls.push(args);
      return { status: 200, body: '' };
    },
    stream: async (...args: unknown[]) => {
      calls.push(args);
      return {
        status: 200,
        chunks: (async function* () {
          yield sse({ id: 7, result: {} });
        })(),
      };
    },
  };
}

async function failure(action: Promise<unknown>): Promise<Error> {
  return action.then(
    () => new Error('nothing was thrown'),
    (error: unknown) => error as Error,
  );
}

const unhandled: unknown[] = [];
const record = (reason: unknown) => void unhandled.push(reason);

beforeEach(() => {
  unhandled.length = 0;
  process.on('unhandledRejection', record);
});

afterEach(async () => {
  vi.useRealTimers();
  await later(5);
  process.off('unhandledRejection', record);
  expect(unhandled).toEqual([]);
});

describe('without a time limit, which is the default', () => {
  it.each([undefined, 0])('an answer may take a day: %s', async (seconds) => {
    vi.useFakeTimers();
    const http = answering();
    http.stream = async () => ({
      status: 200,
      chunks: (async function* () {
        await later(86_400_000);
        yield sse({ id: 7, result: { ok: true } });
      })(),
    });
    const answer = transport(http, seconds).exchange(attachment, frame);
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.getTimerCount()).toBe(1); // the relay's own
    await vi.advanceTimersByTimeAsync(86_400_000);
    await expect(answer).resolves.toMatchObject({ result: { ok: true } });
  });

  it('the client gets the arguments it always got', async () => {
    const calls: unknown[][] = [];
    await transport(answering(calls)).exchange(attachment, frame);

    expect(calls.map((args) => args.length)).toEqual([3, 2]);
  });
});

describe('with a time limit', () => {
  it('a client that knows no signal still gets its answer', async () => {
    const call = await join(new Relay(), 1);

    expect(await call()).toContain('answer 4');
  });

  it.each<[string, Behaviour]>([
    ['a post that hangs', { post: never }],
    ['a stream that never opens', { stream: never }],
    ['a stream that stays open and silent', { chunks: never }],
    ['a stream that keeps sending other chunks', { chunks: () => later(20) }],
  ])('%s ends, the lock is free, and the next call works', async (_name, stuck) => {
    const relay = new Relay();
    const call = await join(relay, 1);
    relay.stuck = stuck;
    const started = performance.now();
    const error = await failure(call());

    expect(error.constructor).toBe(HumanPlusError);
    expect(error.message).toBe(TIMED_OUT);
    expect(performance.now() - started).toBeLessThan(1_900);

    relay.stuck = null;
    expect(await call()).toContain('answer');
  });

  it('a stream that sends empty chunks without a pause ends', async () => {
    const stream = async () => ({
      status: 200,
      chunks: (async function* () {
        while (true) yield '';
      })(),
    });

    expect((await failure(transport({ ...answering(), stream }, 1).exchange(attachment, frame))).message).toBe(TIMED_OUT);
  });

  it("a late answer does not become the next call's answer", async () => {
    const relay = new Relay();
    const call = await join(relay, 1);
    relay.stuck = { stream: never };
    expect((await failure(call())).message).toBe(TIMED_OUT); // its answer, 'answer 4', is still queued

    relay.stuck = null;
    const text = await call();
    expect(text).toContain('answer 6');
    expect(text).not.toContain('answer 4');
  });

  it('a client that fails after the limit leaves no unhandled rejection', async () => {
    const late = async () => {
      await later(1_050);
      throw new Error('late');
    };

    for (const http of [
      { ...answering(), post: late },
      { ...answering(), stream: late },
    ] as RelayHttp[]) {
      expect((await failure(transport(http, 1).exchange(attachment, frame))).message).toBe(TIMED_OUT);
    }
    await later(100);
  });

  it('no request starts after it', async () => {
    const http = answering();
    const stream = vi.spyOn(http, 'stream');
    http.post = async () => {
      await later(1_050);
      return { status: 200, body: '' };
    };

    expect((await failure(transport(http, 1).exchange(attachment, frame))).message).toBe(TIMED_OUT);
    await later(100);
    expect(stream).not.toHaveBeenCalled();
  });

  it('no request starts after it when the client blocked the event loop', async () => {
    const http = answering();
    const stream = vi.spyOn(http, 'stream');
    http.post = async () => {
      const until = performance.now() + 1_010;
      while (performance.now() < until);
      return { status: 200, body: '' };
    };

    expect((await failure(transport(http, 1).exchange(attachment, frame))).message).toBe(TIMED_OUT);
    expect(stream).not.toHaveBeenCalled();
  });

  it.each(['notify', 'detach'] as const)('%s ends too', async (operation) => {
    const http = { ...answering(), post: never } as RelayHttp;
    const subject = transport(http, 1);

    expect(
      (await failure(operation === 'notify' ? subject.notify(attachment, frame) : subject.detach(attachment))).message,
    ).toBe(TIMED_OUT);
  });

  it('gives the client a signal, which is aborted only when the time is up', async () => {
    const calls: unknown[][] = [];
    await transport(answering(calls), 1).exchange(attachment, frame);
    const [post, stream] = [calls[0]?.[3], calls[1]?.[2]] as { signal: AbortSignal }[];

    expect(post?.signal).toBeInstanceOf(AbortSignal);
    expect(stream?.signal).toBe(post?.signal);
    await later(1_050);
    expect(post?.signal.aborted).toBe(false);

    let signal: AbortSignal | undefined;
    const waiting: RelayHttp = {
      ...answering(),
      stream: (_url, _headers, options) =>
        new Promise((_resolve, reject) => {
          signal = options?.signal;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    };
    expect((await failure(transport(waiting, 1).exchange(attachment, frame))).message).toBe(TIMED_OUT);
    expect(signal?.aborted).toBe(true);
  });

  it('closes a stream that is still open, or opens late', async () => {
    const closed: string[] = [];
    const chunks = (name: string): AsyncIterable<string> => ({
      [Symbol.asyncIterator]: () => ({
        next: never,
        return: async () => {
          closed.push(name);
          return never();
        },
      }),
    });

    for (const stream of [
      async () => ({ status: 200, chunks: chunks('open') }),
      async () => {
        await later(1_050);
        return { status: 200, chunks: chunks('late') };
      },
    ]) {
      expect((await failure(transport({ ...answering(), stream }, 1).exchange(attachment, frame))).message).toBe(TIMED_OUT);
    }
    await later(100);
    expect(closed).toEqual(['open', 'late']);
  });

  it('leaves no timer behind, after an answer or an error', async () => {
    vi.useFakeTimers();
    await transport(answering(), 30).exchange(attachment, frame);
    await transport(answering(), 30).notify(attachment, frame);
    await failure(transport({ ...answering(), post: async () => ({ status: 500, body: '' }) }, 30).exchange(attachment, frame));

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the value of timeoutSeconds', () => {
  it.each([-1, 0.5, NaN, Infinity, -Infinity, 2_147_484, '30', true, null])('is refused: %s', (value) => {
    expect(() => transport(answering(), value as number)).toThrowError(
      new HumanPlusError('Human+ relay timeoutSeconds must be a whole number from 0 to 2147483.'),
    );
  });

  it('may be the longest a timer can wait', async () => {
    vi.useFakeTimers();
    const http = { ...answering(), post: never } as RelayHttp;
    let ended = false;
    void failure(transport(http, 2_147_483).exchange(attachment, frame)).then(() => {
      ended = true;
    });

    await vi.advanceTimersByTimeAsync(2_147_482_999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe(true);
  });
});
