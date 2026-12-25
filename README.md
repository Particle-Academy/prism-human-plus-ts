# Prism Human+ for TypeScript

Humans and agents sharing one surface, across a trust boundary. The TypeScript
port of
[`particle-academy/prism-human-plus`](https://github.com/Particle-Academy/prism-human-plus).

Zero runtime dependencies. Node 22+.

```
npm install @particle-academy/prism-human-plus
```

## Usage

```ts
import {
  HumanPlusManager,
  InMemoryAttachmentStore,
  TrustPolicy,
} from '@particle-academy/prism-human-plus';

const manager = new HumanPlusManager(
  myRelayTransport,
  new InMemoryAttachmentStore(),
  TrustPolicy.allowing(['sheet_write', 'web_search']),
);
```

A refusal throws a subclass of `HumanPlusError` — `ToolRefused`,
`AttachmentUnauthorized`, `SurfaceChangedUnderYou` and the rest — so the reason
is in the type, not only in the message.

## Confirmation belongs to the human

This is the property the package exists to hold. A surface offers tools; some of
those tools are how a person says **yes**. An agent that can call
`terminal_confirm` approves its own proposals, and the surface then has no way
to tell a human decision from a machine one.

So any tool name with `confirm`, `reject`, `accept`, `approve` or `deny` as a
whole word is **reserved for the human confirmation surface** and refused to the
agent under every trust level, the wildcard included. A word ends at `_`, `.`,
`:` or `-`, at a capital that starts a new word (`sheetConfirm`, `UIConfirm`)
and at a digit (`confirm2`). Capitals don't matter when the verb stands alone
between separators and digits (`ConFirm`).

`everyTool()` also leaves out every other tool whose name contains `confirm`, `accept`
or `approve`, such as `send_confirmation_email`, `acceptance_test` or
`list_approved_orders`. Capitals, digits and separators don't count, so an ordinary
name in which these letters only meet by chance, such as `beacon_firmware_update`, is
refused too: trust such a name exactly. For `reject` and `deny` only a whole word of the
name counts.

**A rule about names can't know every word for yes.** The safe way is to list the tools
your agent may call by their exact names with `TrustPolicy.allowing([...])`: with
`everyTool()` the surface decides which tools there are.

A tool named `__proto__` is refused unless your policy has a pin for it.
JavaScript drops a pin written under this name in an object literal or by
assignment, so build the pins with `Object.fromEntries`:

```ts
const pins = Object.fromEntries(reviewedTools.map((tool) => [tool.name, tool.digest()]));
const policy = TrustPolicy.everyTool(pins);
```

Without its pin the tool is missing from `tools()`, and `call()` says why. PHP and
Python keep such a pin, so there this tool is judged like any other.

**The name is normalised against an explicit codepoint set before that check.**
That is not tidiness. A tool name is chosen by the *surface*, and before
normalisation a surface could name its tool `terminal_confirm ` — one trailing
space — and the reservation simply did not fire, handing the confirmation tool
to the agent with nothing raised anywhere. That was G-36, and it was broken in
**all three languages at once**, which is why no cross-language comparison could
see it.

The fix is a codepoint set spelled identically in PHP, Python and TypeScript —
deliberately **not** each language's own `trim()`, which would have closed the
ASCII hole and opened three new Unicode ones. This port also carried G-33: `$`
in a JavaScript regex matches only at the very end, while PCRE and Python also
match before a final trailing newline, so `terminal_confirm\n` was reserved in
the other two and callable here. Normalising closes both, which is why the
narrower fix was not taken.

Normalising can only ever make the check **more** inclusive — it can reserve a
name that was previously callable and can never un-reserve one. The allowlist is
matched against the raw name and is deliberately left untouched.

## Results

The text of every tool result passes through a `ResultGuard`:

- A result over the byte limit (65,536 by default) is refused, not truncated.
- The text is wrapped in an `<untrusted-tool-output>` tag with a random id, so
  the surface's output cannot close the wrapper.
- In that text `&`, `<` and `>` are entities, and control, direction and hidden
  characters are numbered references: `a < b` arrives as `a &lt; b`. The byte
  limit counts the text before this.
- An error text from the surface is framed the same way.
- The `handle` of a change from `changesSince()` is not framed. It comes back as the
  surface wrote it. It is untrusted text: frame it as data before a model reads it.

The wrapper makes a prompt injection harder. It does not make one impossible.

## Lost updates

A surface with two writers can lose one of them. `SurfaceRevision` carries what
the writer last saw, and a write against a stale revision raises
`SurfaceChangedUnderYou` rather than overwriting. Your application finds the
stale marker in the error's `revision`; the message for the model does not show
it.

`ConflictDetection` is a four-state answer — `not_observed`, `unavailable`,
`minted`, `enforced` — because "we did not look" and "the surface cannot do it"
are different facts, and collapsing them to a boolean reports the first as
safety. `requireRevision` is off by default: a surface with one writer is not in
danger, and refusing it would be this package's opinion rather than a
protection.

## Attachments

An attachment belongs to an owner, and `AttachmentUnauthorized` is thrown when
anyone else reaches for it. The relay also refuses to resolve to a private or
reserved address — the same SSRF reasoning as `prism-browser`, applied to a
surface that fetches on an agent's behalf.

A relay token needs at least 16 characters, not counting the spaces, tabs and
line breaks around it, which are removed.

`console.log` of an invitation doesn't show the token. `console.dir` and
`console.table` still do, and so do `JSON.stringify` and a copy.

## Relay policy

Each POST and GET validates the relay URL and all local DNS answers. Empty,
failed, mixed, private, and reserved results are refused. The HTTP client must
route through the declared trusted egress proxy: local preflight cannot pin
its later connection. `allowUnverifiedEgress` remains an explicit mode for
isolated local testing and skips named-host DNS verification.

Your `RelayHttp` has three duties, because this package can't see what your
client does. Follow no redirects and return a 3xx response as it is: the new
address wasn't checked, and the request carries the relay token. Send every
request through `egressProxy`, when it is set. And don't let `NO_PROXY` or
`no_proxy` in the environment exempt the relay: some clients read them even when
you give them a proxy.

HTTP 401 raises `AttachmentUnauthorized`, 409 raises `SurfaceRevisionRejected`,
and 410 raises `SurfaceUnavailable`. A detach on 410 succeeds. Response body
text does not change the HTTP failure category.

One event of the relay's stream may have `maxFrameBytes`, 262,144 by default. The
limit applies while the event is read. All events of one exchange together, also
answers to other calls, may have 64 times as many, 16 MiB by default. The error says
which limit was reached.

When your `RelayHttp` fails, the transport throws a `HumanPlusError` with the
text `Fancy relay request failed.` and without the original error, which can
hold the relay URL and its token. To see that error, log it in your `RelayHttp`.
An abort from a signal of your own client arrives as this error too.

When a call ends, the transport closes the stream: it calls `return()` on the
iterator of `chunks`. A generator that was not started runs no code then. So when
the relay answers with an error status, end the connection yourself before you
return, or return an iterator that ends it.

### Time limit

**There is no time limit unless you set one.** Without it, a relay that never
answers holds the call and the attachment's lock. 30 seconds is a good value when
no tool waits for a person. The next minor version makes 30 the default.

```ts
new SsePostRelayTransport(myHttp, {
  allowedRelayHosts: ['relay.example.com'],
  egressProxy: 'http://proxy.internal:3128',
  timeoutSeconds: 30,
});
```

`timeoutSeconds` is a whole number of seconds, and 0 is no limit. It covers one
exchange, counted from before its first request, and also one notification or
detach. The first call on an attachment makes three exchanges and a notification.

- When the time is up, you get a `HumanPlusError`, and the package starts no further
  request. **The call may have taken effect.** Read the surface again, and do not
  simply repeat it.
- A `RelayHttp` of yours that repeats requests can still send one after the time is
  up. Do not repeat the POST requests to the relay there: a tool call could then be
  sent twice.
- A surface tool that answers only after a person has decided is cut off too, and
  the person can still approve. Set a longer limit for such a surface, or none.
- Your `RelayHttp` gets `{ signal }` as its last argument when there is a limit.
  Pass the signal to your HTTP client, so that the request really ends. The
  transport stops waiting in any case.
- A class that implements `RelayHttp` and has an extra parameter of its own there,
  such as `retries = 3`, no longer compiles (TS2416). Move that value to the
  constructor, or pass `{ post: (url, headers, body) => own.post(url, headers, body), … }`.
- After a timeout, the old stream can stay open under the same client id. If the
  relay gives each answer to only one stream, the next call can time out too.

## Parity

Pinned against the PHP reference and the Python port by prism-parity's
human-plus corpora. Two gaps remain open on digests (G-34, G-35) and are tracked
in the envelope's port-gaps register. Worth reading before relying on
cross-language digest equality.
