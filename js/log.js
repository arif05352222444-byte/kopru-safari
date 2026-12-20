// Köprü Safari — günlük (cihaz testinde kopyalanıp paylaşılabilir).

const MAX = 2000;
const lines = [];
const subs = new Set();

function fmt(a) {
  if (a instanceof Error) return a.message;
  if (typeof a === 'object' && a !== null) {
    try {
      return JSON.stringify(a);
    } catch {
      return String(a);
    }
  }
  return String(a);
}

export function log(...args) {
  const d = new Date();
  const t = d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
  const line = t + ' ' + args.map(fmt).join(' ');
  lines.push(line);
  if (lines.length > MAX) lines.splice(0, lines.length - MAX);
  console.log('[kopru]', ...args);
  for (const f of subs) {
    try {
      f(line);
    } catch {
      /* yoksay */
    }
  }
}

export function logText() {
  return lines.join('\n');
}

export function onLog(f) {
  subs.add(f);
  return () => subs.delete(f);
}
