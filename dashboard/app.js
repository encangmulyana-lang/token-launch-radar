// Token Radar dashboard — renders the board from window.RADAR (data.js).
// No network: every byte the page needs ships beside it.
//
// Farm steps are rebuilt here from the same rules as lib/model.ts's
// farmSteps(): capital from TVL, hold days from age, the action from the
// category. The two must agree byte for byte — the build checks that.

const D = window.RADAR;
const DAY_MS = 86_400_000;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function money(n) {
  if (n === null || n === undefined) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (abs >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (abs >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(n);
}

function pct(g) {
  if (g === null || g === undefined) return '<span class="flat">—</span>';
  const cls = g > 0 ? 'up' : g < 0 ? 'down' : 'flat';
  return `<span class="${cls}">${g > 0 ? '+' : ''}${g.toFixed(1)}%</span>`;
}

function ageDays(listedAt) {
  if (!listedAt) return null;
  const a = Date.parse(D.as_of + 'T00:00:00Z');
  const b = Date.parse(listedAt + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

function ageText(listedAt) {
  const a = ageDays(listedAt);
  if (a === null) return '—';
  if (a >= 365) return (a / 365).toFixed(1) + 'y';
  return a + 'd';
}

// --- farm steps: the same rules as lib/model.ts farmSteps() ---

function chainOf(row) { return row.h.length > 0 ? row.h[0] : 'its main chain'; }

function capitalFor(row) {
  if (row.t >= 5_000_000_000) return 250;
  if (row.t >= 1_000_000_000) return 150;
  if (row.t >= 100_000_000) return 100;
  return 50;
}

function holdDaysFor(age) {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function actionFor(row, capital, chain) {
  const c = (row.c || '').toLowerCase();
  const name = row.n;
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

function stepText(text, cost, time) {
  let s = `${text} Cost: ${cost}. Time: ${time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep a note of the wallet and the date.`;
  return s;
}

function farmSteps(row) {
  const chain = chainOf(row);
  const capital = capitalFor(row);
  const age = ageDays(row.l);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  return [
    stepText(`Open a fresh wallet for ${row.n} farming only, fund it with $${capital + 15}, and store its seed phrase offline.`, 'under $3 of gas for the first transfer', '5 minutes'),
    stepText(actionFor(row, capital, chain), `$${capital} of capital and about $${gas} of gas`, '15 minutes to set up'),
    stepText(`Do one qualifying action every week on ${row.n}, such as a deposit, a swap, a borrow or a vote.`, 'about $2 of gas a week', '10 minutes a week'),
    stepText(`Hold the position for at least ${hold} days so the activity shows in more than one snapshot.`, `the $${capital} stays locked in the position`, `${hold} days`),
    stepText(`Before withdrawing anything, open the rewards or points page linked from ${row.n}'s own site and claim only from that link.`, 'nothing to check; never pay a fee to claim', '10 minutes'),
    stepText(`Write the wallet address, the dates and every transaction hash in a farm log, so you can repeat or unwind the position.`, 'nothing but the log itself', '5 minutes'),
  ];
}

// --- board ---

const state = { q: '', cat: '', chain: '', scope: 'all', sort: 'value', sel: null };

function fillSelect(el, values) {
  const cur = el.value;
  el.innerHTML = `<option value="">All ${el.id === 'cat' ? 'categories' : 'chains'}</option>` +
    values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  if ([...el.options].some((o) => o.value === cur)) el.value = cur;
}

function filtered() {
  const q = state.q.trim().toLowerCase();
  let rows = D.rows.filter((row) => {
    if (state.scope === 'watchlist' && !row.w) return false;
    if (state.scope === 'early' && row.w) return false;
    if (state.cat && row.c !== state.cat) return false;
    if (state.chain && !row.h.includes(state.chain)) return false;
    if (q && !(row.n.toLowerCase().includes(q) || row.s.toLowerCase().includes(q))) return false;
    return true;
  });
  const by = {
    value: (a, b) => a.r - b.r,
    tvl: (a, b) => b.t - a.t,
    growth: (a, b) => (b.g ?? -1e9) - (a.g ?? -1e9),
    age: (a, b) => (ageDays(b.l) ?? -1) - (ageDays(a.l) ?? -1),
  }[state.sort];
  return rows.sort(by);
}

function render() {
  const rows = filtered();
  $('count').textContent = `Showing ${rows.length} of ${D.rows.length} protocols · ${D.watchlist_size} on the watchlist · snapshot ${D.as_of}`;
  $('rows').innerHTML = rows.map((row) => `<tr data-slug="${esc(row.s)}" class="${state.sel === row.s ? 'sel' : ''}">
    <td class="num">${row.r}</td>
    <td><strong>${esc(row.n)}</strong>${row.w ? '<span class="tag">WATCHLIST</span>' : ''}<br><span style="color:var(--faint);font-size:12px">${esc(row.s)}</span></td>
    <td>${esc(row.c || '—')}</td>
    <td>${row.h.map(esc).join(', ') || '—'}</td>
    <td class="num">${money(row.t)}</td>
    <td class="num">${pct(row.g)}</td>
    <td class="num">${ageText(row.l)}</td>
    <td class="num val">${money(row.v)}</td>
  </tr>`).join('');
  document.querySelectorAll('#rows tr').forEach((tr) => {
    tr.addEventListener('click', () => showDetail(tr.dataset.slug));
  });
}

function showDetail(slug) {
  const row = D.rows.find((r) => r.s === slug);
  if (!row) return;
  state.sel = slug;
  render();
  const age = ageDays(row.l);
  const steps = farmSteps(row);
  $('detailBody').innerHTML = `
    <h2>${esc(row.n)} <span style="color:var(--amber)">#${row.r}</span></h2>
    <p class="sub">${esc(row.c || 'Uncategorised')} · ${row.h.map(esc).join(', ') || 'no chain listed'} · ${row.w ? 'On the watchlist' : 'Early radar'} · records no token</p>
    <h3>Why it is worth ${money(row.v)}</h3>
    <dl class="modelbox">
      <div><dt>TVL</dt><dd>${money(row.t)}</dd></div>
      <div><dt>Peer multiple</dt><dd>${row.m.toFixed(2)}x</dd></div>
      <div><dt>7-day growth</dt><dd>${row.g === null ? '—' : (row.g > 0 ? '+' : '') + row.g.toFixed(1) + '%'}</dd></div>
      <div><dt>Growth multiplier</dt><dd>${row.gm.toFixed(2)}x</dd></div>
      <div><dt>Age without a token</dt><dd>${age === null ? 'unknown' : age + ' days'}</dd></div>
      <div><dt>Age multiplier</dt><dd>${row.am.toFixed(2)}x</dd></div>
    </dl>
    <p style="color:var(--muted)">Implied value = TVL × peer multiple × growth multiplier × age multiplier
    = ${money(row.t)} × ${row.m.toFixed(2)} × ${row.gm.toFixed(2)} × ${row.am.toFixed(2)} ≈ <b style="color:var(--amber)">${money(row.v)}</b>.
    The peer multiple is the median market-cap-to-TVL ratio of listed protocols in the ${esc(row.c || 'same')} category.</p>
    <h3>Farm plan — six steps</h3>
    <ol>${steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
  $('detail').hidden = false;
  $('detail').scrollIntoView({ block: 'nearest' });
}

function renderLive() {
  $('liveRows').innerHTML = D.live.map((p) => `<tr>
    <td><strong>${esc(p.name)}</strong><br><span style="color:var(--faint);font-size:12px">${esc(p.slug)}</span></td>
    <td>${esc(p.category || '—')}</td>
    <td class="num">${money(p.tvl_usd)}</td>
    <td class="num val">${money(p.mcap_usd)}</td>
    <td class="num">${pct(p.change_7d)}</td>
  </tr>`).join('');
}

function init() {
  $('stats').innerHTML = `
    <div><dt>Protocols scanned</dt><dd>${D.snapshot_size}<small> in snapshot</small></dd></div>
    <div><dt>Watchlist</dt><dd>${D.watchlist_size}</dd></div>
    <div><dt>Board rows</dt><dd>${D.board_size}</dd></div>
    <div><dt>Early finds</dt><dd>${D.early_size}</dd></div>
    <div><dt>Snapshot date</dt><dd>${D.as_of}</dd></div>
    <div><dt>Watchlist floor</dt><dd>${money(D.floor_usd)}</dd></div>`;
  fillSelect($('cat'), [...new Set(D.rows.map((r) => r.c).filter(Boolean))].sort());
  fillSelect($('chain'), [...new Set(D.rows.flatMap((r) => r.h))].sort());
  $('sourceLine').textContent = `Source: ${D.source}. The snapshot is sealed: every run reads the same bytes.`;
  $('overallMedian').textContent = D.overall_median.toFixed(2) + 'x';
  $('q').addEventListener('input', (e) => { state.q = e.target.value; render(); });
  $('cat').addEventListener('change', (e) => { state.cat = e.target.value; render(); });
  $('chain').addEventListener('change', (e) => { state.chain = e.target.value; render(); });
  $('scope').addEventListener('change', (e) => { state.scope = e.target.value; render(); });
  $('sort').addEventListener('change', (e) => { state.sort = e.target.value; render(); });
  document.querySelectorAll('#board thead th').forEach((th) => {
    th.addEventListener('click', () => {
      const map = { r: 'value', t: 'tvl', g: 'growth', a: 'age' };
      if (map[th.dataset.k]) { state.sort = map[th.dataset.k]; $('sort').value = state.sort; render(); }
    });
  });
  $('closeDetail').addEventListener('click', () => { $('detail').hidden = true; state.sel = null; render(); });
  renderLive();
  render();
  showDetail(D.rows[0].s);
}

init();

// Exposed so the build's own checks can prove the page's farm steps match
// board.json step for step. Not used by the page itself.
window.farmStepsForTest = farmSteps;
