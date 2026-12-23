/* Alumni network page: loading, the personal layer, rendering, import/export.
 *
 * Data flow:
 *   published  data/schools.json, fetched on load (the canonical dataset)
 *   layer      this browser's edits in localStorage: imported schools that
 *              differ from the published copy, plus weights and list setting
 *   hash       #list=50&w=20.20.20.20.20&sort=score, a shareable view that
 *              overrides the layer's weights and list setting (never data)
 * The page shows published + layer, with the hash applied on top.
 */
(function () {
  'use strict';
  const S = window.AlumniScore;
  const LAYER_KEY = 'alumni-network-layer-v1';
  const DATA_URL = 'data/schools.json'; // relative: works at / and under /alumni-network/
  const SORTS = ['score'].concat(S.PARTS, ['name']);
  const CUTOFFS = [0, 50, 100];
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const fmt = new Intl.NumberFormat('en-US');

  let published = null; // dataset as fetched
  let layer = { schools: [] }; // { schools: [], weights?: {}, list_cutoff?: n }
  let state = null; // published + layer + hash, what the page shows
  let sortBy = 'score';
  let query = '';

  function say(text, kind) {
    const m = $('msg');
    m.textContent = text;
    m.className = kind || '';
  }

  /* ---------- personal layer (localStorage) ---------- */
  function readLayer() {
    try {
      const raw = localStorage.getItem(LAYER_KEY);
      if (!raw) return { schools: [] };
      const l = JSON.parse(raw);
      const out = { schools: [] };
      if (Array.isArray(l?.schools)) {
        // A malformed record saved by an older version must not break every load.
        out.schools = l.schools.filter((school) => !validateImport({ schema_version: 1, schools: [school] }).length);
      }
      if (l && validWeights(l.weights)) out.weights = l.weights;
      if (l && CUTOFFS.includes(l.list_cutoff)) out.list_cutoff = l.list_cutoff;
      return out;
    } catch (e) {
      return { schools: [] };
    }
  }

  function layerIsEmpty() {
    return !layer.schools.length && !layer.weights && layer.list_cutoff === undefined;
  }

  function saveLayer() {
    // Keep only what differs from the published data.
    if (layer.weights && same(layer.weights, published.method.weights)) delete layer.weights;
    if (layer.list_cutoff === published.method.list_cutoff) delete layer.list_cutoff;
    try {
      if (layerIsEmpty()) localStorage.removeItem(LAYER_KEY);
      else localStorage.setItem(LAYER_KEY, JSON.stringify(layer));
    } catch (e) { /* storage unavailable: changes last until the page closes */ }
  }

  function validWeights(w) {
    return !!w && typeof w === 'object' && S.PARTS.every((p) => Number.isInteger(w[p]) && w[p] >= 0 && w[p] <= 40);
  }

  /* ---------- shareable hash ---------- */
  function readHash() {
    const h = new URLSearchParams(location.hash.replace(/^#/, ''));
    const out = {};
    const list = Number(h.get('list'));
    if (h.has('list') && CUTOFFS.includes(list)) out.list_cutoff = list;
    const w = (h.get('w') || '').split('.').map(Number);
    if (w.length === S.PARTS.length && w.every((x) => Number.isInteger(x) && x >= 0 && x <= 40)) {
      out.weights = {};
      S.PARTS.forEach((p, i) => { out.weights[p] = w[i]; });
    }
    if (SORTS.includes(h.get('sort'))) out.sort = h.get('sort');
    return out;
  }

  function writeHash() {
    const m = state.method;
    const h = new URLSearchParams();
    h.set('list', String(m.list_cutoff));
    h.set('w', S.PARTS.map((p) => m.weights[p]).join('.'));
    if (sortBy !== 'score') h.set('sort', sortBy);
    history.replaceState(null, '', `#${h}`);
  }

  /* ---------- building the shown state ---------- */
  function buildState() {
    const out = clone(published);
    const byId = new Map(out.schools.map((s) => [s.id, s]));
    layer.schools.forEach((s) => byId.set(s.id, clone(s)));
    out.schools = Array.from(byId.values());
    if (layer.weights) out.method.weights = clone(layer.weights);
    if (layer.list_cutoff !== undefined) out.method.list_cutoff = layer.list_cutoff;
    const h = readHash();
    if (h.weights) out.method.weights = h.weights;
    if (h.list_cutoff !== undefined) out.method.list_cutoff = h.list_cutoff;
    sortBy = h.sort || 'score';
    state = out;
  }

  /* ---------- weights ---------- */
  function buildWeights() {
    const box = $('weights');
    box.replaceChildren();
    S.PARTS.forEach((p) => {
      const lab = el('label');
      const name = el('span', null, S.LABELS[p]);
      const input = document.createElement('input');
      input.type = 'range'; input.min = '0'; input.max = '40'; input.step = '1';
      input.value = state.method.weights[p];
      input.setAttribute('aria-label', `${S.LABELS[p]} weight`);
      const out = el('output', null, String(state.method.weights[p]));
      input.addEventListener('input', () => {
        state.method.weights[p] = +input.value;
        out.textContent = input.value;
        // Save the visitor's own weights (what they already saved, else the
        // published ones) with the moved weight changed. state.method.weights
        // may hold weights from a shared link, which must not become personal
        // settings. The unmoved weights are a snapshot of those, so a later
        // change to the published weights does not reach this visitor.
        layer.weights = Object.assign(clone(layer.weights || published.method.weights), { [p]: +input.value });
        saveLayer();
        writeHash();
        render();
      });
      lab.append(name, input, out);
      box.append(lab);
    });
  }

  /* ---------- rendering ---------- */
  function safeUrl(u) {
    try { const x = new URL(u); return x.protocol === 'https:' ? x.href : null; } catch (e) { return null; }
  }

  function factRow(label, m, status, display) {
    const f = el('div', 'fact');
    const k = el('div', 'k', label);
    if (status !== 'current') k.append(el('span', `chip ${status}`, { stale: 'not current', undated: 'no year', missing: 'none found' }[status]));
    const v = el('div', null, display);
    f.append(k, v);
    if (m && (m.source || m.year_label)) {
      const src = el('div', 'src');
      const text = [m.year_label, m.source, m.covers ? `covers ${m.covers}` : null].filter(Boolean).join(' · ');
      const href = m.url && safeUrl(m.url);
      if (href) {
        const a = el('a', null, text);
        a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
        src.append(a);
      } else {
        src.textContent = text;
      }
      f.append(src);
    }
    return f;
  }

  function card(row, outside) {
    const s = row.school;
    const r = row.result;
    const w = state.method.weights;
    const c = el('article', 'card' + (outside ? ' outside' : ''));
    c.id = `school-${s.id}`;

    const head = el('div', 'head');
    head.append(el('span', 'rank', row.rank ? `#${row.rank}` : '—'));
    head.append(el('span', 'name', s.name));
    if (r.ranked) head.append(el('span', 'score', Math.round(r.score)));
    else head.append(el('span', 'score na', 'Not ranked'));
    c.append(head);

    const tags = el('div', 'tags');
    if (s.control) tags.append(el('span', 'tag', s.control === 'public' ? 'Public' : 'Private'));
    if (s.kind === 'liberal arts college') tags.append(el('span', 'tag', 'Liberal arts'));
    const rk = s.rankings || {};
    tags.append(el('span', 'tag', `U.S. News ${rk.usnews_2027 ? '#' + rk.usnews_2027 : '—'}`));
    tags.append(el('span', 'tag', `Forbes ${rk.forbes_2027 ? '#' + rk.forbes_2027 : '—'}`));
    if (outside) tags.append(el('span', 'tag warn', 'Outside the selected list; shown for reference'));
    if (s.confidence) tags.append(el('span', 'tag' + (s.confidence === 'low' ? ' bad' : ''), `${s.confidence[0].toUpperCase()}${s.confidence.slice(1)} confidence`));
    tags.append(el('span', 'tag', `Scored on ${r.partsScored} of 5 parts`));
    c.append(tags);

    const bar = el('div', 'bar' + (r.ranked ? '' : ' provisional'));
    const fill = el('span');
    fill.style.width = `${r.score === null ? 0 : Math.max(0, Math.min(100, r.score))}%`;
    bar.append(fill);
    c.append(bar);

    const parts = el('div', 'parts');
    S.PARTS.forEach((p) => {
      const d = el('div', 'part');
      d.append(el('span', null, S.LABELS[p]));
      const v = r.points[p];
      d.append(el('span', 'v' + (v === null ? ' na' : ''), v === null ? 'not scored' : `${v.toFixed(1)} / ${w[p]}`));
      parts.append(d);
    });
    c.append(parts);

    if (r.notes.length || !r.ranked) {
      const ul = el('ul', 'notes');
      if (!r.ranked) ul.append(el('li', null, `Not ranked: needs current figures for at least ${state.method.min_current_quant_metrics} of size, clubs and giving${r.score !== null ? `. Provisional score from the parts available: ${Math.round(r.score)}` : ''}`));
      r.notes.forEach((n) => ul.append(el('li', null, n)));
      c.append(ul);
    }

    const ev = el('details', 'evidence');
    ev.append(el('summary', null, 'Evidence and sources'));
    const facts = el('div', 'facts');
    const M = s.metrics || {};
    const st = r.status;
    facts.append(factRow('Living alumni', M.living_alumni, st.living_alumni, M.living_alumni && M.living_alumni.value != null ? fmt.format(M.living_alumni.value) : 'No published figure found'));
    let clubsText = M.clubs && M.clubs.value != null ? fmt.format(M.clubs.value) : 'No published figure found';
    if (r.clubsPer1k !== null) clubsText += ` (${r.clubsPer1k.toFixed(2)} per 1,000 alumni)`;
    facts.append(factRow('Regional clubs or chapters', M.clubs, st.clubs, clubsText));
    facts.append(factRow('Alumni who gave in a year', M.giving_rate_pct, st.giving_rate_pct, M.giving_rate_pct && M.giving_rate_pct.value != null ? `${M.giving_rate_pct.value}%` : 'No published figure found'));
    ev.append(facts);
    const R = s.ratings || {};
    [['Career help', R.career], ['Engagement', R.engagement]].forEach(([label, x]) => {
      if (!x) return;
      const p = el('p', 'rating');
      p.append(el('b', null, `${label}: ${x.value} of ${x.max || 5}. `), document.createTextNode(x.evidence || ''));
      ev.append(p);
    });
    (s.stories || []).forEach((story) => {
      const p = el('p', 'rating');
      p.append(el('b', null, 'Story: '), document.createTextNode(story.text || ''));
      const href = story.url && safeUrl(story.url);
      if (href) {
        p.append(document.createTextNode(' '));
        const a = el('a', null, story.source || 'source');
        a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
        p.append(a);
      }
      ev.append(p);
    });
    if (s.researched_at) ev.append(el('p', 'muted', `Researched ${s.researched_at}${s.researched_by ? ' by ' + s.researched_by : ''}`));
    c.append(ev);
    return c;
  }

  /* Display order. Score keeps rankAll's order (ranked by score, then unranked
     by name). A part sorts by that part's 0-1 fraction, unscored parts last. */
  function sortRows(rows) {
    if (sortBy === 'score') return rows;
    const byName = (a, b) => a.school.name.localeCompare(b.school.name);
    if (sortBy === 'name') return rows.slice().sort(byName);
    return rows.slice().sort((a, b) => {
      const x = a.result.frac[sortBy];
      const y = b.result.frac[sortBy];
      if (x === null && y === null) return byName(a, b);
      if (x === null) return 1;
      if (y === null) return -1;
      return y - x || byName(a, b);
    });
  }

  function matches(school) {
    if (!query) return true;
    const q = query.toLowerCase();
    return [school.name, school.short_name].some((t) => typeof t === 'string' && t.toLowerCase().includes(q));
  }

  function render() {
    const cutoff = +state.method.list_cutoff || 0;
    $('cutoff').value = String(cutoff);
    $('sort').value = sortBy;
    $('windowYear').textContent = state.method.data_window_start_year;
    $('minQuant').textContent = state.method.min_current_quant_metrics;

    const rows = S.rankAll(state);
    const inside = rows.filter((x) => S.inList(x.school, cutoff));
    const outside = rows.filter((x) => !S.inList(x.school, cutoff));
    // Rank numbers apply within the selected list.
    let n = 0;
    inside.forEach((x) => { x.rank = x.result.ranked ? ++n : null; });
    outside.forEach((x) => { x.rank = null; });

    const shownInside = sortRows(inside.filter((x) => matches(x.school)));
    const shownOutside = sortRows(outside.filter((x) => matches(x.school)));
    const list = $('list');
    list.replaceChildren();
    shownInside.forEach((x) => list.append(card(x, false)));
    if (shownOutside.length) {
      list.append(el('p', 'divider', `${shownOutside.length} researched school${shownOutside.length === 1 ? ' is' : 's are'} outside this list and not ranked here:`));
      shownOutside.forEach((x) => list.append(card(x, true)));
    }
    if (!shownInside.length && !shownOutside.length) list.append(el('p', 'empty', query ? `No school matches "${query}".` : 'No schools in the data yet.'));

    const ranked = inside.filter((x) => x.result.ranked);
    const unranked = inside.length - ranked.length;
    const sum = $('summary');
    if (ranked.length) {
      sum.textContent = `${ranked[0].school.short_name || ranked[0].school.name} leads ${ranked.length} ranked school${ranked.length === 1 ? '' : 's'} with ${Math.round(ranked[0].result.score)} out of 100` +
        (unranked ? `; ${unranked} more ${unranked === 1 ? 'has' : 'have'} too little current data to rank.` : '.');
    } else {
      sum.textContent = 'No school in this list has enough current data to rank yet.';
    }
    const saved = !layerIsEmpty();
    $('datainfo').textContent = `${state.schools.length} schools researched · data updated ${published.updated_at || 'unknown'}` +
      (saved ? ' · showing your saved changes' : ' · showing the published data');
    $('layerNote').hidden = !saved;
  }

  function refresh() {
    buildState();
    buildWeights();
    render();
  }

  /* ---------- import / export ---------- */
  // The MVP checks scores and IDs. Also check fields used by the cards before
  // accepting anything into storage, including records from previous versions.
  function validateImport(obj) {
    if (!Array.isArray(obj?.schools)) return ['Expected a list of schools.'];
    const record = (v) => v && typeof v === 'object' && !Array.isArray(v);
    const fields = (v, keys) => keys.every((key) => v[key] == null || typeof v[key] === 'string');
    for (const [i, school] of obj.schools.entries()) {
      const invalid = [`School ${i + 1} has invalid details.`];
      if (!record(school) || !fields(school, ['short_name', 'researched_by', 'researched_at']) ||
          (school.confidence != null && !['high', 'medium', 'low'].includes(school.confidence))) return invalid;
      if (school.stories !== undefined && (!Array.isArray(school.stories) ||
          !school.stories.every((story) => record(story) && typeof story.text === 'string' &&
            fields(story, ['source', 'url'])))) return invalid;
      for (const [group, values] of Object.entries({ metrics: school.metrics, ratings: school.ratings })) {
        if (values === undefined) continue;
        if (!record(values) || !Object.values(values).every((item) => record(item) &&
          (group === 'metrics' ? fields(item, ['source', 'year_label', 'covers', 'url', 'status_override']) :
            fields(item, ['evidence']) && (item.max === undefined || item.max === 5)))) return invalid;
      }
      if (school.rankings !== undefined && (!record(school.rankings) ||
          !Object.values(school.rankings).every((rank) => rank === null || Number.isInteger(rank)))) return invalid;
    }
    if (obj.method !== undefined) {
      const m = obj.method;
      const base = published.method;
      if (!validWeights(m?.weights) || !CUTOFFS.includes(m.list_cutoff) ||
          m.data_window_start_year !== base.data_window_start_year ||
          m.min_current_quant_metrics !== base.min_current_quant_metrics ||
          !Object.keys(base.scales).every((key) => m.scales?.[key] === base.scales[key])) {
        return ['The exported scoring settings are incompatible with this version.'];
      }
    }
    return S.validate(obj);
  }

  function importText(text, sourceName) {
    let obj;
    try { obj = JSON.parse(text); } catch (e) { say(`${sourceName} is not valid JSON.`, 'err'); return; }
    const errors = validateImport(obj);
    if (errors.length) { say(`Not imported. ${errors.slice(0, 3).join(' ')}${errors.length > 3 ? ` (${errors.length - 3} more problems)` : ''}`, 'err'); return; }
    // School-only batches leave the current view untouched.
    const pub = new Map(published.schools.map((s) => [s.id, s]));
    const mine = new Map(layer.schools.map((s) => [s.id, s]));
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    obj.schools.forEach((s) => {
      const current = mine.get(s.id) || pub.get(s.id);
      if (current && same(current, s)) { unchanged += 1; return; }
      if (current) updated += 1; else added += 1;
      if (pub.has(s.id) && same(pub.get(s.id), s)) mine.delete(s.id);
      else mine.set(s.id, s);
    });
    layer.schools = Array.from(mine.values());
    if (obj.method) {
      layer.weights = obj.method.weights;
      layer.list_cutoff = obj.method.list_cutoff;
      // Replace any incoming shared view before rebuilding from storage.
      history.replaceState(null, '', location.pathname + location.search);
    }
    saveLayer();
    refresh();
    say(`Imported ${sourceName}: ${added} added, ${updated} updated, ${unchanged} unchanged.`, 'ok');
  }

  function exportText() { return JSON.stringify(state, null, 2); }

  function resetAll(message) {
    layer = { schools: [] };
    try { localStorage.removeItem(LAYER_KEY); } catch (e) { /* ignore */ }
    history.replaceState(null, '', location.pathname + location.search);
    query = '';
    $('search').value = '';
    refresh();
    say(message, 'ok');
  }

  function wire() {
    $('importFile').addEventListener('change', (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => importText(String(reader.result), file.name);
      reader.onerror = () => say('Could not read that file.', 'err');
      reader.readAsText(file);
      ev.target.value = '';
    });
    $('pasteToggle').addEventListener('click', () => { $('pasteBox').hidden = !$('pasteBox').hidden; });
    $('pasteImport').addEventListener('click', () => importText($('pasteArea').value, 'pasted JSON'));

    $('exportBtn').addEventListener('click', () => {
      try {
        const blob = new Blob([exportText()], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `alumni-network-data-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        say('Exported. If no download started, use Copy JSON.', 'ok');
      } catch (e) {
        say('Download is blocked here. Use Copy JSON instead.', 'err');
      }
    });
    $('copyBtn').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(exportText()); say('JSON copied to the clipboard.', 'ok'); }
      catch (e) {
        $('pasteBox').hidden = false;
        $('pasteArea').value = exportText();
        $('pasteArea').select();
        say('Clipboard is blocked here; the JSON is in the box below to copy by hand.', 'err');
      }
    });
    $('shareBtn').addEventListener('click', async () => {
      writeHash();
      try { await navigator.clipboard.writeText(location.href); say('Link copied. It carries the list setting, weights and sort, not your imported data.', 'ok'); }
      catch (e) { say(`Copy this link: ${location.href}`, 'ok'); }
    });
    $('resetBtn').addEventListener('click', () => resetAll('Reset to the published data.'));
    $('layerReset').addEventListener('click', () => resetAll('Reset to the published data.'));
    $('cutoff').addEventListener('change', () => {
      state.method.list_cutoff = +$('cutoff').value;
      layer.list_cutoff = state.method.list_cutoff;
      saveLayer();
      writeHash();
      render();
    });
    $('sort').addEventListener('change', () => {
      sortBy = $('sort').value;
      writeHash();
      render();
    });
    $('search').addEventListener('input', () => {
      query = $('search').value.trim();
      render();
    });
    window.addEventListener('hashchange', refresh);
  }

  async function start() {
    try {
      const res = await fetch(DATA_URL, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const errors = S.validate(data);
      if (errors.length) throw new Error(errors[0]);
      published = data;
    } catch (e) {
      $('summary').textContent = 'Could not load the published data. Try reloading the page.';
      say(`Load failed: ${e.message}`, 'err');
      return;
    }
    layer = readLayer();
    wire();
    refresh();
  }

  start();
})();
