/* Alumni network scoring. Shared by the page and the Node tests. */
(function (root) {
  'use strict';

  const PARTS = ['size', 'clubs', 'giving', 'career', 'engagement'];
  const QUANT = ['size', 'clubs', 'giving'];
  const LABELS = {
    size: 'Network size',
    clubs: 'Clubs per 1,000 alumni',
    giving: 'Alumni giving',
    career: 'Career help',
    engagement: 'Engagement',
  };
  const METRIC_LABELS = {
    living_alumni: 'Living alumni',
    clubs: 'Regional clubs',
    giving_rate_pct: 'Giving rate',
  };

  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const isNum = (v) => typeof v === 'number' && isFinite(v);

  function metricStatus(m, windowStart) {
    if (!m || !isNum(m.value)) return 'missing';
    if (m.status_override) return m.status_override;
    if (!isNum(m.year)) return 'undated';
    return m.year >= windowStart ? 'current' : 'stale';
  }
  const usable = (status) => status === 'current' || status === 'undated';

  function scoreSchool(school, method) {
    const w = method.weights;
    const sc = method.scales;
    const ws = method.data_window_start_year;
    const M = school.metrics || {};
    const R = school.ratings || {};
    const status = {
      living_alumni: metricStatus(M.living_alumni, ws),
      clubs: metricStatus(M.clubs, ws),
      giving_rate_pct: metricStatus(M.giving_rate_pct, ws),
    };

    const frac = {};
    frac.size = usable(status.living_alumni)
      ? clamp01((Math.log(M.living_alumni.value) - Math.log(sc.size_min)) / (Math.log(sc.size_max) - Math.log(sc.size_min)))
      : null;

    let clubsPer1k = null;
    if (usable(status.clubs) && usable(status.living_alumni) && M.living_alumni.value > 0) {
      clubsPer1k = M.clubs.value / (M.living_alumni.value / 1000);
      frac.clubs = Math.sqrt(Math.min(clubsPer1k, sc.clubs_per_1k_full) / sc.clubs_per_1k_full);
    } else {
      frac.clubs = null;
    }

    frac.giving = usable(status.giving_rate_pct)
      ? Math.min(M.giving_rate_pct.value, sc.giving_full_pct) / sc.giving_full_pct
      : null;

    frac.career = R.career && isNum(R.career.value) ? clamp01(R.career.value / (R.career.max || 5)) : null;
    frac.engagement = R.engagement && isNum(R.engagement.value) ? clamp01(R.engagement.value / (R.engagement.max || 5)) : null;

    const points = {};
    let got = 0;
    let possible = 0;
    PARTS.forEach((p) => {
      const weight = Math.max(0, +w[p] || 0);
      if (frac[p] === null) {
        points[p] = null;
        return;
      }
      points[p] = frac[p] * weight;
      got += points[p];
      possible += weight;
    });

    const score = possible > 0 ? (got / possible) * 100 : null;
    const quantScored = QUANT.filter((p) => frac[p] !== null).length;
    const ranked = score !== null && quantScored >= method.min_current_quant_metrics;

    const notes = [];
    Object.keys(status).forEach((k) => {
      const m = M[k] || {};
      const label = METRIC_LABELS[k];
      if (status[k] === 'missing') notes.push(`${label}: no published figure found`);
      else if (status[k] === 'stale') notes.push(`${label}: no current figure${isNum(m.year) ? ` (latest is ${m.year})` : ' (latest is older and undated)'}, so it is not scored`);
      else if (status[k] === 'undated') notes.push(`${label}: source gives no year; counted as current`);
    });
    if (status.clubs !== 'missing' && usable(status.clubs) && !usable(status.living_alumni)) {
      notes.push('Clubs per 1,000 alumni needs a current alumni count');
    }

    return {
      id: school.id,
      score,
      ranked,
      points,
      frac,
      status,
      clubsPer1k,
      partsScored: PARTS.filter((p) => frac[p] !== null).length,
      quantScored,
      notes,
    };
  }

  function inList(school, cutoff) {
    if (!cutoff) return true;
    const r = school.rankings || {};
    return (isNum(r.usnews_2027) && r.usnews_2027 <= cutoff) || (isNum(r.forbes_2027) && r.forbes_2027 <= cutoff);
  }

  function rankAll(data) {
    const rows = data.schools.map((s) => ({ school: s, result: scoreSchool(s, data.method) }));
    const ranked = rows.filter((r) => r.result.ranked).sort((a, b) => b.result.score - a.result.score);
    const unranked = rows.filter((r) => !r.result.ranked).sort((a, b) => a.school.name.localeCompare(b.school.name));
    ranked.forEach((r, i) => { r.rank = i + 1; });
    unranked.forEach((r) => { r.rank = null; });
    return ranked.concat(unranked);
  }

  function validate(obj) {
    const errors = [];
    if (!obj || typeof obj !== 'object') return ['The file is not a JSON object.'];
    if (obj.schema_version !== 1) errors.push('schema_version must be 1.');
    if (!Array.isArray(obj.schools)) {
      errors.push('"schools" must be a list.');
      return errors;
    }
    const seen = new Set();
    obj.schools.forEach((s, i) => {
      const where = `School ${i + 1}`;
      if (!s || typeof s !== 'object') { errors.push(`${where} is not an object.`); return; }
      if (typeof s.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(s.id)) errors.push(`${where}: id must be lowercase letters, digits and dashes.`);
      else if (seen.has(s.id)) errors.push(`${where}: id "${s.id}" appears twice.`);
      else seen.add(s.id);
      if (typeof s.name !== 'string' || !s.name) errors.push(`${where}: name is required.`);
      ['living_alumni', 'clubs', 'giving_rate_pct'].forEach((k) => {
        const m = s.metrics && s.metrics[k];
        if (m && m.value !== null && m.value !== undefined && !isNum(m.value)) errors.push(`${where}: ${k}.value must be a number or null.`);
        if (m && m.year !== null && m.year !== undefined && !isNum(m.year)) errors.push(`${where}: ${k}.year must be a number or null.`);
      });
      ['career', 'engagement'].forEach((k) => {
        const r = s.ratings && s.ratings[k];
        if (r && r.value !== null && r.value !== undefined && !(isNum(r.value) && r.value >= 0 && r.value <= (r.max || 5))) errors.push(`${where}: ${k} rating must be between 0 and ${r.max || 5}.`);
      });
    });
    return errors;
  }

  /* Merge incoming schools into base by id. Incoming method is ignored unless replaceMethod. */
  function merge(base, incoming, replaceMethod) {
    const byId = new Map(base.schools.map((s) => [s.id, s]));
    let added = 0;
    let updated = 0;
    incoming.schools.forEach((s) => {
      if (byId.has(s.id)) updated += 1; else added += 1;
      byId.set(s.id, s);
    });
    const out = {
      ...base,
      method: replaceMethod && incoming.method ? incoming.method : base.method,
      schools: Array.from(byId.values()),
      updated_at: new Date().toISOString().slice(0, 10),
    };
    return { data: out, added, updated };
  }

  const api = { PARTS, QUANT, LABELS, METRIC_LABELS, metricStatus, scoreSchool, inList, rankAll, validate, merge };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AlumniScore = api;
})(typeof window !== 'undefined' ? window : globalThis);
