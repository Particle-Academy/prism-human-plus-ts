import { Console } from 'node:console';
import { Writable } from 'node:stream';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  HumanPlusError,
  SsePostRelayTransport,
  SurfaceAttachment,
  SurfaceInvitation,
} from '../src/index.js';

const SECRET = 'secret-token-016';
const TOO_SHORT =
  'Human+ relay token is too short: it needs 16 characters without the white space around it.';

function invitation(token: string): SurfaceInvitation {
  return new SurfaceInvitation({
    relayBaseUrl: 'https://8.8.8.8',
    sessionId: 'demo_001',
    token,
    surfaceId: 'sheet:budget',
    application: 'Budget',
  });
}

describe('the relay token', () => {
  it.each([`${SECRET}\n`, `${SECRET}\r\n`, ` \t\r\n${SECRET}\n\r\t `])(
    'is used without a space, tab, carriage return or line feed around it: %j',
    (token) => {
      expect(invitation(token).token).toBe(SECRET);
    },
  );

  it.each(['\u000b', '\f', '\0', '\u00a0', '\u2003', '\ufeff'])(
    'keeps every other character around it: %j',
    (character) => {
      expect(invitation(character + SECRET + character).token).toBe(character + SECRET + character);
    },
  );

  it('keeps white space inside it', () => {
    expect(invitation('secret token\t016').token).toBe('secret token\t016');
  });

  it.each(['', 'a'.repeat(15), `${'a'.repeat(15)}\n`, `${' '.repeat(20)}a`, ' '.repeat(16)])(
    'is refused when it needs the white space around it to reach the minimum length: %j',
    (token) => {
      expect(() => invitation(token)).toThrowError(new HumanPlusError(TOO_SHORT));
    },
  );

  it('has its length counted in bytes of UTF-8', () => {
    expect(invitation('é'.repeat(8)).token).toBe('é'.repeat(8));
    expect(() => invitation('é'.repeat(7))).toThrowError(new HumanPlusError(TOO_SHORT));
  });
});

/** The headers and addresses that reached the client, and the error if nothing did. */
async function send(token: string, authMode: 'query' | 'bearer', action: 'exchange' | 'notify' | 'detach') {
  const sent: { url: string; authorization: string | undefined }[] = [];
  const attachment = new SurfaceAttachment(
    'surface_x',
    'session:one',
    invitation(token),
    { id: 'agent:one', name: 'Agent', color: '#7c3aed' },
    'ts_client',
  );
  const transport = new SsePostRelayTransport(
    {
      post: async (url, headers) => {
        sent.push({ url, authorization: headers['Authorization'] });
        return { status: 200, body: '' };
      },
      stream: async () => ({
        status: 200,
        chunks: (async function* () {
          yield 'data: {"id":7}\n\n';
        })(),
      }),
    },
    { allowedRelayHosts: ['8.8.8.8'], egressProxy: 'http://proxy.internal:3128', authMode },
  );
  const frame = { jsonrpc: '2.0', id: 7, method: 'tools/call' };
  let error: Error | null = null;

  try {
    await (action === 'detach'
      ? transport.detach(attachment)
      : transport[action](attachment, frame));
  } catch (failure) {
    error = failure as Error;
  }

  return { sent, error };
}

describe('a token in a header', () => {
  const controls = [
    ...Array.from({ length: 0x20 }, (_, code) => code).filter((code) => code !== 0x09),
    0x7f,
  ];

  it.each(['exchange', 'notify', 'detach'] as const)(
    'is refused before anything is sent when it holds a control character: %s',
    async (action) => {
      for (const code of controls) {
        const { sent, error } = await send(
          `secret-${String.fromCharCode(code)}token-0123456789`,
          'bearer',
          action,
        );

        expect(sent, `U+${code.toString(16)}`).toEqual([]);
        expect(error?.constructor).toBe(HumanPlusError);
        expect(error?.message).toBe(
          'The Human+ relay token holds a character that cannot stand in a header, such as a line break, so nothing was sent.',
        );
      }
    },
  );

  it('may hold a tab', async () => {
    const { sent, error } = await send('secret-\ttoken-0123456789', 'bearer', 'notify');

    expect(error).toBeNull();
    expect(sent[0]?.authorization).toBe('Bearer secret-\ttoken-0123456789');
  });

  it('is sent without the line break it was read with', async () => {
    const { sent } = await send(`${SECRET}\n`, 'bearer', 'notify');

    expect(sent[0]?.authorization).toBe(`Bearer ${SECRET}`);
  });
});

it('writes a control character of a token in the query string as an escape', async () => {
  const { sent, error } = await send('secret-\ntoken-0123456789', 'query', 'notify');

  expect(error).toBeNull();
  expect(sent[0]?.url).toContain('token=secret-%0Atoken-0123456789&');
});

describe('an invitation in a log', () => {
  const ticket = invitation(SECRET);
  const attachment = new SurfaceAttachment(
    'surface_x',
    'session:one',
    ticket,
    { id: 'agent:one', name: 'Agent', color: '#7c3aed' },
    'ts_client',
  );
  const logged = (...values: unknown[]): string => {
    let text = '';
    const out = new Writable({
      write(chunk, _encoding, done) {
        text += String(chunk);
        done();
      },
    });
    new Console(out).log(...values);
    return text;
  };

  it.each<[string, unknown]>([
    ['an invitation', ticket],
    ['an attachment', attachment],
    ['an attachment in an array', [attachment]],
    ['an attachment after a transition', attachment.transition('detached')],
  ])('does not show the token: %s', (_name, value) => {
    for (const text of [
      inspect(value),
      inspect(value, { depth: 0 }),
      inspect(value, { depth: Infinity, showHidden: true, getters: true, compact: false }),
      logged(value),
      logged('%o %O', value, value),
    ]) {
      expect(text).not.toContain(SECRET);
    }
    const whole = inspect(value, { depth: Infinity });
    expect(whole).toContain('SurfaceInvitation {');
    expect(whole).toContain("sessionId: 'demo_001'");
    expect(whole).toContain("token: '[not shown]'");
  });

  it('is stored, copied and compared as before', () => {
    const plain = {
      relayBaseUrl: 'https://8.8.8.8',
      sessionId: 'demo_001',
      token: SECRET,
      surfaceId: 'sheet:budget',
      application: 'Budget',
      allowInsecureLoopback: false,
    };

    expect(JSON.stringify(ticket)).toBe(JSON.stringify(plain));
    expect(JSON.stringify(attachment)).toContain(SECRET);
    expect(Object.entries(ticket)).toEqual(Object.entries(plain));
    expect(Reflect.ownKeys(ticket)).toEqual(Object.keys(plain));
    expect({ ...ticket }).toStrictEqual(plain);
    expect(structuredClone(ticket)).toStrictEqual(plain);
    expect(new SurfaceInvitation({ ...ticket })).toStrictEqual(ticket);

    const keys: string[] = [];
    for (const key in ticket) keys.push(key);
    expect(keys).toEqual(Object.keys(plain));
  });
});
