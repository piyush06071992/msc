// shift-combine.js — one room used by two exam shifts at the same time (e.g. 9–10 inside 9–12).
// Seating is saved per shift ("ROOM [9:00 - 10:00]-R1-S01", "ROOM [9:00 - 12:00]-R1-S02"); nothing here writes:
// it only reads those saved seats together, for the combined view, prints, attendance and duties.
// Shifts are combined when their times overlap (9-10 inside 9-12, or 8:15-9:20 with 8:50-12:00): for that time both
// groups sit in the room together. Shifts that only touch (9-10 and 10-11) stay apart.
//   MinervaShifts.groups(['9:00 AM - 10:00 AM', '9:00 AM - 12:00 PM', '2:00 PM - 5:00 PM'])
//     -> [{ key: 'COMBO:9:00 AM - 12:00 PM|9:00 AM - 10:00 AM', outer: '9:00 AM - 12:00 PM', members: [...], label }]
//     shifts whose times overlap are combined; outer = the longest one, span = from the first start to the last end
//   MinervaShifts.roomSeats(allocations, 'ROOM 101', ['9:00 AM - 10:00 AM', '9:00 AM - 12:00 PM'])
//     -> { seats: [{ seat: 'R1-S01', row: 1, n: 1, seatId, tag, shift, stu }], clashes: [{ seat, list: [...] }] }
(function (g) {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toUpperCase();
    const tagOf = (shift) => String(shift || '').replace(/ AM| PM/gi, '').trim();

    // "9:00 AM" / "09:00" / "2:30 PM" -> minutes; no AM/PM (a seat tag): hours 1–6 are afternoon
    function toMins(t) {
        const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
        if (!m) return null;
        let h = +m[1]; const min = +m[2], ap = (m[3] || '').toUpperCase();
        if (ap === 'PM' && h !== 12) h += 12;
        else if (ap === 'AM' && h === 12) h = 0;
        else if (!ap && h >= 1 && h <= 6) h += 12;
        return h * 60 + min;
    }
    function parse(shift) {
        const p = String(shift || '').split(/\s+-\s+/);
        if (p.length !== 2) return null;
        const s = toMins(p[0]), e = toMins(p[1]);
        return s == null || e == null || e <= s ? null : { s, e };
    }
    const overlap = (a, b) => a.s < b.e && b.s < a.e;      // they share some time (touching ends do not count)
    // minutes -> "08:15 AM"
    function fmt(m) { let h = Math.floor(m / 60) % 24; const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return `${String(h).padStart(2, '0')}:${String(m % 60).padStart(2, '0')} ${ap}`; }

    function short(shift) { return tagOf(shift).replace(/:00\b/g, '').replace(/\b0(\d)/g, '$1').replace(/\s+-\s+/, '–'); }

    function groups(shifts) {
        const list = [...new Set((shifts || []).filter(Boolean))].map(x => ({ x, t: parse(x) })).filter(o => o.t);
        const parent = new Map(list.map(o => [o.x, o.x]));
        const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
        for (const a of list) for (const b of list) {
            if (a.x !== b.x && overlap(a.t, b.t) && find(a.x) !== find(b.x)) parent.set(find(a.x), find(b.x));
        }
        const by = new Map();
        list.forEach(o => { const r = find(o.x); if (!by.has(r)) by.set(r, []); by.get(r).push(o); });
        const out = [];
        by.forEach(ms => {
            if (ms.length < 2) return;
            ms.sort((a, b) => a.t.s - b.t.s || (b.t.e - b.t.s) - (a.t.e - a.t.s));
            const s = Math.min(...ms.map(m => m.t.s)), e = Math.max(...ms.map(m => m.t.e));
            // outer = the longest shift (its chart and room timing are used); ties: the earlier one
            const outer = ms.slice().sort((a, b) => (b.t.e - b.t.s) - (a.t.e - a.t.s) || a.t.s - b.t.s)[0].x;
            const members = [outer, ...ms.map(m => m.x).filter(x => x !== outer)];
            const span = `${fmt(s)} - ${fmt(e)}`;
            out.push({ key: 'COMBO:' + members.join('|'), outer, members, start: s, end: e, span,
                label: `🔗 Combined ${span} (${byTime(members).map(short).join(' + ')})` });
        });
        return out.sort((a, b) => a.start - b.start);
    }
    // shifts in time order (for labels people read: "8:15–9:20 + 8:50–12")
    function byTime(list) { return (list || []).slice().sort((a, b) => ((parse(a) || {}).s || 0) - ((parse(b) || {}).s || 0) || ((parse(a) || {}).e || 0) - ((parse(b) || {}).e || 0)); }
    const isCombo = (v) => String(v || '').startsWith('COMBO:');
    const membersOf = (v) => Array.isArray(v) ? v.filter(Boolean) : isCombo(v) ? String(v).slice(6).split('|').filter(Boolean) : (v ? [v] : []);

    // the group a single shift belongs to (null when it is alone)
    function groupOf(shift, shifts) { return groups(shifts).find(gr => gr.members.includes(shift)) || null; }

    // seat id "ROOM [9:00 - 10:00]-R1-S01" -> { room: 'ROOM', tag: '9:00 - 10:00', seat: 'R1-S01', row: 1, n: 1 }
    function splitSeat(id) {
        const m = String(id || '').match(/^(.*?)(?: \[([^\]]+)\])?-R(\d+)-S(\d+)$/);
        return m ? { room: m[1], tag: m[2] || '', seat: `R${+m[3]}-S${m[4]}`, row: +m[3], n: +m[4] } : null;
    }

    function roomSeats(allocs, baseRoom, shifts) {
        const want = new Map(membersOf(shifts).map(s => [tagOf(s), s]));
        const room = norm(baseRoom), bySeat = new Map();
        Object.keys(allocs || {}).forEach(id => {
            const stu = allocs[id]; if (!stu || !stu.className) return;
            const p = splitSeat(id); if (!p || norm(p.room) !== room || !want.has(p.tag)) return;
            const e = { seat: p.seat, row: p.row, n: p.n, seatId: id, tag: p.tag, shift: want.get(p.tag), stu };
            if (!bySeat.has(p.seat)) bySeat.set(p.seat, []);
            bySeat.get(p.seat).push(e);
        });
        const seats = [], clashes = [];
        bySeat.forEach((list, seat) => { seats.push(...list); if (list.length > 1) clashes.push({ seat, list }); });
        seats.sort((a, b) => a.row - b.row || a.n - b.n || a.tag.localeCompare(b.tag));
        clashes.sort((a, b) => a.list[0].row - b.list[0].row || a.list[0].n - b.list[0].n);
        return { seats, clashes };
    }

    // "08:15 AM - 12:00 PM": from the first start to the last end of these shifts
    function spanOf(shifts) {
        const ts = membersOf(shifts).map(parse).filter(Boolean);
        return ts.length ? `${fmt(Math.min(...ts.map(t => t.s)))} - ${fmt(Math.max(...ts.map(t => t.e)))}` : '';
    }

    const api = { toMins, parse, tagOf, short, fmt, byTime, groups, groupOf, isCombo, membersOf, spanOf, splitSeat, roomSeats };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    g.MinervaShifts = api;
})(typeof window !== 'undefined' ? window : globalThis);
