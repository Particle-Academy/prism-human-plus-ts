import { describe, expect, it } from 'vitest';
import { HumanPlusError, SsePostRelayTransport, SurfaceAttachment, SurfaceInvitation } from '../src/index.js';

/*
 * The relay URL that is checked is the URL that is used. Two readers of one URL can see two hosts in it, so a URL
 * they could read in different ways is refused. The rows are the same in the PHP and Python packages.
 */

/** One notification to this relay URL, with every rule about the address of a relay left on. */
async function notifiedAt(url: string, ports = [443], host = 'relay.example.com', loopback = false) {
  const sent: string[] = [];
  const transport = new SsePostRelayTransport(
    {
      post: async (to) => {
        sent.push(to);
        return { status: 202, body: '' };
      },
      stream: async () => ({ status: 200, chunks: (async function* () {})() }),
    },
    { allowedRelayHosts: [host], allowedRelayPorts: ports, allowUnverifiedEgress: true },
  );
  let error: unknown = null;

  try {
    const invitation = new SurfaceInvitation({
      relayBaseUrl: url,
      sessionId: 'demo_001',
      token: 'a'.repeat(32),
      surfaceId: 'sheet:one',
      application: 'Demo',
      allowInsecureLoopback: loopback,
    });
    const participant = { id: 'agent:one', name: 'One', color: '#000000' };
    await transport.notify(
      new SurfaceAttachment('surface_1', 'session:one', invitation, participant, 'ts_client'),
      { jsonrpc: '2.0', method: 'ping' },
    );
  } catch (thrown) {
    error = thrown;
  }

  return { sent, error };
}

const BACKSLASH = String.fromCharCode(92);

describe('the relay URL', () => {
  it.each([
    ['a backslash before another host', `https://relay.example.com${BACKSLASH}@other.example.net/x`],
    ['a backslash in the path', `https://relay.example.com/a${BACKSLASH}b`],
    ['a tab in the host', 'https://relay.exam\tple.com'],
    ['a line feed in the host', 'https://relay.exam\nple.com'],
    ['a carriage return in the host', 'https://relay.exam\rple.com'],
    ['a tab in the path', 'https://relay.example.com/a\tb'],
    ['a line feed in the path', 'https://relay.example.com/a\nb'],
    ['a line feed at the end', 'https://relay.example.com\n'],
    ['a space at the end', 'https://relay.example.com/a '],
    ['a space in the path', 'https://relay.example.com/a b'],
    ['a NUL byte in the path', 'https://relay.example.com/a\u0000b'],
    ['DEL in the path', 'https://relay.example.com/a\u007Fb'],
    ['a no-break space in the path', 'https://relay.example.com/a\u00A0b'],
    ['an ideographic space in the path', 'https://relay.example.com/a\u3000b'],
    ['an empty query', 'https://relay.example.com?'],
    ['an empty query after a path', 'https://relay.example.com/a?'],
    ['an empty fragment', 'https://relay.example.com#'],
    ['an empty user', 'https://@relay.example.com'],
    ['a percent-encoded host', 'https://%72elay.example.com'],
    ['no slashes before the host', 'https:relay.example.com'],
  ])('is not used when it can be read in two ways: %s', async (_label, url) => {
    const seen = await notifiedAt(url);

    expect(seen.sent).toEqual([]);
    expect(seen.error).toBeInstanceOf(HumanPlusError);
  });

  it.each([
    ['a host', 'https://relay.example.com', 'https://relay.example.com'],
    ['a slash at the end', 'https://relay.example.com//', 'https://relay.example.com'],
    ['a path', 'https://relay.example.com/Fancy/relay-v1/', 'https://relay.example.com/Fancy/relay-v1'],
    ['capitals in the host', 'https://Relay.Example.com/a', 'https://relay.example.com/a'],
    ['the port of https', 'https://relay.example.com:443/a', 'https://relay.example.com/a'],
    [
      'a path with an encoded space, an at sign and a colon',
      'https://relay.example.com/a%20b/c@d:e',
      'https://relay.example.com/a%20b/c@d:e',
    ],
  ])('is used as it was checked: %s', async (_label, url, used) => {
    const seen = await notifiedAt(url);

    expect(seen.error).toBeNull();
    expect(seen.sent).toHaveLength(1);
    expect(seen.sent[0]?.startsWith(`${used}/demo_001/inbox?`)).toBe(true);
  });

  it.each([
    ['only 443 is declared', 'http://127.0.0.1', [443], false],
    ['80 is declared', 'http://127.0.0.1', [80], true],
    ['the port is in the URL', 'http://127.0.0.1:8080', [8080], true],
  ])('is checked as port 80 for http without a port: %s', async (_label, url, ports, sent) => {
    const seen = await notifiedAt(url, ports, '127.0.0.1', true);

    expect(seen.sent).toHaveLength(sent ? 1 : 0);
    expect(seen.error === null).toBe(sent);
  });
});
