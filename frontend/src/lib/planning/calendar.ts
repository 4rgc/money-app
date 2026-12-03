export function calendarMonth(now = new Date()) {
  return `${now.getFullYear().toString().padStart(4, "0")}-${(now.getMonth() + 1).toString().padStart(2, "0")}`
}
export function calendarDate(now = new Date()) {
  return `${calendarMonth(now)}-${now.getDate().toString().padStart(2, "0")}`
}
export function adjacentMonth(selected: string, delta: number) {
  const [year, month] = selected.split("-").map(Number)
  const absolute = year * 12 + month - 1 + delta
  return `${Math.floor(absolute / 12).toString().padStart(4, "0")}-${(absolute % 12 + 1).toString().padStart(2, "0")}`
}
