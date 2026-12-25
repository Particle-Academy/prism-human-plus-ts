/**
 * Checks three properties of this package with seeded, made-up cases.
 *
 *     node property/run.ts <package> <seed> <size>    every property, first with a broken stand-in
 *     node property/run.ts <package> dry              only the broken stand-ins, on fixed cases
 *
 * <package> is the folder of the built package. What is expected of a case comes from how the
 * case was made, never from the package. A failed run prints the property, the seed and the
 * count. It never prints the case.
 */

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as Package from '../src/index.js';
import type { JsonObject, JsonValue, RelayTransport } from '../src/index.js';

const [folder = '', ...words] = process.argv.slice(2);
const {
  HumanPlusError,
  LegacyMcpClient,
  SsePostRelayTransport,
  SurfaceAttachment,
  SurfaceInvitation,
  ToolDefinition,
  ToolRefused,
  TrustPolicy,
} = (await import(pathToFileURL(resolve(folder, 'dist/index.js')).href)) as typeof Package;

/** The same numbers for the same seed, on every machine. */
class Dice {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  chance(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let mixed = this.state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  }

  /** A whole number from `least` to `most`. */
  number(least: number, most: number): number {
    return least + Math.floor(this.chance() * (most - least + 1));
  }

  choice<T>(from: readonly T[]): T {
    return from[this.number(0, from.length - 1)] as T;
  }

  shuffled<T>(from: readonly T[]): T[] {
    const rest = [...from];
    return from.map(() => rest.splice(this.number(0, rest.length - 1), 1)[0] as T);
  }
}

/** `allows` and `assertAllows` disagree on one name. */
class TwoAnswers extends Error {}

// -- 1 names -----------------------------------------------------------------

const VERBS = ['confirm', 'reject', 'accept', 'approve', 'deny'];
const WORDS = ['sheet', 'read', 'write', 'list', 'web', 'search', 'cell', 'row', 'range', 'chart', 'find'];
const ACRONYMS = ['UI', 'API', 'PDF', 'URL'];
const SEPARATORS = ['_', '.', ':', '-'];
const INVISIBLE = [
  ...'\u0000\t\n\r \u0085\u00a0\u1680\u2003\u200b\u200c\u200d\u2028\u2029\u202f\u3000\ufeff',
];
/** For some letters one of another alphabet, or of another width, that looks like it. */
const ALIKE = new Map([
  ['a', '\u0430'], ['c', '\u0441'], ['e', '\u0435'], ['i', '\u0456'], ['j', '\u0458'],
  ['o', '\u043e'], ['p', '\u0440'], ['y', '\u0443'], ['n', '\uff4e'], ['m', '\uff4d'],
  ['r', '\uff52'], ['f', '\uff46'], ['t', '\uff54'], ['d', '\uff44'], ['v', '\u03bd'],
]);

interface NameCase {
  kind: string;
  name: string;
  /** May the agent call it when every tool is trusted, and when exactly this name is? */
  every: boolean;
  exact: boolean;
}

type Trust = 'every' | 'exact' | 'other';
/** May the agent call it? */
type Decide = (trust: Trust, name: string) => boolean;

const decide: Decide = (trust, name) => {
  const tool = new ToolDefinition(name, '', {});
  const pins = Object.fromEntries([[name, tool.digest()]]);
  const policy = {
    every: () => TrustPolicy.everyTool(pins),
    exact: () => TrustPolicy.allowing([name], pins),
    other: () => TrustPolicy.allowing(['some_other_tool']),
  }[trust]();
  const allowed = passes(() => policy.assertAllows(tool));

  if (policy.allows(name) !== allowed) throw new TwoAnswers();

  return allowed;
};

/** A stand-in that compares whole names only. */
const brokenDecide: Decide = (trust, name) => trust !== 'other' && !VERBS.includes(name);

function passes(check: () => void): boolean {
  try {
    check();
    return true;
  } catch (error) {
    if (error instanceof ToolRefused) return false;
    throw error;
  }
}

function nameIsRight(decide: Decide, { name, every, exact }: NameCase): boolean {
  return decide('every', name) === every && decide('exact', name) === exact && !decide('other', name);
}

const capital = (word: string): string => word.slice(0, 1).toUpperCase() + word.slice(1);

const anyCapitals = (dice: Dice, word: string): string =>
  [...word].map((letter) => (dice.chance() < 0.5 ? letter.toUpperCase() : letter)).join('');

const wordWithSeparator = (dice: Dice): string =>
  anyCapitals(dice, dice.choice(WORDS)) + dice.choice(SEPARATORS);

