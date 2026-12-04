/** Tailwind classes for status badges. */
export function statusClass(status: string): string {
  switch (status) {
    case 'ok':
    case 'completed':
    case 'active':
    case 'index':
      return 'bg-emerald-100 text-emerald-800';
    case 'running':
    case 'queued':
    case 'source':
      return 'bg-sky-100 text-sky-800';
    case 'degraded':
    case 'cancelled':
    case 'skipped':
    case 'cache':
    case 'idle':
      return 'bg-amber-100 text-amber-800';
    case 'live':
      return 'bg-violet-100 text-violet-800';
    case 'error':
    case 'failed':
    case 'expired':
      return 'bg-rose-100 text-rose-800';
    default:
      return 'bg-slate-100 text-slate-700';
  }
}
