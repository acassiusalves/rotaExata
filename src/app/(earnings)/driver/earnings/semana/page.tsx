'use client';
import { useCallback, useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { earningsMessage, useEarnings } from '@/components/earnings/earnings-shell';
import { WeeklyStatementView, weeklyDayLabel } from '@/components/earnings/weekly-statement-view';
import { displayCents } from '@/lib/driver-statement';
import type { WeeklyDriverPage } from '@/lib/earnings/weekly-contract';

export default function DriverWeeklyStatementPage() {
  const { request } = useEarnings();
  const selectId = useId();
  const [week, setWeek] = useState<string | null>(null);
  const [page, setPage] = useState<WeeklyDriverPage | null>(null);
  const [error, setError] = useState('');
  const load = useCallback((signal?: AbortSignal) => {
    setError('');
    request<WeeklyDriverPage>('/api/driver/earnings/semanal' + (week ? '?week=' + week : ''), { signal })
      .then(result => { if (!signal?.aborted) setPage(result); })
      .catch(reason => { if (!signal?.aborted) { setPage(null); setError(earningsMessage(reason)); } });
  }, [request, week]);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return <section className="mx-auto max-w-3xl space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <Button asChild variant="outline" size="sm"><Link href="/driver/earnings">Voltar para Meus ganhos</Link></Button>
      {page && page.weeks.length > 0 && <div className="space-y-1">
        <Label htmlFor={selectId}>Semana</Label>
        <select id={selectId} className="block h-10 rounded-md border bg-background px-3 text-sm"
          value={page.closing?.weekStart ?? ''} onChange={event => setWeek(event.target.value)}>
          {page.weeks.map(item => <option key={item.weekStart} value={item.weekStart}>
            {weeklyDayLabel(item.weekStart)} · {item.status === 'closed' ? 'Fechada' : 'Prévia'} · {displayCents(item.balanceCents)}
          </option>)}
        </select>
      </div>}
    </div>
    {error && <div role="alert" className="rounded-lg border border-destructive/30 p-4 text-sm">
      <p>{error}</p><Button variant="outline" size="sm" className="mt-2" onClick={() => load()}>Tentar novamente</Button>
    </div>}
    {!error && !page && <p role="status" className="text-sm text-muted-foreground">Carregando extrato…</p>}
    {page && !page.closing && <p className="rounded-lg border p-5 text-sm text-muted-foreground">Nenhum extrato semanal publicado ainda.</p>}
    {page?.closing && <WeeklyStatementView statement={page.closing.statement} title="Seu extrato semanal" frozen={page.closing.status === 'closed'} />}
  </section>;
}
