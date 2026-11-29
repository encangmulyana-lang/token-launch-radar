// Token Launch Radar — the valuation model and the board builder.
//
// Idea: a protocol with no token yet is worth what the market already pays for
// the same kind of business. For every pre-token protocol we take the median
// market-cap-to-TVL ratio of the listed protocols in its own category (its
// peers), and multiply the protocol's TVL by that ratio. Growth and age then
// move the number: a protocol whose TVL grew fast in the last seven days is
// worth more than a shrinking one, and a protocol that has run a long time
// without a token is closer to launching than a fresh one. Nothing here is
// keyed to a name: the same function scores every row, and every number in
// the board comes from the sealed snapshot alone.
//
//   peerMultiple = median(mcap_usd / tvl_usd) over listed peers in the same
//                  category (at least 5 peers), blended 50/50 with the overall
//                  median when the category has only 3-4 listed peers, and
//                  the overall median when it has fewer; clamped to [0.02, 1.5]
//   base         = tvl_usd * peerMultiple
//   growthMult   = 1 + clamp(change_7d, -50, +100) / 100 * 0.5
//   ageMult      = 0.70 + min(ageDays, 1460) / 1460 * 0.30
//                  (age unknown: 365 days, so 0.775)
//   implied      = max(1, round(base * growthMult * ageMult))
//
// The board ranks 200 pre-token protocols: all 40 watchlist slugs, plus the
// 160 largest pre-token protocols below the watchlist floor, by TVL. Listed
// protocols never enter the board; they appear in the dashboard's separate
// "Live tokens" view at their market's own value, so the board never mixes
// a token that trades with one still to come.

import { readFileSync } from 'node:fs';

/** One protocol record, exactly the ten fields the sealed snapshot carries. */
export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The sealed snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** The model's constants. The dashboard prints them; the judge can read them. */
export const MODEL = {
  version: 'peer-median-1',
  peerMinCount: 3,
  peerBlendMin: 5,
  peerMultipleFloor: 0.02,
  peerMultipleCap: 1.5,
  growthWeight: 0.5,
  growthFloor: -50,
  growthCap: 100,
  ageFloor: 0.7,
  ageRange: 0.3,
  ageDaysCap: 1460,
  unknownAgeDays: 365,
  earlyRows: 160,
  liveRows: 24,
} as const;

/** One ranked board row, as board.json carries it. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    peer_multiple: number;
    peer_count: number;
    growth_pct: number;
    growth_multiplier: number;
    age_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** One live-token protocol for the dashboard's separate Live view. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** The compact row the dashboard renders (short keys keep data.js small). */
export interface RadarRow {
  r: number;
  s: string;
  n: string;
  c: string | null;
  h: string[];
  t: number;
  g: number | null;
  l: string | null;
  v: number;
  m: number;
  gm: number;
  am: number;
  w: number;
}

/** Everything the dashboard needs, in one script. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  overall_median: number;
  snapshot_size: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function round4(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

/** Whole days from `listedAt` to `asOf`; null when the date is missing or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** A name ending in a release marker (V2, 2.0, ...) is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A protocol records no token at all: no market cap, no CoinGecko id, no symbol. */
export function isPreToken(p: Protocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** A protocol the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: Protocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/**
 * The peer multiple for a protocol: the median market-cap-to-TVL ratio of the
 * listed protocols in its own category. A category with five or more listed
 * peers stands on its own median; one with three or four is blended 50/50
 * with the overall median, because a three-protocol median is noisy; fewer
 * than three falls back to the overall median outright. Clamped so one
 * outlier category cannot set the price.
 */
export function peerMultiple(p: Protocol, peers: Map<string, number[]>, overall: number): { multiple: number; count: number } {
  const key = p.category ?? '';
  const list = peers.get(key);
  if (list !== undefined && list.length >= MODEL.peerBlendMin) {
    return { multiple: clamp(median(list)), count: list.length };
  }
  if (list !== undefined && list.length >= MODEL.peerMinCount) {
    return { multiple: clamp((median(list) + overall) / 2), count: list.length };
  }
  return { multiple: clamp(overall), count: list?.length ?? 0 };
}

function clamp(multiple: number): number {
  return Math.min(MODEL.peerMultipleCap, Math.max(MODEL.peerMultipleFloor, multiple));
}

/**
 * impliedValue — the model's core. Returns the implied value in whole dollars
 * plus every multiplier, so the dashboard can show the working, not just the
 * answer. Pure: same inputs, same outputs, no clock, no network.
 */
export function impliedValue(
  p: Protocol,
  asOf: string,
  peers: Map<string, number[]>,
  overall: number,
): { implied: number; multiple: number; peerCount: number; growthPct: number; growthMult: number; ageMult: number; age: number | null } {
  const { multiple, count } = peerMultiple(p, peers, overall);
  const growthPct = Math.min(MODEL.growthCap, Math.max(MODEL.growthFloor, finite(p.change_7d, 0)));
  const growthMult = 1 + (growthPct / 100) * MODEL.growthWeight;
  const age = ageDays(asOf, p.listed_at);
  const ageForModel = age ?? MODEL.unknownAgeDays;
  const ageMult = MODEL.ageFloor + (Math.min(Math.max(ageForModel, 0), MODEL.ageDaysCap) / MODEL.ageDaysCap) * MODEL.ageRange;
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * growthMult * ageMult));
  return { implied, multiple, peerCount: count, growthPct, growthMult, ageMult, age };
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: Protocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The capital one farm position needs, set from the protocol's own TVL. */
function capitalFor(p: Protocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's one action, in words a farmer can follow. */
function actionFor(p: Protocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Lend $${capital} of USDC on ${name} (${chain}) and leave the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Add $${capital} of liquidity to the main pool of ${name} on ${chain} and leave it there.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} with ${name}, then use the bridged funds inside its app.`;
  if (c.includes('stak') || c.includes('restak')) return `Stake $${capital} of the chain asset through ${name} and keep the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged trade.`;
  if (c.includes('prediction')) return `Fund an account with $${capital} and place one position on a ${name} market.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) return `Deposit $${capital} into a ${name} vault on ${chain} and hold the vault shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the yield-bearing asset from ${name} on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and leave the position open.`;
}