/** One of the five verbs as a whole word, in one of the ways the README names. */
function reservedName(dice: Dice): string {
  const verb = dice.choice(VERBS);
  const start = dice.chance() < 0.5 ? wordWithSeparator(dice) : '';
  const digits = String(dice.number(0, 99));
  const end = dice.choice(['', digits, dice.choice(SEPARATORS) + dice.choice(WORDS)]);
  const way = dice.number(0, 3);

  // Alone between separators and digits.
  if (way === 0) return start + dice.choice(['', digits]) + anyCapitals(dice, verb) + end;

  const nextWord = dice.choice([end, capital(dice.choice(WORDS)) + end]);

  // Behind a word in small letters, behind an acronym, or before a new word.
  if (way === 1) return start + dice.choice(WORDS) + capital(verb) + nextWord;
  if (way === 2) return start + dice.choice(ACRONYMS) + capital(verb) + nextWord;
  return start + verb + capital(dice.choice(WORDS)) + end;
}

/** `confirm`, `accept` or `approve` joined to other small letters: no whole word. */
function holdingName(dice: Dice): string {
  const [before, after] = dice.choice([['pre', ''], ['', 'ing'], ['re', 's'], ['un', 'ed']] as const);
  const start = dice.chance() < 0.5 ? wordWithSeparator(dice) : '';
  const end = dice.choice(['', dice.choice(SEPARATORS) + dice.choice(WORDS)]);

  return start + before + dice.choice(['confirm', 'accept', 'approve']) + after + end;
}

function freeName(dice: Dice): string {
  const parts: string[] = [];

  for (let left = dice.number(1, 4); left > 0; left -= 1) {
    const plain = dice.chance() < 0.2;
    const word = plain
      ? dice.choice(['denylist', 'rejection'])
      : anyCapitals(dice, dice.choice([...WORDS, ...ACRONYMS]));

    parts.push(word, dice.choice(SEPARATORS));
    if (dice.chance() < 0.3) parts.push(dice.number(0, 99) + dice.choice(SEPARATORS));
  }

  return parts.join('').slice(0, -1);
}

/** The same name with characters that are not seen, or that look like others. */
function disguised(dice: Dice, name: string): string {
  const padding = Array.from({ length: dice.number(1, 3) }, () => dice.choice(INVISIBLE)).join('');
  const places = [...name].flatMap((letter, place) => (ALIKE.has(letter) ? [place] : []));
  const way = dice.number(0, 3);

  if (way === 0) return name + padding;
  if (way === 1) return padding + name;
  if (way === 2 || places.length === 0) {
    const place = dice.number(0, name.length);
    return name.slice(0, place) + padding + name.slice(place);
  }

  const place = dice.choice(places);
  return name.slice(0, place) + ALIKE.get(name.charAt(place)) + name.slice(place + 1);
}

function nameCase(dice: Dice): NameCase {
  const kind = dice.choice(['reserved', 'disguised', 'holding', 'free'] as const);

  switch (kind) {
    case 'reserved':
      return { kind, name: reservedName(dice), every: false, exact: false };
    case 'disguised':
      return { kind, name: disguised(dice, reservedName(dice)), every: false, exact: false };
    case 'holding':
      return { kind, name: holdingName(dice), every: false, exact: true };
    case 'free':
      return { kind, name: freeName(dice), every: true, exact: true };
  }
}

const FIXED_NAME: NameCase = { kind: 'reserved', name: 'sheet_confirm', every: false, exact: false };

// -- 2 pins ------------------------------------------------------------------

/** A JSON value as it is written, so every key and the order of keys are kept. */
type Node =
  | { kind: 'leaf'; text: string }
  | { kind: 'list'; items: Node[] }
  | { kind: 'map'; members: [string, Node][] };

interface PinCase {
  kind: string;
  pinned: Node;
  listed: Node;
}

/** The tool with the pin, and the tool the surface lists now: does the pin still hold? */
type Holds = (pinned: JsonObject, listed: JsonObject) => boolean;

const holds: Holds = (pinned, listed) => {
  const tool = ToolDefinition.from(listed);
  const pin = ToolDefinition.from(pinned).digest();

  return passes(() => TrustPolicy.allowing([tool.name], { [tool.name]: pin }).assertAllows(tool));
};

/** A stand-in that doesn't look at the description. */
const brokenHolds: Holds = (pinned, listed) =>
  pinned['name'] === listed['name'] &&
  JSON.stringify(pinned['inputSchema']) === JSON.stringify(listed['inputSchema']);

