'use client';
// Lista de pedidos da semana para a conferência com o entregador: filtro pelo status, busca, seleção em lote,
// linha de resumo por dia e a coluna "Conferência" de cada pedido.
import { useMemo, useState, type ReactNode } from 'react';
import { CheckCheck, CircleCheck, CircleDashed, MapPin, MessageCircleWarning, MessageSquare, Pencil, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { displayCents } from '@/lib/driver-statement';
import { foldText, weeklyFeeMode, type WeeklyStopResult } from '@/lib/earnings/weekly';
import { unpaidReason, weeklyOutcomeCounts, type WeeklyDriverView, type WeeklyStopReview } from '@/lib/earnings/weekly-contract';
import type { WeeklyRuleDefinition } from '@/lib/earnings/weekly-rule';
import { km, stopOnDistanceMap, weeklyDayLabel } from './weekly-statement-view';
import { WeeklyStopSituation } from './weekly-stop-situation';

export type ReviewFilter = 'all' | 'pending' | 'confirmed' | 'disputed';
const stamp = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function reviewStamp(review: Pick<WeeklyStopReview, 'actorName' | 'updatedAt'>) {
  const when = review.updatedAt ? stamp.format(new Date(review.updatedAt)).replace(',', '') : null;
  return [review.actorName, when].filter(Boolean).join(' · ');
}

// Resumo do dia pelo resultado no app; falha com ida ao local continua sendo falha aqui, mesmo com a taxa paga.
function outcomeLine(counts: ReturnType<typeof weeklyOutcomeCounts>) {
  return [
    counts.delivered + ' entregue(s)',
    counts.failed ? counts.failed + ' falha(s)' + (counts.visited ? ', ' + counts.visited + ' com ida ao local' : '') : null,
    counts.open ? counts.open + ' sem resultado' : null,
    counts.cancelled ? counts.cancelled + ' cancelada(s)' : null,
  ].filter(Boolean).join(' · ');
}

function ReviewCell({ review, readOnly, busy, onConfirm }: { review: WeeklyStopReview; readOnly: boolean; busy: boolean; onConfirm: () => void }) {
  if (review.status === 'confirmed') return <div className="flex flex-col items-start gap-0.5">
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white"><CircleCheck className="size-3" aria-hidden="true" />Conferido</span>
    <span className="text-[11px] text-muted-foreground">{reviewStamp(review)}</span>
  </div>;
  if (review.status === 'disputed') return <div className="flex flex-col items-start gap-0.5">
    <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white"><MessageCircleWarning className="size-3" aria-hidden="true" />Divergência</span>
    {review.note && <span className="line-clamp-2 text-[11px] text-red-700 dark:text-red-300" title={review.note}>“{review.note}”</span>}
  </div>;
  return <div className="flex flex-col items-start gap-1">
    <div className="flex flex-wrap items-center gap-2">
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-dashed px-2 py-0.5 text-[11px] font-semibold text-muted-foreground"><CircleDashed className="size-3" aria-hidden="true" />A conferir</span>
      {!readOnly && <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" disabled={busy} onClick={onConfirm}><CheckCheck className="size-3.5" aria-hidden="true" />Conferir</Button>}
    </div>
    {review.changed && <span className="text-[11px] text-amber-700 dark:text-amber-300">O valor mudou depois da conferência</span>}
  </div>;
}

export function WeeklyOrdersTable({ driver, rule, readOnly, busy, onReview, onDispute, onShowMap, onFee, rowMenu }: {
  driver: WeeklyDriverView;
  rule: WeeklyRuleDefinition;
  readOnly: boolean;
  busy: boolean;
  onReview: (stopKeys: string[], status: 'confirmed' | 'pending') => Promise<boolean>;
  onDispute: (stopKeys: string[]) => void;
  onShowMap: (stop: WeeklyStopResult) => void;
  onFee: (stop: WeeklyStopResult) => void;
  rowMenu: (stop: WeeklyStopResult) => ReactNode;
}) {
  const [filter, setFilter] = useState<ReviewFilter>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const summary = driver.reviewSummary;
  const markOf = useMemo(() => new Map(driver.marks.map(mark => [mark.stopKey, mark])), [driver.marks]);
  const reviewOf = (stop: WeeklyStopResult) => driver.reviews[stop.stopKey] ?? { status: 'pending', changed: false, actorName: null, updatedAt: null, note: null };
  const needle = foldText(query);
  const days = useMemo(() => driver.statement.days.map(day => ({
    day,
    stops: day.stops.filter(stop => {
      const review = driver.reviews[stop.stopKey];
      if (filter !== 'all' && (review?.status ?? 'pending') !== filter) return false;
      if (!needle) return true;
      const detail = driver.stopDetails[stop.stopKey];
      return [stop.orderNumber, detail?.customerName, detail?.address, stop.neighborhood, stop.city]
        .some(value => value && foldText(value).includes(needle));
    }),
  })).filter(group => group.stops.length > 0), [driver, filter, needle]);
  const visible = days.flatMap(group => group.stops.map(stop => stop.stopKey));
  const chosen = [...selected].filter(key => visible.includes(key));
  const allChosen = visible.length > 0 && chosen.length === visible.length;
  const toggle = (key: string, on: boolean) => setSelected(previous => {
    const next = new Set(previous);
    if (on) next.add(key); else next.delete(key);
    return next;
  });
  async function review(keys: string[], status: 'confirmed' | 'pending') {
    if (await onReview(keys, status)) setSelected(new Set());
  }
  const chips: [ReviewFilter, string, number][] = [
    ['all', 'Todos', summary.total], ['pending', 'A conferir', summary.pending], ['confirmed', 'Conferidos', summary.confirmed], ['disputed', 'Divergência', summary.disputed],
  ];

  return <div>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-2.5">
      <div role="group" aria-label="Filtrar pela conferência" className="flex flex-wrap items-center gap-2">
        {chips.map(([value, label, count]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}
          className={'rounded-full border px-3 py-1 text-xs font-medium transition-colors ' + (filter === value
            ? 'border-foreground bg-foreground text-background'
            : value === 'disputed' && count > 0 ? 'border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300' : 'hover:bg-muted')}>
          {label} {count}
        </button>)}
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar pedido, cliente ou bairro" aria-label="Buscar pedido, cliente ou bairro" className="h-9 w-64 pl-9" />
      </div>
    </div>

    {!readOnly && chosen.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-primary/5 px-4 py-2 text-sm">
      <span className="font-medium">{chosen.length} pedido(s) selecionado(s)</span>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" className="h-8 gap-1.5 bg-emerald-600 text-xs hover:bg-emerald-700" disabled={busy} onClick={() => void review(chosen, 'confirmed')}>
          <CheckCheck className="size-3.5" aria-hidden="true" />Conferir selecionados</Button>
        <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-xs" disabled={busy} onClick={() => onDispute(chosen)}>
          <MessageCircleWarning className="size-3.5" aria-hidden="true" />Marcar divergência</Button>
        <Button type="button" size="sm" variant="ghost" className="h-8 text-xs" onClick={() => setSelected(new Set())}>Limpar</Button>
      </div>
    </div>}

    <div className="overflow-x-auto">
      <table className="w-full min-w-[960px] table-fixed text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="h-11 w-10 px-3">{!readOnly && <Checkbox checked={allChosen} aria-label="Selecionar todos os pedidos visíveis"
              onCheckedChange={on => setSelected(on ? new Set(visible) : new Set())} />}</th>
            <th className="h-11 w-28 whitespace-nowrap px-2 font-medium">Pedido Lunna</th>
            <th className="h-11 px-3 font-medium">Cliente e endereço</th>
            <th className="h-11 w-44 px-3 font-medium">Situação</th>
            <th className="h-11 w-28 px-3 text-right font-medium">Distância</th>
            <th className="h-11 w-28 px-3 text-right font-medium">Frete</th>
            <th className="h-11 w-56 px-3 font-medium">Conferência</th>
            <th className="h-11 w-12 px-2"><span className="sr-only">Ações</span></th>
          </tr>
        </thead>
        <tbody>
          {!days.length && <tr><td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
            {summary.total ? 'Nenhum pedido com este filtro.' : 'Nenhum pedido nesta semana.'}</td></tr>}
          {days.map(({ day, stops }) => {
            const all = day.stops.map(stop => reviewOf(stop));
            const done = all.filter(item => item.status === 'confirmed').length;
            const open = day.stops.filter(stop => reviewOf(stop).status === 'pending').map(stop => stop.stopKey);
            return [
              <tr key={day.date} className="border-b bg-muted/40">
                <td colSpan={8} className="px-4 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{day.weekday}, {weeklyDayLabel(day.date)}</span>
                      {day.routeCodes.map(code => <span key={code} className="rounded-md border bg-background px-2 py-0.5 font-mono text-xs">{code}</span>)}
                      <span className="text-xs text-muted-foreground">{done} de {all.length} conferido(s)</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground tabular-nums">
                      <span>{outcomeLine(weeklyOutcomeCounts(day.stops))}</span>
                      <span>Ajuda <b className="text-foreground">{displayCents(day.allowanceCents)}</b></span>
                      <span>Taxas <b className="text-foreground">{displayCents(day.feesCents)}</b>{day.pendingFees ? ` (${day.pendingFees} a confirmar)` : ''}</span>
                      {readOnly ? null : open.length
                        ? <Button type="button" size="sm" variant="outline" className="h-7 gap-1 bg-background px-2 text-xs" disabled={busy}
                          onClick={() => void review(open, 'confirmed')}><CheckCheck className="size-3.5" aria-hidden="true" />Conferir dia</Button>
                        : done === all.length && <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-300"><CircleCheck className="size-3.5" aria-hidden="true" />Dia conferido</span>}
                    </div>
                  </div>
                </td>
              </tr>,
              ...stops.map(stop => {
                const detail = driver.stopDetails[stop.stopKey];
                const place = [stop.neighborhood, stop.city].filter(Boolean).join(', ') || 'Endereço sem cidade';
                const checked = selected.has(stop.stopKey);
                const fee = stop.payable && stop.feeCents === null ? 'A confirmar' : displayCents(stop.feeCents ?? 0);
                const whyZero = unpaidReason(stop);
                return <tr key={stop.stopKey} className={'border-b align-top hover:bg-muted/30 ' + (checked ? 'bg-primary/5' : '')}>
                  <td className="px-3 py-3">{!readOnly && <Checkbox checked={checked} onCheckedChange={on => toggle(stop.stopKey, on === true)}
                    aria-label={'Selecionar pedido ' + (stop.orderNumber ?? 'sem número')} />}</td>
                  <td className="px-2 py-3"><span className="rounded-md border px-2 py-0.5 font-mono text-xs">{stop.orderNumber ?? '–'}</span></td>
                  <td className="px-3 py-3">
                    {detail?.customerName && <p className="font-medium">{detail.customerName}</p>}
                    <p className={detail?.customerName ? 'text-xs text-muted-foreground' : ''}>{detail?.address ?? place}</p>
                    {detail?.driverNotes && <p className="mt-1.5 flex max-w-xl gap-1.5 rounded-md bg-muted px-2 py-1.5 text-xs text-muted-foreground">
                      <MessageSquare className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                      <span className="whitespace-pre-wrap"><span className="text-foreground">Observação do entregador:</span> {detail.driverNotes}</span>
                    </p>}
                  </td>
                  <td className="px-3 py-3"><WeeklyStopSituation stop={stop} detail={detail} mark={markOf.get(stop.stopKey) ?? null}
                    credit={driver.credits?.[stop.stopKey]} related={driver.relatedFees?.[stop.stopKey]?.items} readOnly={readOnly} /></td>
                  <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                    {km(stop.distanceMeters)}
                    {stopOnDistanceMap(stop, rule) && <button type="button" onClick={() => onShowMap(stop)} className="ml-1.5 inline-flex align-middle text-primary"
                      aria-label={'Ver no mapa o trajeto até ' + (stop.orderNumber ?? 'a parada')} title="Ver no mapa"><MapPin className="size-4" aria-hidden="true" /></button>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-medium tabular-nums">
                    {!readOnly && weeklyFeeMode(stop) ? <button type="button" aria-haspopup="dialog" disabled={busy}
                      className="-mr-1 inline-flex min-h-8 items-center gap-1.5 rounded-md px-1 hover:bg-primary/10 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                      aria-label={'Ajustar frete ' + (stop.orderKey ? 'de ' + stop.orderNumber : 'da parada sem número') + ' em ' + weeklyDayLabel(stop.routeDate) + ', ' + fee}
                      title={weeklyFeeMode(stop) === 'redelivery' ? 'Ajustar frete da reentrega' : 'Ajustar frete'} onClick={() => onFee(stop)}>
                      {fee}<Pencil className="size-3.5 text-primary" aria-hidden="true" />
                    </button> : fee}
                    {stop.feeReason === 'manual' && <span className="block text-[11px] text-primary">Manual</span>}
                    {whyZero && <span className="block whitespace-normal text-[11px] font-normal leading-tight text-muted-foreground">{whyZero}</span>}
                  </td>
                  <td className="px-3 py-3"><ReviewCell review={reviewOf(stop)} readOnly={readOnly} busy={busy} onConfirm={() => void review([stop.stopKey], 'confirmed')} /></td>
                  <td className="px-2 py-2 text-right">{rowMenu(stop)}</td>
                </tr>;
              }),
            ];
          })}
        </tbody>
        <tfoot>
          <tr className="bg-muted/50">
            <td colSpan={5} className="px-4 py-3 text-right text-muted-foreground">Taxas da semana</td>
            <td className="whitespace-nowrap px-3 py-3 text-right font-semibold tabular-nums">{displayCents(driver.statement.totals.feesCents)}</td>
            <td colSpan={2} />
          </tr>
        </tfoot>
      </table>
    </div>
  </div>;
}
