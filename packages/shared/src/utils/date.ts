let shortDateFormat: Intl.DateTimeFormat | undefined

export function formatShortDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime()))
    return ''
  shortDateFormat ??= new Intl.DateTimeFormat()
  return shortDateFormat.format(date)
}