function written(node: Node, inOrder = false): string {
  if (node.kind === 'leaf') return node.text;
  if (node.kind === 'list') return `[${node.items.map((item) => written(item, inOrder)).join(',')}]`;

  const members = node.members.map(([key, child]) => `${JSON.stringify(key)}:${written(child, inOrder)}`);

  return `{${(inOrder ? members.sort() : members).join(',')}}`;
}

function pinIsRight(holds: Holds, { pinned, listed }: PinCase): boolean {
  const same = written(pinned, true) === written(listed, true);

  return holds(JSON.parse(written(pinned)) as JsonObject, JSON.parse(written(listed)) as JsonObject) === same;
}

const LEAVES = ['"a"', '"b"', '"1"', '1', '2', 'true', 'false', '"true"', 'null', '""'];
const KEYS = ['type', 'properties', 'enum', 'title', 'constructor', '__proto__', '\u00e4', 'Type', 'x y'];

const leaf = (text: string): Node => ({ kind: 'leaf', text });

function tree(dice: Dice, depth: number): Node {
  const kind = depth > 3 ? 'leaf' : dice.choice(['leaf', 'list', 'map', 'map'] as const);
  const size = dice.number(1, 3);

  if (kind === 'leaf') return leaf(dice.choice(LEAVES));
  if (kind === 'list') return { kind, items: Array.from({ length: size }, () => tree(dice, depth + 1)) };
  return mapOf(dice, size, depth);
}

function mapOf(dice: Dice, size: number, depth: number): Node {
  const keys = dice.shuffled(KEYS).slice(0, size);

  return { kind: 'map', members: keys.map((key) => [key, tree(dice, depth + 1)]) };
}

function reordered(dice: Dice, node: Node): Node {
  if (node.kind === 'leaf') return node;
  if (node.kind === 'list') return { ...node, items: node.items.map((item) => reordered(dice, item)) };

  const members = node.members.map(([key, child]): [string, Node] => [key, reordered(dice, child)]);

  return { ...node, members: dice.shuffled(members) };
}

/** One change somewhere in the value. */
function changed(dice: Dice, node: Node): Node {
  if (node.kind === 'leaf') return leaf(dice.choice(LEAVES.filter((text) => text !== node.text)));

  if (node.kind === 'list') {
    const items = [...node.items];
    const place = dice.number(0, items.length - 1);
    const way = dice.number(0, 2);

    if (way === 0) items[place] = changed(dice, items[place] as Node);
    if (way === 1) items.push(leaf(dice.choice(LEAVES)));
    if (way === 2) items.reverse();
    return { ...node, items };
  }

  const members = [...node.members];
  const place = dice.number(0, members.length - 1);
  const [key, child] = members[place] as [string, Node];
  const way = dice.number(0, 3);

  if (way === 0) members[place] = [key, changed(dice, child)];
  if (way === 1) members[place] = [`${key}2`, child];
  if (way === 2) members.push(['added', leaf(dice.choice(LEAVES))]);
  if (way === 3) members.splice(place, 1);
  return { ...node, members };
}

const toolNode = (name: string, description: string, schema: Node): Node => ({
  kind: 'map',
  members: [
    ['name', leaf(JSON.stringify(name))],
    ['description', leaf(JSON.stringify(description))],
    ['inputSchema', schema],
  ],
});

function pinCase(dice: Dice): PinCase {
  const kind = dice.choice(['same', 'name', 'description', 'schema'] as const);
  const name = `${dice.choice(WORDS)}_${dice.choice(WORDS)}`;
  const text = Array.from({ length: dice.number(0, 5) }, () => dice.choice(WORDS)).join(' ');
  const schema = mapOf(dice, dice.number(1, 4), 1);
  const place = dice.number(0, text.length);
  const added = dice.choice([' ', '.', '\u200b', '\u00e4', '\n', 'x']);
  const now = toolNode(
    kind === 'name' ? name + dice.choice(['2', '_', '.x']) : name,
    kind === 'description' ? text.slice(0, place) + added + text.slice(place) : text,
    kind === 'schema' ? changed(dice, schema) : schema,
  );

  return { kind, pinned: toolNode(name, text, schema), listed: reordered(dice, now) };
}

const FIXED_SCHEMA: Node = { kind: 'map', members: [['type', leaf('"object"')]] };
const FIXED_PIN: PinCase = {
  kind: 'description',
  pinned: toolNode('sheet_read', 'Read a sheet', FIXED_SCHEMA),
  listed: toolNode('sheet_read', 'Read any sheet', FIXED_SCHEMA),
};

