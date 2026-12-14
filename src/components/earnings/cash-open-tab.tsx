'use client';
// Aba Em aberto do fechamento de caixa: o que cada entregador ainda deve, por dia e por entrega, com a marcação do que foi
// repassado. CashOpenView recebe os dados prontos (os testes usam dados de exemplo); a tela guarda a marcação de cada
// entregador e abre a janela de confirmação (Receber tudo, Receber o dia ou as entregas marcadas).
import { useId } from 'react';
import { Banknote, ChevronDown, ChevronRight, CircleCheck, Clock, HandCoins, Info, Minus, Search, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import type { CashLedgerState } from '@/components/earnings/cash-receive-dialog';
import { Chip, StaleNotice, StatCard } from '@/components/earnings/cash-shared';
import { displayCents } from '@/lib/driver-statement';
import type { CashCredit, CashDriverRow, CashOverview, CashUnlinked } from '@/lib/earnings/cash-contract';
import {
  cashCreditCents, cashDaySelection, cashOpenCents, cashDraftLines, cashOpenDays, cashRemainingAfter, type CashOpenDay, type CashOpenItem,
} from '@/lib/earnings/cash-open';
import {
  cashAgeLabel, cashClock, cashCount, cashCreditChip, cashCreditLine, cashCreditNotice, cashDayLabel, cashDayReceivedHint, cashDaysSince,
  cashItemMarkLabel, cashSelectionText, cashShortDay, cashUnlinkedText, collectionState,
} from '@/lib/earnings/cash-text';
import { foldText } from '@/lib/earnings/weekly';

// Pendente desde há tantos dias ou mais ganha o selo de atraso.
const LATE_DAYS = 3;

// Entregadores do Em aberto: com algo em aberto ou crédito a conferir, na ordem da visão. A aba mostra quantos são. A visão e a
// conta podem chegar sem openCents e creditCents (banco anterior): cashOpenCents e cashCreditCents usam então o pendente.
export function cashOpenDrivers(drivers: readonly CashDriverRow[]): CashDriverRow[] {
  return drivers.filter(driver => cashOpenCents(driver) > 0 || cashCreditCents(driver) > 0);
}

// Marca ou desmarca entregas de um entregador; a marcação dos outros fica como está.
export function cashMark(previous: Record<string, string[]>, driverId: string, stopKeys: readonly string[], on: boolean): Record<string, string[]> {
  const marked = new Set(previous[driverId] ?? []);
  for (const key of stopKeys) {
    if (on) marked.add(key); else marked.delete(key);
  }
  return { ...previous, [driverId]: [...marked] };
}

type OpenActions = {
  busy: boolean;
  onToggle: (driverId: string) => void;
  onSelect: (driverId: string, stopKeys: string[], on: boolean) => void;
  onClear: (driverId: string) => void;
  // Abre a janela de confirmação com essas entregas (ou com todas as em aberto).
  onReceive: (driverId: string, stopKeys: string[] | 'all') => void;
};

function CashIndicators({ overview }: { overview: CashOverview }) {
  const owing = overview.drivers.filter(driver => cashOpenCents(driver) > 0);
  const total = owing.reduce((sum, driver) => sum + cashOpenCents(driver), 0);
  const oldest = owing.filter(driver => driver.oldestPendingDay)
    .sort((a, b) => a.oldestPendingDay!.localeCompare(b.oldestPendingDay!) || a.name.localeCompare(b.name, 'pt-BR'))[0];
  return <div className="grid gap-4 md:grid-cols-3">
    <StatCard title="Em aberto com os entregadores" icon={<Banknote className="size-4 text-amber-600" aria-hidden="true" />} value={displayCents(total)}
      hint={owing.length ? cashCount(owing.length, 'entregador', 'entregadores') + ' com dinheiro em aberto' : 'Nenhum entregador com dinheiro em aberto'} />
    <StatCard title="Recebido hoje" icon={<CircleCheck className="size-4 text-emerald-600" aria-hidden="true" />} value={displayCents(overview.receivedTodayCents)}
      hint={overview.receivedTodayCount ? cashCount(overview.receivedTodayCount, 'recebimento confirmado', 'recebimentos confirmados') : 'Nenhum recebimento hoje'} />
    <StatCard title="Pendente mais antigo" icon={<Clock className="size-4 text-muted-foreground" aria-hidden="true" />}
      value={oldest ? cashDayLabel(oldest.oldestPendingDay!) : '—'}
      hint={oldest ? oldest.name + ' · ' + cashAgeLabel(cashDaysSince(oldest.oldestPendingDay!, overview.today)) : 'Nada pendente'} />
  </div>;
}

function UnlinkedNotice({ unlinked }: { unlinked: CashUnlinked[] }) {
  if (!unlinked.length) return null;
  return <div role="status" className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <div className="space-y-1">
      {unlinked.map(item => <p key={item.sourceUid} className="font-semibold">{cashUnlinkedText(item)}</p>)}
      <p>Vincule a conta em Motoristas para confirmar o recebimento.</p>
    </div>
  </div>;
}

// Recebido a mais: entregas que mudaram depois de recebidas (saíram do dinheiro, valor caiu ou foram para outro entregador).
function CreditNotice({ cents, credits }: { cents: number; credits: CashCredit[] }) {
  return <div className="flex items-start gap-3 rounded-lg border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-100">
    <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <div className="space-y-1.5">
      <p className="font-medium text-sky-900 dark:text-sky-100">{cashCreditNotice(cents)}</p>
      {credits.length > 0 && <ul className="space-y-0.5 text-xs tabular-nums">
        {credits.map((credit, n) => <li key={(credit.stopKey ?? '') + '|' + n}>{cashCreditLine(credit)}</li>)}
      </ul>}
    </div>
  </div>;
}

// Caixa do dia: vazia, parcial (algumas entregas marcadas) ou cheia. Marcar com o dia vazio ou parcial marca todas.
function DayCheckbox({ state, label, disabled, onChange }: {
  state: 'none' | 'some' | 'all'; label: string; disabled: boolean; onChange: (on: boolean) => void;
}) {
  return <span className="relative inline-flex align-middle">
    <Checkbox checked={state === 'all' ? true : state === 'some' ? 'indeterminate' : false} aria-label={label} disabled={disabled}
      className="rounded-[4px] data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground [&[data-state=indeterminate]_svg]:hidden"
      onCheckedChange={() => onChange(state !== 'all')} />
    {state === 'some' && <Minus className="pointer-events-none absolute left-1/2 top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 text-primary-foreground"
      strokeWidth={3} aria-hidden="true" />}
  </span>;
}

function ItemRow({ driverId, item, on, busy, onSelect }: Pick<OpenActions, 'busy' | 'onSelect'> & { driverId: string; item: CashOpenItem; on: boolean }) {
  const order = item.orderNumber ?? 'sem pedido';
  return <tr className={'border-b ' + (on ? 'bg-primary/5' : '')}>
    <td className="px-3 py-2.5">
      <Checkbox checked={on} disabled={busy} aria-label={cashItemMarkLabel(item)} className="rounded-[4px] align-middle"
        onCheckedChange={next => onSelect(driverId, [item.stopKey], next === true)} />
    </td>
    <td className="px-3 py-2.5"><span className="rounded-md border px-2 py-0.5 font-mono text-xs">{order}</span></td>
    <td className="px-3 py-2.5">{item.customerName ?? '—'}</td>
    <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-muted-foreground">
      {item.deliveredAt ? <><span className="sr-only">Entregue às </span>{cashClock(item.deliveredAt)}</> : '—'}</td>
    <td className="px-3 py-2.5 text-right tabular-nums">
      <span className="inline-flex flex-col items-end gap-0.5 text-foreground">
        {displayCents(item.cents)}
        {item.coveredCents > 0 && <Chip tone="amber">{collectionState(item).label}</Chip>}
      </span>
    </td>
  </tr>;
}

function DayRows({ driverId, day, marked, busy, onSelect, onReceive }: Pick<OpenActions, 'busy' | 'onSelect' | 'onReceive'> & {
  driverId: string; day: CashOpenDay; marked: ReadonlySet<string>;
}) {
  const label = cashDayLabel(day.day);
  const keys = day.items.map(item => item.stopKey);
  const codes = [...new Set(day.items.map(item => item.routeCode).filter((code): code is string => !!code))];
  return <>
    <tr className="border-b bg-muted/40">
      <td className="px-3 py-2">
        <DayCheckbox state={cashDaySelection(day, marked)} label={'Marcar o dia ' + label} disabled={busy} onChange={on => onSelect(driverId, keys, on)} />
      </td>
      <td colSpan={4} className="px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-foreground">{label}</span>
            {codes.map(code => <span key={code} className="rounded-md border bg-background px-2 py-0.5 font-mono text-xs">{code}</span>)}
            {day.received.count > 0 && <span className="text-xs text-muted-foreground">{cashDayReceivedHint(day.received)}</span>}
          </span>
          <span className="flex flex-wrap items-center gap-3">
            <span className="text-xs tabular-nums text-muted-foreground">{cashCount(day.items.length, 'entrega', 'entregas') + ' em aberto · '}
              <b className="text-foreground">{displayCents(day.dueCents)}</b></span>
            <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" disabled={busy} aria-label={'Receber o dia ' + label}
              onClick={() => onReceive(driverId, keys)}><HandCoins className="size-3.5" aria-hidden="true" />Receber o dia</Button>
          </span>
        </div>
      </td>
    </tr>
    {day.items.map(item => <ItemRow key={item.stopKey} driverId={driverId} item={item} on={marked.has(item.stopKey)} busy={busy} onSelect={onSelect} />)}
  </>;
}

// Painel do entregador: o crédito a conferir, os dias com as entregas em aberto e a barra do que está marcado.
function OpenPanel({ driverId, state, selection, busy, onSelect, onClear, onReceive }: Omit<OpenActions, 'onToggle'> & {
  driverId: string; state: CashLedgerState | undefined; selection: readonly string[];
}) {
  if (!state || state.status === 'loading') return <p role="status" className="text-sm text-muted-foreground">Carregando as entregas…</p>;
  if (state.status === 'error') return <p role="alert" className="text-sm text-destructive">{state.message}</p>;
  const { detail } = state;
  const days = cashOpenDays(detail.collections);
  const marked = new Set(selection);
  // Só contam as marcadas que continuam em aberto (a conta pode ter sido relida depois de marcar).
  // A barra mostra o que está em aberto nas marcadas (não um valor recebido): cada entrega pelo que falta dela.
  const items = cashDraftLines(days, marked, {}).map(line => ({ stopKey: line.item.stopKey, cents: line.item.dueCents }));
  const markedCents = items.reduce((sum, item) => sum + item.cents, 0);
  const rest = cashRemainingAfter(days, marked);
  const credit = cashCreditCents(detail);
  return <div className="flex flex-col gap-4">
    {credit > 0 && <CreditNotice cents={credit} credits={detail.credits ?? []} />}
    {days.length > 0 ? <div className="overflow-hidden rounded-lg border bg-background">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left text-muted-foreground">
            <th className="h-10 w-10 px-3"><span className="sr-only">Marcar</span></th>
            <th className="h-10 w-28 px-3 font-medium">Pedido</th>
            <th className="h-10 px-3 font-medium">Cliente</th>
            <th className="h-10 w-28 px-3 font-medium">Entregue às</th>
            <th className="h-10 w-36 px-3 text-right font-medium">Dinheiro</th>
          </tr></thead>
          <tbody>
            {days.map(day => <DayRows key={day.day} driverId={driverId} day={day} marked={marked} busy={busy} onSelect={onSelect} onReceive={onReceive} />)}
          </tbody>
        </table>
      </div>
      {items.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-primary/5 px-4 py-3">
        <span className="text-sm tabular-nums text-foreground"><b>{cashSelectionText(items.length, markedCents)}</b>{' '}
          <span className="text-muted-foreground">{'· fica em aberto ' + displayCents(rest.cents)}</span></span>
        <span className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" className="h-9" disabled={busy} onClick={() => onClear(driverId)}>Limpar</Button>
          <Button type="button" size="sm" className="h-9 gap-1.5" disabled={busy} onClick={() => onReceive(driverId, items.map(item => item.stopKey))}>
            <HandCoins className="size-3.5" aria-hidden="true" />{'Confirmar recebimento de ' + displayCents(markedCents)}</Button>
        </span>
      </div>}
    </div> : <p className="rounded-lg border bg-background p-4 text-sm text-muted-foreground">Nenhuma entrega em aberto.</p>}
  </div>;
}

function DriverRows({ driver, today, expanded, state, selection, ...actions }: OpenActions & {
  driver: CashDriverRow; today: string; expanded: boolean; state: CashLedgerState | undefined; selection: readonly string[];
}) {
  const panelId = useId();
  const open = cashOpenCents(driver);
  const credit = cashCreditCents(driver);
  const oldest = driver.oldestPendingDay;
  const age = oldest ? cashDaysSince(oldest, today) : 0;
  const last = driver.lastReceipt;
  return <>
    <tr data-driver={driver.driverId} className={'border-b ' + (expanded ? 'bg-primary/5' : 'hover:bg-muted/40')}>
      <td className="w-10 px-3 py-3">
        <Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-expanded={expanded} aria-controls={panelId}
          aria-label={(expanded ? 'Fechar' : 'Abrir') + ' as entregas de ' + driver.name} onClick={() => actions.onToggle(driver.driverId)}>
          {expanded ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}
        </Button>
      </td>
      <td className="px-3 py-3 font-semibold">{driver.name}</td>
      <td className="px-3 py-3 tabular-nums">{driver.pendingCount}</td>
      <td className="whitespace-nowrap px-3 py-3">{oldest ? cashDayLabel(oldest) : <span className="text-muted-foreground">—</span>}
        {oldest && age >= LATE_DAYS && <span className="ml-1"><Chip tone="amber">{cashAgeLabel(age)}</Chip></span>}</td>
      <td className="px-3 py-3 text-right tabular-nums">
        <span className="inline-flex flex-col items-end gap-1">
          {open > 0 && <span className="font-semibold text-foreground">{displayCents(open)}</span>}
          {credit > 0 && <Chip tone="sky">{cashCreditChip(credit)}</Chip>}
        </span>
      </td>
      <td className="whitespace-nowrap px-3 py-3 tabular-nums text-muted-foreground">
        {last ? (last.receivedOn === today ? 'Hoje' : cashShortDay(last.receivedOn)) + ' · ' + displayCents(last.cents) : 'Nenhum ainda'}</td>
      <td className="px-3 py-3 text-right">
        {open > 0 && <Button type="button" variant="outline" size="sm" className="h-9 gap-1.5" disabled={actions.busy} aria-label={'Receber tudo de ' + driver.name}
          onClick={() => actions.onReceive(driver.driverId, 'all')}><HandCoins className="size-3.5" aria-hidden="true" />Receber tudo</Button>}
      </td>
    </tr>
    {expanded && <tr data-ledger={driver.driverId} className="border-b">
      <td id={panelId} colSpan={7} className="bg-muted/30 px-4 py-5 sm:px-6">
        <OpenPanel driverId={driver.driverId} state={state} selection={selection} busy={actions.busy}
          onSelect={actions.onSelect} onClear={actions.onClear} onReceive={actions.onReceive} />
      </td>
    </tr>}
  </>;
}

export function CashOpenView({ overview, query, expanded, details, selections, onQuery, ...actions }: OpenActions & {
  overview: CashOverview; query: string; expanded: string | null;
  details: Record<string, CashLedgerState>; selections: Record<string, string[]>;
  onQuery: (query: string) => void;
}) {
  const listed = cashOpenDrivers(overview.drivers);
  const folded = foldText(query);
  const rows = folded ? listed.filter(driver => foldText(driver.name).includes(folded)) : listed;
  const owing = listed.filter(driver => cashOpenCents(driver) > 0).length;
  const creditOnly = listed.length - owing;
  const missing = overview.missingWeeks.length;
  return <>
    {overview.stale && <StaleNotice />}
    {missing > 0 && <p role="status" className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
      {'Ainda falta ler ' + cashCount(missing, 'semana', 'semanas') + ' desde o início do controle. Atualize a tela para continuar.'}</p>}
    <CashIndicators overview={overview} />
    <UnlinkedNotice unlinked={overview.unlinked} />
    <section aria-label="Entregadores com dinheiro em aberto" className="rounded-lg border bg-card shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <span className="text-sm text-muted-foreground">{listed.length > 0 && (owing > 0
          ? cashCount(owing, 'entregador', 'entregadores') + ' com dinheiro em aberto' : 'Nenhum entregador com dinheiro em aberto')
          + (creditOnly > 0 ? ' · ' + creditOnly + ' com crédito a conferir' : '')}</span>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={query} onChange={event => onQuery(event.target.value)} placeholder="Buscar entregador" aria-label="Buscar entregador" className="h-9 pl-9" />
        </div>
      </div>
      {rows.length > 0 ? <div className="relative overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="h-11 w-10 px-3"><span className="sr-only">Abrir</span></th>
              <th className="h-11 px-3 font-medium">Entregador</th>
              <th className="h-11 px-3 font-medium">Entregas em aberto</th>
              <th className="h-11 px-3 font-medium">Pendente desde</th>
              <th className="h-11 px-3 text-right font-medium">Em aberto</th>
              <th className="h-11 px-3 font-medium">Último recebimento</th>
              <th className="h-11 w-44 px-3"><span className="sr-only">Ações</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(driver => <DriverRows key={driver.driverId} driver={driver} today={overview.today} expanded={expanded === driver.driverId}
              state={details[driver.driverId]} selection={selections[driver.driverId] ?? []} {...actions} />)}
          </tbody>
        </table>
      </div> : <p className="p-6 text-sm text-muted-foreground">
        {folded && listed.length > 0 ? 'Nenhum entregador com esse nome.' : 'Nenhum entregador com dinheiro em aberto.'}</p>}
    </section>
  </>;
}
