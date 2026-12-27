const formats = new Map<string, Intl.DateTimeFormat>();

/** `new Intl.DateTimeFormat`, made once for each setting: making one is slow, and a backtest asks for every candle. */
export function dateFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, options);
    formats.set(key, format);
  }
  return format;
}
