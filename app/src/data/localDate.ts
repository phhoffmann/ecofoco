// Local calendar date, matching the local-midnight window steps are summed over.
// toISOString() would give the UTC date and roll over early west of UTC.
export function localDateKey(d: Date = new Date()): string {
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

/** Local midnight at the start of a day, and of the day after it. */
export function localDayBounds(key: string): { start: Date; end: Date } {
  const [year, month, day] = key.split('-').map(Number)
  return { start: new Date(year, month - 1, day), end: new Date(year, month - 1, day + 1) }
}
