/* Minimal in-memory fake of the Supabase query builder, just enough surface
   to exercise lib/functions.js end-to-end without a real database. */
function makeFakeDb(tables) {
  function table(name) {
    let rows = tables[name];
    let filters = [];
    let selectCols = "*";
    let joinBorrowers = false, joinLoans = false;
    let mode = "select";
    let payload = null;
    let countMode = null;
    let limitN = null;
    let rangeFrom = null, rangeTo = null;
    let orderBy = null;

    function apply(rowsIn) {
      let out = rowsIn;
      for (const f of filters) {
        if (f.op === "eq") out = out.filter(r => r[f.col] === f.val);
        if (f.op === "ilike") out = out.filter(r => (r[f.col]||"").toLowerCase() === String(f.val).toLowerCase());
        if (f.op === "in") out = out.filter(r => f.val.includes(r[f.col]));
        if (f.op === "gte") out = out.filter(r => r[f.col] >= f.val);
        if (f.op === "lt") out = out.filter(r => r[f.col] != null && r[f.col] < f.val);
        if (f.op === "is") out = out.filter(r => (r[f.col] == null) === (f.val === null));
      }
      return out;
    }
    function hydrate(r) {
      const o = { ...r };
      if (joinBorrowers && name === "loans") o.borrowers = tables.borrowers.find(b => b.id === r.borrower_id) || null;
      if (joinLoans && name === "borrowers") o.loans = tables.loans.filter(l => l.borrower_id === r.id);
      return o;
    }

    // Rows that lack the column (or tie) keep their insertion order, so tests that never set it are unaffected.
    function sortRows(list, o) {
      return list.map((r, i) => [r, i]).sort((a, b) => {
        const x = a[0][o.col], y = b[0][o.col];
        if (x === undefined || y === undefined || x === y) return a[1] - b[1];
        return (x < y ? -1 : 1) * (o.asc ? 1 : -1);
      }).map((p) => p[0]);
    }

    const api = {
      select(cols, opts) {
        selectCols = cols;
        if (opts && opts.count === "exact") countMode = true;
        if (typeof cols === "string" && cols.includes("borrowers(")) joinBorrowers = true;
        if (typeof cols === "string" && cols.includes("loans(")) joinLoans = true;
        return api;
      },
      eq(col, val) { filters.push({ op: "eq", col, val }); return api; },
      ilike(col, val) { filters.push({ op: "ilike", col, val }); return api; },
      in(col, val) { filters.push({ op: "in", col, val }); return api; },
      gte(col, val) { filters.push({ op: "gte", col, val }); return api; },
      lt(col, val) { filters.push({ op: "lt", col, val }); return api; },
      is(col, val) { filters.push({ op: "is", col, val }); return api; },
      order(col, opts) { orderBy = { col, asc: !(opts && opts.ascending === false) }; return api; },
      limit(n) { limitN = n; return api; },
      range(a, b) { rangeFrom = a; rangeTo = b; return api; },
      insert(obj) { mode = "insert"; payload = obj; return api; },
      update(obj) { mode = "update"; payload = obj; return api; },
      delete() { mode = "delete"; return api; },
      upsert(objs) { mode = "upsert"; payload = objs; return api; },
      maybeSingle() {
        const out = apply(rows).map(hydrate);
        return Promise.resolve({ data: out[0] || null, error: null });
      },
      single() {
        if (mode === "insert") {
          // the partial unique index on notification_log(dedupe_key) where status in (pending, sent)
          if (name === "notification_log" && payload.dedupe_key && rows.some((r) => r.dedupe_key === payload.dedupe_key && (r.status === "pending" || r.status === "sent")))
            return Promise.resolve({ data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "notification_log_dedupe"' } });
          const id = (rows.reduce((m, r) => Math.max(m, r.id || 0), 0)) + 1;
          const row = { id, ...(name === "payments" ? { created_at: new Date().toISOString(), status: "active" } : {}), ...(name === "audit_log" ? { at: new Date().toISOString() } : {}), ...(name === "cash_entries" ? { created_at: new Date().toISOString(), status: "active" } : {}), ...(name === "notification_log" ? { at: new Date().toISOString() } : {}), ...payload };
          rows.push(row);
          return Promise.resolve({ data: hydrate(row), error: null });
        }
        const out = apply(rows).map(hydrate);
        return Promise.resolve({ data: out[0] || null, error: null });
      },
      then(resolve) {
        // terminal await point for plain selects/updates/deletes/inserts without .single()/.maybeSingle()
        if (mode === "insert") {
          const items = Array.isArray(payload) ? payload : [payload];
          const inserted = items.map((p) => {
            const id = (rows.reduce((m, r) => Math.max(m, r.id || 0), 0)) + 1;
            const row = { id, ...(name === "email_log" ? { created_at: new Date().toISOString() } : {}), ...(name === "payments" ? { created_at: new Date().toISOString(), status: "active" } : {}), ...(name === "audit_log" ? { at: new Date().toISOString() } : {}), ...(name === "cash_entries" ? { created_at: new Date().toISOString(), status: "active" } : {}), ...(name === "notification_log" ? { at: new Date().toISOString() } : {}), ...(name === "profile_requests" ? { created_at: new Date(Date.now() + id).toISOString() } : {}), ...p };
            rows.push(row);
            return row;
          });
          return resolve({ data: inserted, error: null });
        }
        if (mode === "update") {
          const targets = apply(rows);
          targets.forEach(r => Object.assign(r, payload));
          return resolve({ data: targets, error: null, count: targets.length });
        }
        if (mode === "delete") {
          const targets = apply(rows);
          tables[name] = rows.filter(r => !targets.includes(r));
          return resolve({ data: targets, error: null });
        }
        if (mode === "upsert") {
          for (const p of payload) {
            const existing = rows.find(r => (p.key !== undefined ? r.key === p.key : r.email === p.email));
            if (existing) Object.assign(existing, p);
            else rows.push({ id: rows.length + 1, ...p });
          }
          return resolve({ data: payload, error: null });
        }
        let out = apply(rows).map(hydrate);
        if (orderBy) out = sortRows(out, orderBy);
        if (limitN != null) out = out.slice(0, limitN);
        if (rangeFrom != null) out = out.slice(rangeFrom, rangeTo + 1);
        if (tables.__maxRows && rangeFrom == null) out = out.slice(0, tables.__maxRows);   // like Supabase's 1000-row cap
        return resolve({ data: out, error: null, count: countMode ? out.length : undefined });
      },
    };
    return api;
  }
  return { from: table };
}
module.exports = { makeFakeDb };
