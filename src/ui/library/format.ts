export function formatPercent(x: number | undefined): string {
  return x === undefined ? '–' : `${Math.round(x * 100)}%`;
}

export function formatLastPractised(iso: string | undefined, now = new Date()): string {
  if (!iso) return 'Not practised yet';
  const d = new Date(iso);
  const day = (x: Date) => Math.floor((x.getTime() - x.getTimezoneOffset() * 60000) / 86400000);
  const diff = day(now) - day(d);
  if (diff <= 0) return 'Practised today';
  if (diff === 1) return 'Practised yesterday';
  if (diff < 7) return `Practised ${diff} days ago`;
  return `Practised ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })}`;
}
