const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have how i if in into is it its may might must no not of on or our out over should so than that the their them then there these they this to up us was we were what when where which while who why will with would you your').split(' '));

export function tokenize(text) {
  const out = [];
  for (const raw of String(text).toLowerCase().replace(/[^a-z0-9<>\-.\s]/g, ' ').split(/\s+/)) {
    if (!raw) continue;
    for (const part of raw.split(/[_\-.]+/)) {
      if (!part || STOP.has(part) || part.length < 2) continue;
      out.push(stem(part));
    }
  }
  return out;
}

function stem(w) {
  if (w.length <= 3) return w;
  for (const [s, r] of [['ies', 'y'], ['ing', ''], ['ed', ''], ['es', ''], ['s', '']]) {
    if (w.endsWith(s) && w.length - s.length >= 3) return w.slice(0, -s.length) + r;
  }
  return w;
}

export function queryTerms(text) {
  const m = new Map();
  for (const t of tokenize(text)) m.set(t, (m.get(t) || 0) + 1);
  return m;
}