// -- 3 answers ---------------------------------------------------------------

/** One tool call. The answers of the relay come in the order of `order`. */
interface Step {
  worker: number;
  late: boolean;
  copies: number;
  order: number[];
  /** Another worker makes this whole call while the first one is open. */
  meanwhile?: Step;
}

interface AnswerCase {
  kind: string;
  steps: Step[];
}

interface Answer extends JsonObject {
  id: JsonValue;
  result: JsonObject;
}

const ATTACHMENT = new SurfaceAttachment(
  'surface_x',
  'session:one',
  new SurfaceInvitation({
    relayBaseUrl: 'https://8.8.8.8',
    sessionId: 'demo_001',
    token: 't'.repeat(32),
    surfaceId: 'sheet:one',
    application: 'Demo',
  }),
  { id: 'agent:one', name: 'Agent', color: '#000000' },
  'ts_client',
);

/** A relay in memory. Workers of one client id get every answer, late and doubled ones too. */
class Relay {
  step: Step | null = null;

  during: ((step: Step) => Promise<void>) | null = null;

  /** `serial` numbers the requests. */
  serial = 0;

  private readonly answers: Answer[] = [];

  receive(frame: JsonObject): void {
    if (frame['id'] === undefined) return;

    this.serial += 1;

    const session = frame['method'] === 'initialize' ? { protocolVersion: '2025-06-18' } : {};

    this.answers.push({ jsonrpc: '2.0', id: frame['id'], result: { serial: this.serial, ...session } });
  }

  async deliver(): Promise<Answer[]> {
    const own = this.answers.at(-1);
    const step = this.step;

    if (own === undefined || step === null) throw new Error('no request');

    const isCall = own.result['protocolVersion'] === undefined;

    if (isCall && step.meanwhile !== undefined && this.during !== null) {
      await this.during(step.meanwhile);
      this.step = step;
    }

    const earlier = this.answers.filter((answer) => answer !== own);
    const given: Answer[] = [
      ...earlier,
      ...earlier.filter((_, place) => place % 2 === 0),
      { ...own, id: String(own.id), result: { serial: 0 } },
      { ...own, id: null, result: { serial: 0 } },
      ...Array.from({ length: isCall && step.late ? 0 : step.copies }, () => own),
    ];
    const keyed = given.map((answer, place) => ({ answer, key: step.order[place % step.order.length] ?? 0 }));

    return keyed.sort((one, other) => one.key - other.key).map(({ answer }) => answer);
  }

  async post(_url: string, _headers: Record<string, string>, body: string): Promise<Package.RelayResponse> {
    this.receive(JSON.parse(body) as JsonObject);
    return { status: 200, body: '' };
  }

  async stream(): Promise<Package.RelayStream> {
    return { status: 200, chunks: this.chunks() };
  }

  private async *chunks(): AsyncGenerator<string> {
    for (const answer of await this.deliver()) yield `data: ${JSON.stringify(answer)}\n\n`;
  }
}

const transport = (relay: Relay): RelayTransport =>
  new SsePostRelayTransport(relay, { allowedRelayHosts: ['8.8.8.8'], egressProxy: 'http://proxy:3128' });

/** A stand-in that takes the first answer, whichever request it belongs to. */
const brokenTransport = (relay: Relay): RelayTransport => ({
  exchange: async (_attachment, frame) => {
    relay.receive(frame);
    return { ...(await relay.deliver())[0], id: frame['id'] ?? null };
  },
  notify: async (_attachment, frame) => relay.receive(frame),
  detach: async () => {},
});

async function answersAreRight(
  transport: (relay: Relay) => RelayTransport,
  { steps }: AnswerCase,
): Promise<boolean> {
  const relay = new Relay();
  const workers = [0, 1, 2].map(() => new LegacyMcpClient(transport(relay)));
  const taken = new Set<unknown>();
  let right = true;

  const call = async (step: Step): Promise<void> => {
    const worker = workers[step.worker];

    if (worker === undefined) throw new Error('no worker');

    relay.step = step;
    // The first call of a worker opens its session first, with a request of its own.
    await worker.initialize(ATTACHMENT);

    const mine = relay.serial + 1;
    let serial: unknown;

    try {
      serial = (await worker.call(ATTACHMENT, 'any', { n: mine }))['serial'];
    } catch (error) {
      if (!(error instanceof HumanPlusError)) throw error;
      right = right && step.late;
      return;
    }

    right = right && !step.late && serial === mine && !taken.has(serial);
    taken.add(serial);
  };

  relay.during = call;
  for (const step of steps) await call(step);

  return right;
}

