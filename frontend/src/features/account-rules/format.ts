export function stamp(iso: string) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:\+00:00|Z)$/.exec(iso)
  return match ? `${match[1]} ${match[2]} UTC` : iso
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
export function longDay(iso: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return match && months[Number(match[2]) - 1] ? `${months[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}` : iso
}