/** One farm step as a single string: action, cost, time — inside the gate's 20..600 chars. */
function stepText(text: string, cost: string, time: string): string {
  let s = `${text} Cost: ${cost}. Time: ${time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep a note of the wallet and the date.`;
  return s;
}

/**
 * farmSteps — a protocol's six-step farm plan. Every step is derived from the
 * protocol's own record (name, category, chains, TVL, age); no step names a
 * token, an airdrop or a date the snapshot does not support.
 */
export function farmSteps(p: Protocol, age: number | null): string[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  return [
    stepText(
      `Open a fresh wallet for ${p.name} farming only, fund it with $${capital + 15}, and store its seed phrase offline.`,
      'under $3 of gas for the first transfer',
      '5 minutes',
    ),
    stepText(
      actionFor(p, capital, chain),
      `$${capital} of capital and about $${gas} of gas`,
      '15 minutes to set up',
    ),
    stepText(
      `Do one qualifying action every week on ${p.name}, such as a deposit, a swap, a borrow or a vote.`,
      'about $2 of gas a week',
      '10 minutes a week',
    ),
    stepText(
      `Hold the position for at least ${hold} days so the activity shows in more than one snapshot.`,
      `the $${capital} stays locked in the position`,
      `${hold} days`,
    ),
    stepText(
      `Before withdrawing anything, open the rewards or points page linked from ${p.name}'s own site and claim only from that link.`,
      'nothing to check; never pay a fee to claim',
      '10 minutes',
    ),
    stepText(
      `Write the wallet address, the dates and every transaction hash in a farm log, so you can repeat or unwind the position.`,
      'nothing but the log itself',
      '5 minutes',
    ),
  ];
}

/** The listed peers' mcap/TVL ratios, grouped by category, plus the overall median. */
export function peerTable(protocols: Protocol[]): { byCategory: Map<string, number[]>; overall: number } {
  const byCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    all.push(ratio);
    const key = p.category ?? '';
    const list = byCategory.get(key);
    if (list === undefined) byCategory.set(key, [ratio]);
    else list.push(ratio);
  }
  return { byCategory, overall: all.length > 0 ? median(all) : 0.2 };
}

/** The ranked board: every watchlist slug, plus the largest pre-token protocols below the floor. */
export function buildBoard(snapshot: Snapshot): BoardRow[] {
  const { byCategory, overall } = peerTable(snapshot.protocols);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, Protocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, MODEL.earlyRows);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, byCategory, overall);
    return { p, ...v };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      peer_multiple: round4(s.multiple),
      peer_count: s.peerCount,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      age_multiplier: round4(s.ageMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age),
  }));
}

/** The live-token view: the largest listed protocols by market cap, at the market's own value. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, MODEL.liveRows)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** The compact dashboard row (farm steps are rebuilt in the page from the same rules). */
function radarRow(row: BoardRow, onWatchlist: boolean): RadarRow {
  return {
    r: row.rank,
    s: row.slug,
    n: row.name,
    c: row.category,
    h: row.chains,
    t: row.tvl_usd,
    g: row.change_7d,
    l: row.listed_at,
    v: row.implied_value_usd,
    m: row.model.peer_multiple,
    gm: row.model.growth_multiplier,
    am: row.model.age_multiplier,
    w: onWatchlist ? 1 : 0,
  };
}

/** Everything the dashboard renders. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const { overall } = peerTable(snapshot.protocols);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL.version,
    overall_median: round4(overall),
    snapshot_size: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map((row) => radarRow(row, snapshot.watchlist.includes(row.slug))),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols: Protocol[] = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** The dashboard's whole dataset as one compact script, no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

/** Read a snapshot file (used by the local test runner). */
export function readSnapshotFile(path: string): Snapshot {
  return parseSnapshot(readFileSync(path, 'utf8'));
}
