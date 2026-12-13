const DEFAULT_TZ = 'Asia/Kolkata';

export function newsDisplayTimezone(tz?: string): string {
  const trimmed = tz?.trim();
  return trimmed || DEFAULT_TZ;
}

export function formatEventLocal(dateUtc: Date, timeZone: string): { date: string; time: string; label: string } {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    dateUtc,
  );
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dateUtc);
  return { date, time, label: `${date} ${time}` };
}

export function istDayBoundsUtc(now = new Date(), timeZone = DEFAULT_TZ): { start: Date; end: Date } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    now,
  );
  const [y, m, d] = parts.split('-').map((x) => Number(x));
  const guessStart = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  const guessEnd = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
  const offsetStart = localOffsetMinutes(guessStart, timeZone);
  const offsetEnd = localOffsetMinutes(guessEnd, timeZone);
  return {
    start: new Date(guessStart.getTime() - offsetStart * 60_000),
    end: new Date(guessEnd.getTime() - offsetEnd * 60_000),
  };
}

function localOffsetMinutes(utcGuess: Date, timeZone: string): number {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(utcGuess).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return (asUtc - utcGuess.getTime()) / 60_000;
}