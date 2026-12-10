'use client';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { earningsMessage, useEarnings } from '@/components/earnings/earnings-shell';
import { WeeklyStatementView, weeklyDayLabel } from '@/components/earnings/weekly-statement-view';
import { displayCents } from '@/lib/driver-statement';
import { driverEarningsHomeEnabled, weeklyClosingUiEnabled } from '@/lib/earnings/client';
import type { WeeklyDriverPage } from '@/lib/earnings/weekly-contract';

// A chave de interface desligada esconde o link; quem abrir o endereço direto vê o aviso em vez da tela.
export default function DriverWeeklyStatementPage() {
  if (driverEarningsHomeEnabled) return <RedirectToEarningsHome />;
  if (!weeklyClosingUiEnabled) return <section className="mx-auto max-w-3xl space-y-4">
    <Button asChild variant="outline" size="sm"><Link href="/driver/earnings">Voltar para Meus ganhos</Link></Button>
    <p className="rounded-lg border p-5 text-sm text-muted-foreground">O fechamento semanal ainda não está disponível.</p>
  </section>;
  return <DriverWeeklyStatementScreen />;
}

// Com a tela nova ligada, a semana vive em /driver/earnings (e a semana pedida vai junto).
function RedirectToEarningsHome() {
  const router = useRouter();
  useEffect(() => {
    const week = new URLSearchParams(window.location.search).get('week');
    router.replace('/driver/earnings' + (week ? '?semana=' + week : ''));
  }, [router]);
  return null;
}

function DriverWeeklyStatementScreen() {
  const { request } = useEarnings();
  const selectId = useId();
  const [week, setWeek] = useState<string | null>(null);
  const [page, setPage] = useState<WeeklyDriverPage | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  // Semana escolhida agora: resposta de uma escolha anterior (inclusive de "Tentar novamente") é descartada.
  const currentWeek = useRef(week);
  useEffect(() => { currentWeek.current = week; }, [week]);
  const load = useCallback((signal?: AbortSignal) => {
    // O extrato da semana anterior sai da tela enquanto o novo carrega; a lista de semanas continua.
    setError(''); setLoading(true);
    const stale = () => signal?.aborted || currentWeek.current !== week;
    request<WeeklyDriverPage>('/api/driver/earnings/semanal' + (week ? '?week=' + week : ''), { signal })
      .then(result => { if (!stale()) { setPage(result); setLoading(false); } })
      .catch(reason => { if (!stale()) { setPage(null); setError(earningsMessage(reason)); setLoading(false); } });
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
          value={week ?? page.closing?.weekStart ?? ''} disabled={loading} onChange={event => setWeek(event.target.value)}>
          {page.weeks.map(item => <option key={item.weekStart} value={item.weekStart}>
            {weeklyDayLabel(item.weekStart)} · {item.status === 'closed' ? 'Fechada' : 'Prévia'} · {displayCents(item.balanceCents)}
          </option>)}
        </select>
      </div>}
    </div>
    {error && <div role="alert" className="rounded-lg border border-destructive/30 p-4 text-sm">
      <p>{error}</p><Button variant="outline" size="sm" className="mt-2" onClick={() => load()}>Tentar novamente</Button>
    </div>}
    {!error && loading && <p role="status" className="text-sm text-muted-foreground">Carregando extrato…</p>}
    {!loading && page && !page.closing && <p className="rounded-lg border p-5 text-sm text-muted-foreground">Nenhum extrato semanal publicado ainda.</p>}
    {!loading && page?.closing && <WeeklyStatementView statement={page.closing.statement} title="Seu extrato semanal" frozen={page.closing.status === 'closed'} rule={page.rule.definition} />}
  </section>;
}