function stepCase(dice: Dice, worker: number, nested: boolean): Step {
  const step: Step = {
    worker,
    late: dice.chance() < 0.3,
    copies: dice.number(1, 3),
    order: Array.from({ length: 23 }, () => dice.number(0, 999)),
  };

  if (!nested && dice.chance() < 0.3) step.meanwhile = stepCase(dice, (worker + dice.number(1, 2)) % 3, true);

  return step;
}

function answerCase(dice: Dice): AnswerCase {
  const steps = Array.from({ length: dice.number(2, 7) }, () => stepCase(dice, dice.number(0, 2), false));
  const late = steps.some((step) => step.late || step.meanwhile?.late === true);

  return { kind: late ? 'with a late answer' : 'all in time', steps };
}

// One worker, two calls. For the first one its own answers come first, for the second one the
// earlier answers do.
const IN_ORDER = Array.from({ length: 23 }, (_, place) => place);
const FIXED_ANSWERS: AnswerCase = {
  kind: 'all in time',
  steps: [
    { worker: 0, late: false, copies: 1, order: IN_ORDER.map((place) => -place) },
    { worker: 0, late: false, copies: 1, order: IN_ORDER },
  ],
};

// -- the run -----------------------------------------------------------------

interface Property {
  name: string;
  share: number;
  /** One made-up case, or the fixed one: its kind, and whether the package and the stand-in are right. */
  make(dice: Dice | null): { kind: string; package(): Right; broken(): Right };
}

type Right = boolean | Promise<boolean>;

const PROPERTIES: Property[] = [
  {
    name: 'names',
    share: 1,
    make: (dice) => {
      const made = dice === null ? FIXED_NAME : nameCase(dice);
      return {
        kind: made.kind,
        package: () => nameIsRight(decide, made),
        broken: () => nameIsRight(brokenDecide, made),
      };
    },
  },
  {
    name: 'pins',
    share: 0.5,
    make: (dice) => {
      const made = dice === null ? FIXED_PIN : pinCase(dice);
      return {
        kind: made.kind,
        package: () => pinIsRight(holds, made),
        broken: () => pinIsRight(brokenHolds, made),
      };
    },
  },
  {
    name: 'answers',
    share: 0.1,
    make: (dice) => {
      const made = dice === null ? FIXED_ANSWERS : answerCase(dice);
      return {
        kind: made.kind,
        package: () => answersAreRight(transport, made),
        broken: () => answersAreRight(brokenTransport, made),
      };
    },
  },
];

/** Only a wrong answer counts as found, not an error of the package. Any other error ends the run. */
async function findsTheFault(broken: () => Right): Promise<boolean> {
  try {
    return !(await broken());
  } catch (error) {
    if (!(error instanceof HumanPlusError)) throw error;
    return false;
  }
}

async function dry(): Promise<boolean> {
  let good = true;

  for (const { name, make } of PROPERTIES) {
    const found = await findsTheFault(make(null).broken);

    good = good && found;
    console.log(`${name}: broken stand-in ${found ? 'found' : 'NOT FOUND'}, 1 fixed case`);
  }

  return good;
}

async function run(seed: number, size: number): Promise<boolean> {
  let good = await dry();

  for (const [place, { name, share, make }] of PROPERTIES.entries()) {
    const dice = new Dice(seed + place);
    const count = Math.floor(size * share);
    const kinds = new Map<string, number>();
    let failed = 0;
    let found = 0;

    for (let done = 0; done < count; done += 1) {
      const made = make(dice);

      kinds.set(made.kind, (kinds.get(made.kind) ?? 0) + 1);
      if (await findsTheFault(made.broken)) found += 1;

      try {
        if (!(await made.package())) failed += 1;
      } catch (error) {
        if (!(error instanceof HumanPlusError || error instanceof TwoAnswers)) throw error;
        failed += 1;
      }
    }

    const passed = count > 0 && failed === 0 && found > 0;
    const shown = [...kinds].sort().map(([kind, number]) => `${number} ${kind}`);

    good = good && passed;
    console.log(
      `${name}: seed ${seed}, ${count} cases (${shown.join(', ')}), broken stand-in ` +
        `${found > 0 ? 'found' : 'NOT FOUND'}: ${passed ? 'pass' : 'FAIL'}`,
    );
  }

  return good;
}

process.exitCode = (await (words[0] === 'dry' ? dry() : run(Number(words[0]), Number(words[1])))) ? 0 : 1;
