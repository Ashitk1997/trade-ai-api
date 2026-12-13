/** Parse Excel/CSV call times; default ambiguous local strings to IST. */
export function parseCallAt(raw: string): Date {
  const trimmed = raw.trim();
  if (!trimmed) return new Date(NaN);

  const iso = new Date(trimmed);
  if (Number.isFinite(iso.getTime())) return iso;

  const dmy = trimmed.match(
    /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?/i,
  );
  if (dmy) {
    let day = Number(dmy[1]);
    let month = Number(dmy[2]);
    let year = Number(dmy[3]);
    if (year < 100) year += 2000;
    let hour = dmy[4] != null ? Number(dmy[4]) : 0;
    const minute = dmy[5] != null ? Number(dmy[5]) : 0;
    const sec = dmy[6] != null ? Number(dmy[6]) : 0;
    const ampm = (dmy[7] || '').toLowerCase();
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    const pad = (n: number) => String(n).padStart(2, '0');
    const isoIst = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(sec)}+05:30`;
    const d = new Date(isoIst);
    if (Number.isFinite(d.getTime())) return d;
  }

  return new Date(NaN);
}