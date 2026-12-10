'use client';
// Tela Fechamento de caixa do financeiro: o dinheiro que cada entregador recebeu nas entregas e os repasses confirmados.
// Recebe da página a função que fala com a API e a mensagem geral de erro (as duas vêm da sessão do financeiro); a parte
// visual (CashClosingView) recebe os dados prontos, e os testes de tela usam dados de exemplo.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Banknote, ChevronDown, ChevronRight, CircleCheck, Clock, HandCoins, RefreshCw, Search, TriangleAlert, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CashReceiveDialog, type CashLedgerState, type CashPostResult } from '@/components/earnings/cash-receive-dialog';
import { displayCents } from '@/lib/driver-statement';
import type {
  CashCollection, CashCommand, CashDriverDetail, CashDriverRow, CashOverview, CashReceiveInput, CashStaffReceipt, CashUnlinked,
} from '@/lib/earnings/cash-contract';
import {
  cashAgeLabel, cashClock, cashCreditLabel, cashDayLabel, cashDaysSince, cashErrorText, cashReceiptStamp, cashShortDay, cashUnlinkedText,
  collectionState, type CashTone,
} from '@/lib/earnings/cash-text';
import { foldText } from '@/lib/earnings/weekly';

const endpoint = '/api/financeiro/caixa';
export type CashRequest = <T>(path: string, init?: RequestInit) => Promise<T>;
// Filtros da prévia: com valor a repassar, com crédito, em dia e todos.
export type CashFilter = 'pending' | 'credit' | 'settled' | 'all';
export type CashDetailState = CashLedgerState;

const count = (n: number, one: string, many: string) => n + ' ' + (n === 1 ? one : many);
// Pendente desde há tantos dias ou mais ganha o selo de atraso.
const LATE_DAYS = 3;

const toneClass: Record<CashTone, string> = {
  green: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  amber: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100',
  gray: 'bg-muted text-muted-foreground',
};
function Chip({ tone, children }: { tone: CashTone | 'sky'; children: ReactNode }) {
  const className = tone === 'sky' ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200' : toneClass[tone];
  return <span className={'inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ' + className}>{children}</span>;
}

function StatCard({ title, icon, value, hint }: { title: string; icon: ReactNode; value: ReactNode; hint: ReactNode }) {
  return <div className="rounded-lg border bg-card p-5 shadow-sm">
    <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">{title}</p>{icon}</div>
    <div className="mt-2 text-2xl font-bold tabular-nums">{value}</div>
    <div className="text-xs text-muted-foreground">{hint}</div>
  </div>;
}

function CashIndicators({ overview }: { overview: CashOverview }) {
  const owing = overview.drivers.filter(driver => driver.pendingCents > 0);
  const total = owing.reduce((sum, driver) => sum + driver.pendingCents, 0);
  const oldest = owing.filter(driver => driver.oldestPendingDay)
    .sort((a, b) => a.oldestPendingDay!.localeCompare(b.oldestPendingDay!) || a.name.localeCompare(b.name, 'pt-BR'))[0];
  return <div className="grid gap-4 md:grid-cols-3">
    <StatCard title="A repassar pelos entregadores" icon={<Banknote className="size-4 text-amber-600" aria-hidden="true" />} value={displayCents(total)}
      hint={owing.length ? count(owing.length, 'entregador', 'entregadores') + ' com dinheiro a repassar' : 'Nenhum entregador com dinheiro a repassar'} />
    <StatCard title="Recebido hoje" icon={<CircleCheck className="size-4 text-emerald-600" aria-hidden="true" />} value={displayCents(overview.receivedTodayCents)}
      hint={overview.receivedTodayCount ? count(overview.receivedTodayCount, 'recebimento confirmado', 'recebimentos confirmados') : 'Nenhum recebimento hoje'} />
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

function PendingCell({ cents }: { cents: number }) {
  if (cents > 0) return <span className="font-semibold">{displayCents(cents)}</span>;
  if (cents < 0) return <Chip tone="sky">{cashCreditLabel(cents)}</Chip>;
  return <Chip tone="green">Em dia</Chip>;
}

type Day = { day: string; items: CashCollection[] };
// Entregas por dia da rota, do dia mais novo ao mais antigo; dentro do dia, na ordem do abatimento (a do banco).
function byDay(collections: CashCollection[]): Day[] {
  const days = new Map<string, CashCollection[]>();
  for (const item of collections) days.set(item.routeDay, [...(days.get(item.routeDay) ?? []), item]);
  return [...days].map(([day, items]) => ({ day, items })).sort((a, b) => b.day.localeCompare(a.day));
}
const settled = (item: CashCollection) => item.coveredCents >= item.cents;

function DayRows({ day }: { day: Day }) {
  const total = day.items.reduce((sum, item) => sum + item.cents, 0);
  const covered = day.items.reduce((sum, item) => sum + Math.min(item.coveredCents, item.cents), 0);
  const codes = [...new Set(day.items.map(item => item.routeCode).filter((code): code is string => !!code))];
  return <>
    <tr className="border-b bg-muted/40">
      <td colSpan={4} className="px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{cashDayLabel(day.day)}</span>
            {codes.map(code => <span key={code} className="rounded-md border bg-background px-2 py-0.5 font-mono text-xs">{code}</span>)}
          </span>
          <span className="text-xs tabular-nums text-muted-foreground">{count(day.items.length, 'entrega', 'entregas') + ' · '}
            <b className="text-foreground">{displayCents(total)}</b>{covered > 0 && covered < total ? ' · falta ' + displayCents(total - covered) : ''}</span>
        </div>
      </td>
    </tr>
    {day.items.map(item => {
      const state = collectionState(item);
      return <tr key={item.stopKey} className="border-b">
        <td className="px-3 py-2.5"><span className="rounded-md border px-2 py-0.5 font-mono text-xs">{item.orderNumber ?? 'sem pedido'}</span></td>
        <td className="px-3 py-2.5">{item.customerName ?? '—'}</td>
        <td className="px-3 py-2.5 text-right tabular-nums">{displayCents(item.cents)}</td>
        <td className="px-3 py-2.5"><Chip tone={state.tone}>{state.label}</Chip></td>
      </tr>;
    })}
  </>;
}

function CollectionsTable({ collections }: { collections: CashCollection[] }) {
  const [showSettled, setShowSettled] = useState(false);
  const days = byDay(collections);
  // Dias já repassados por inteiro ficam guardados atrás do botão; os dias com algo a repassar aparecem sempre.
  const done = days.filter(day => day.items.every(settled));
  const visible = showSettled ? days : days.filter(day => !day.items.every(settled));
  const doneCount = done.reduce((sum, day) => sum + day.items.length, 0);
  if (!days.length) return <p className="rounded-lg border bg-background p-4 text-sm text-muted-foreground">Nenhuma entrega em dinheiro nos últimos 60 dias.</p>;
  return <div className="relative overflow-x-auto rounded-lg border bg-background">
    <table className="w-full text-sm">
      <thead><tr className="border-b text-left text-muted-foreground">
        <th className="h-10 w-28 px-3 font-medium">Pedido</th><th className="h-10 px-3 font-medium">Cliente</th>
        <th className="h-10 w-28 px-3 text-right font-medium">Dinheiro</th><th className="h-10 w-48 px-3 font-medium">Situação</th>
      </tr></thead>
      <tbody>
        {!visible.length && <tr className="border-b"><td colSpan={4} className="px-3 py-3 text-muted-foreground">Nenhuma entrega a repassar.</td></tr>}
        {visible.map(day => <DayRows key={day.day} day={day} />)}
        {doneCount > 0 && <tr><td colSpan={4} className="px-3 py-2.5">
          <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-primary" aria-expanded={showSettled} onClick={() => setShowSettled(!showSettled)}>
            <ChevronDown className={'size-3.5 transition-transform ' + (showSettled ? 'rotate-180' : '')} aria-hidden="true" />
            {showSettled ? 'Esconder as entregas já repassadas' : 'Mostrar ' + count(doneCount, 'entrega já repassada', 'entregas já repassadas') + ' nos últimos 60 dias'}
          </button>
        </td></tr>}
      </tbody>
    </table>
  </div>;
}

function voidNote(receipt: CashStaffReceipt) {
  const who = receipt.voidedByName?.trim();
  const reason = (receipt.voidReason ?? '').trim();
  return 'Desfeito' + (who ? ' por ' + who : '') + (reason ? ': ' + reason + (/[.!?]$/.test(reason) ? '' : '.') : '.');
}

// Desfazer um recebimento: só admin e sócio (o servidor confere de novo), com motivo.
function VoidReceiptDialog({ receipt, busy, onVoid }: {
  receipt: CashStaffReceipt; busy: boolean; onVoid: (receiptId: string, reason: string) => Promise<CashPostResult>;
}) {
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (!reason) { setProblem('Informe o motivo.'); return; }
    if (busy) return;
    setProblem('');
    const result = await onVoid(receipt.id, reason);
    if (result.ok) setOpen(false); else setProblem(result.message);
  }
  return <Dialog open={open} onOpenChange={next => { if (!busy) { setOpen(next); setProblem(''); } }}>
    <DialogTrigger asChild>
      <Button type="button" variant="outline" size="sm" className="mt-2 h-7 gap-1 px-2 text-xs" disabled={busy}><Undo2 className="size-3.5" aria-hidden="true" />Desfazer</Button>
    </DialogTrigger>
    <DialogContent>
      <form onSubmit={submit} noValidate className="space-y-4">
        <DialogHeader>
          <DialogTitle>Desfazer recebimento</DialogTitle>
          <DialogDescription>{'O recebimento de ' + displayCents(receipt.cents) + ' de ' + cashShortDay(receipt.receivedOn)
            + ' deixa de valer, e as entregas que ele quitava voltam a ficar a repassar. O motivo fica no histórico.'}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1"><Label htmlFor={reasonId}>Motivo</Label>
          <Input id={reasonId} name="reason" maxLength={600} autoFocus disabled={busy} placeholder="Ex.: valor digitado errado" /></div>
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <DialogFooter>
          <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
          <Button type="submit" disabled={busy}>Desfazer recebimento</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function ReceiptsList({ receipts, canVoid, busy, onVoid }: {
  receipts: CashStaffReceipt[]; canVoid: boolean; busy: boolean; onVoid: (receiptId: string, reason: string) => Promise<CashPostResult>;
}) {
  return <div className="space-y-3">
    <p className="text-sm font-semibold">Recebimentos</p>
    {!receipts.length && <p className="rounded-lg border border-dashed bg-background p-3 text-sm text-muted-foreground">Nenhum recebimento nos últimos 60 dias.</p>}
    {receipts.map(receipt => receipt.voidedAt
      ? <div key={receipt.id} className="rounded-lg border border-dashed bg-background p-3 text-sm text-muted-foreground">
        <div className="flex items-center justify-between gap-2"><span className="line-through">{cashDayLabel(receipt.receivedOn)}</span>
          <span className="tabular-nums line-through">{displayCents(receipt.cents)}</span></div>
        <p className="mt-0.5 text-xs">{voidNote(receipt)}</p>
      </div>
      : <div key={receipt.id} className="rounded-lg border bg-background p-3 text-sm">
        <div className="flex items-center justify-between gap-2"><span className="font-medium">{cashDayLabel(receipt.receivedOn)}</span>
          <span className="font-semibold tabular-nums">{displayCents(receipt.cents)}</span></div>
        <p className="mt-0.5 text-xs text-muted-foreground">{cashReceiptStamp(receipt)}</p>
        {receipt.note && <p className="mt-1.5 whitespace-pre-line rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">{receipt.note}</p>}
        {canVoid && <VoidReceiptDialog receipt={receipt} busy={busy} onVoid={onVoid} />}
      </div>)}
  </div>;
}

function LedgerPanel({ state, canVoid, busy, onVoid }: {
  state: CashDetailState | undefined; canVoid: boolean; busy: boolean; onVoid: (receiptId: string, reason: string) => Promise<CashPostResult>;
}) {
  if (!state || state.status === 'loading') return <p role="status" className="text-sm text-muted-foreground">Carregando as entregas…</p>;
  if (state.status === 'error') return <p role="alert" className="text-sm text-destructive">{state.message}</p>;
  return <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
    <CollectionsTable collections={state.detail.collections} />
    <ReceiptsList receipts={state.detail.receipts} canVoid={canVoid} busy={busy} onVoid={onVoid} />
  </div>;
}

type RowActions = {
  canVoid: boolean; busy: boolean;
  onToggle: (driverId: string) => void; onOpenReceive: (driverId: string) => void;
  onReceive: (command: CashReceiveInput) => Promise<CashPostResult>; onVoid: (receiptId: string, reason: string) => Promise<CashPostResult>;
};

function DriverRows({ driver, overview, expanded, detail, canVoid, busy, onToggle, onOpenReceive, onReceive, onVoid }: RowActions & {
  driver: CashDriverRow; overview: CashOverview; expanded: boolean; detail: CashDetailState | undefined;
}) {
  const panelId = useId();
  const oldest = driver.oldestPendingDay;
  const age = oldest ? cashDaysSince(oldest, overview.today) : 0;
  const last = driver.lastReceipt;
  return <>
    <tr data-driver={driver.driverId} className={'border-b ' + (expanded ? 'bg-primary/5' : 'hover:bg-muted/40')}>
      <td className="w-10 px-3 py-3">
        <Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-expanded={expanded} aria-controls={panelId}
          aria-label={(expanded ? 'Fechar' : 'Abrir') + ' as entregas de ' + driver.name} onClick={() => onToggle(driver.driverId)}>
          {expanded ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}
        </Button>
      </td>
      <td className="px-3 py-3 font-semibold">{driver.name}</td>
      <td className="px-3 py-3 tabular-nums">{driver.pendingCount}</td>
      <td className="whitespace-nowrap px-3 py-3">{oldest ? cashDayLabel(oldest) : <span className="text-muted-foreground">—</span>}
        {oldest && age >= LATE_DAYS && <span className="ml-1"><Chip tone="amber">{cashAgeLabel(age)}</Chip></span>}</td>
      <td className="px-3 py-3 text-right tabular-nums"><PendingCell cents={driver.pendingCents} /></td>
      <td className="whitespace-nowrap px-3 py-3 tabular-nums text-muted-foreground">
        {last ? (last.receivedOn === overview.today ? 'Hoje' : cashShortDay(last.receivedOn)) + ' · ' + displayCents(last.cents) : 'Nenhum ainda'}</td>
      <td className="px-3 py-3 text-right">
        {driver.pendingCents > 0
          ? <CashReceiveDialog key={driver.driverId + '|' + driver.pendingCents} driver={driver} ledger={detail}
            startDay={overview.startDay} today={overview.today} busy={busy} onOpen={() => onOpenReceive(driver.driverId)} post={onReceive} />
          : driver.pendingCents < 0 ? <span className="text-xs text-muted-foreground">Uma entrega mudou depois do repasse</span> : null}
      </td>
    </tr>
    {expanded && <tr data-ledger={driver.driverId} className="border-b">
      <td id={panelId} colSpan={7} className="bg-muted/30 px-4 py-5 sm:px-6">
        <LedgerPanel state={detail} canVoid={canVoid} busy={busy} onVoid={onVoid} />
      </td>
    </tr>}
  </>;
}

const emptyText: Record<CashFilter, string> = {
  pending: 'Nenhum entregador com dinheiro a repassar.',
  credit: 'Nenhum entregador com crédito.',
  settled: 'Nenhum entregador em dia.',
  all: 'Nenhuma entrega em dinheiro desde o início do controle.',
};

function FilterChip({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return <button type="button" aria-pressed={active} onClick={onClick}
    className={'rounded-full border px-3 py-1 text-xs font-medium transition-colors ' + (active ? 'border-foreground bg-foreground text-background' : 'bg-background hover:bg-muted')}>
    {label}</button>;
}

export function CashClosingView({ overview, filter, query, expanded, details, onFilter, onQuery, ...actions }: RowActions & {
  overview: CashOverview; filter: CashFilter; query: string; expanded: string | null; details: Record<string, CashDetailState>;
  onFilter: (filter: CashFilter) => void; onQuery: (query: string) => void;
}) {
  const groups: Record<CashFilter, CashDriverRow[]> = {
    pending: overview.drivers.filter(driver => driver.pendingCents > 0),
    credit: overview.drivers.filter(driver => driver.pendingCents < 0),
    settled: overview.drivers.filter(driver => driver.pendingCents === 0),
    all: overview.drivers,
  };
  // O chip Crédito só aparece com alguém nele; se o crédito acabar com ele escolhido, a lista volta para "A repassar".
  const active: CashFilter = filter === 'credit' && !groups.credit.length ? 'pending' : filter;
  const base = groups[active];
  const folded = foldText(query);
  const rows = folded ? base.filter(driver => foldText(driver.name).includes(folded)) : base;
  const missing = overview.missingWeeks.length;
  return <>
    {overview.stale && <p role="status" className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />Não foi possível ler as rotas agora. Os valores podem estar desatualizados. Tente atualizar em instantes.</p>}
    {missing > 0 && <p role="status" className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
      {'Ainda falta ler ' + count(missing, 'semana', 'semanas') + ' desde o início do controle. Atualize a tela para continuar.'}</p>}
    <CashIndicators overview={overview} />
    <UnlinkedNotice unlinked={overview.unlinked} />
    <section aria-label="Entregadores" className="rounded-lg border bg-card shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <div role="group" aria-label="Filtrar entregadores" className="flex flex-wrap items-center gap-2">
          <FilterChip active={active === 'pending'} label={'A repassar ' + groups.pending.length} onClick={() => onFilter('pending')} />
          {groups.credit.length > 0 && <FilterChip active={active === 'credit'} label={'Crédito ' + groups.credit.length} onClick={() => onFilter('credit')} />}
          <FilterChip active={active === 'settled'} label={'Em dia ' + groups.settled.length} onClick={() => onFilter('settled')} />
          <FilterChip active={active === 'all'} label={'Todos ' + groups.all.length} onClick={() => onFilter('all')} />
        </div>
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
              <th className="h-11 px-3 font-medium">Entregas a repassar</th>
              <th className="h-11 px-3 font-medium">Pendente desde</th>
              <th className="h-11 px-3 text-right font-medium">A repassar</th>
              <th className="h-11 px-3 font-medium">Último recebimento</th>
              <th className="h-11 w-52 px-3"><span className="sr-only">Ações</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(driver => <DriverRows key={driver.driverId} driver={driver} overview={overview} expanded={expanded === driver.driverId}
              detail={details[driver.driverId]} {...actions} />)}
          </tbody>
        </table>
      </div> : <p className="p-6 text-sm text-muted-foreground">{folded ? 'Nenhum entregador com esse nome.'
        : !overview.drivers.length ? 'Nenhuma entrega em dinheiro desde o início do controle.' : emptyText[active]}</p>}
    </section>
  </>;
}

export function CashClosingScreen({ request, canVoid, fallbackMessage }: {
  request: CashRequest;
  // Só admin e sócio desfazem recebimentos (o servidor recusa os outros papéis).
  canVoid: boolean;
  // Mensagem dos erros que não são do caixa (sessão, acesso, serviço fora): earningsMessage, na página.
  fallbackMessage: (error: unknown) => string;
}) {
  const [overview, setOverview] = useState<CashOverview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState<CashFilter>('pending');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, CashDetailState>>({});
  const message = useCallback((error: unknown) => cashErrorText(error, fallbackMessage), [fallbackMessage]);
  // Cada leitura da visão ganha um número: resposta de leitura antiga (visão ou conta) é descartada.
  const generation = useRef(0);

  const load = useCallback(async (force: boolean, signal?: AbortSignal) => {
    const current = ++generation.current;
    setLoading(true); setError('');
    try {
      const result = await request<CashOverview>(endpoint + (force ? '?atualizar=1' : ''), { signal });
      if (generation.current !== current) return;
      setOverview(result);
      // As contas abertas são relidas (o efeito abaixo pede a da linha aberta de novo).
      setDetails({});
    } catch (reason) {
      if (generation.current === current && !signal?.aborted) setError(message(reason));
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [request, message]);
  useEffect(() => {
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, [load]);

  const loadDetail = useCallback((driverId: string) => {
    const current = generation.current;
    setDetails(previous => ({ ...previous, [driverId]: { status: 'loading' } }));
    request<CashDriverDetail>(endpoint + '?entregador=' + encodeURIComponent(driverId))
      .then(detail => { if (generation.current === current) setDetails(previous => ({ ...previous, [driverId]: { status: 'ready', detail } })); })
      .catch(reason => { if (generation.current === current) setDetails(previous => ({ ...previous, [driverId]: { status: 'error', message: message(reason) } })); });
  }, [request, message]);
  useEffect(() => {
    if (expanded && overview && !details[expanded]) loadDetail(expanded);
  }, [expanded, overview, details, loadDetail]);

  const post = useCallback(async (command: CashCommand, done: string): Promise<CashPostResult> => {
    setBusy(true); setNotice(''); setError('');
    try {
      await request<unknown>(endpoint, { method: 'POST', body: JSON.stringify(command) });
    } catch (reason) {
      setBusy(false);
      const code = (reason as { code?: unknown } | null)?.code;
      return { ok: false, message: message(reason), code: typeof code === 'string' ? code : null };
    }
    setNotice(done);
    // O POST não devolve a visão: relê antes de liberar os botões, para ninguém confirmar com o pendente antigo.
    await load(false);
    setBusy(false);
    return { ok: true };
  }, [request, load, message]);
  const receive = useCallback((command: CashReceiveInput) => post(command, 'Recebimento confirmado'), [post]);
  const voidReceipt = useCallback((receiptId: string, reason: string) => post({ kind: 'void', receiptId, reason }, 'Recebimento desfeito'), [post]);
  const toggle = useCallback((driverId: string) => {
    setExpanded(previous => previous === driverId ? null : driverId);
    // Reabrir a linha depois de um erro lê a conta de novo (o efeito acima pede a que falta).
    setDetails(previous => {
      if (previous[driverId]?.status !== 'error') return previous;
      const next = { ...previous };
      delete next[driverId];
      return next;
    });
  }, []);
  const openReceive = useCallback((driverId: string) => {
    const state = details[driverId];
    if (!state || state.status === 'error') loadDetail(driverId);
  }, [details, loadDetail]);

  return <div className="flex flex-col gap-6">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h2 className="flex items-center gap-2 text-3xl font-bold tracking-tight"><HandCoins className="size-8" aria-hidden="true" />Fechamento de caixa</h2>
        <p className="text-muted-foreground">Dinheiro que os entregadores receberam nas entregas. Confirme quando o valor for repassado.</p>
      </div>
      <div className="ml-auto flex items-center gap-3">
        {overview?.updatedAt && <span className="text-xs text-muted-foreground">{'Atualizado às ' + cashClock(overview.updatedAt)}</span>}
        <Button type="button" variant="outline" className="h-10 gap-2" disabled={loading || busy} onClick={() => { setNotice(''); void load(true); }}>
          <RefreshCw className={'size-4 ' + (loading ? 'animate-spin' : '')} aria-hidden="true" />Atualizar</Button>
      </div>
    </div>

    {notice && <p role="status" className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
      <CircleCheck className="size-4" aria-hidden="true" />{notice}</p>}
    {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">
      <span className="flex items-center gap-2"><TriangleAlert className="size-4 text-destructive" aria-hidden="true" />{error}</span>
      {!overview && <Button variant="outline" size="sm" onClick={() => void load(false)}>Tentar novamente</Button>}
    </div>}
    {!overview && !error && <p role="status" className="text-sm text-muted-foreground">Carregando o caixa…</p>}

    {overview && <CashClosingView overview={overview} filter={filter} query={query} expanded={expanded} details={details}
      canVoid={canVoid} busy={busy} onFilter={setFilter} onQuery={setQuery}
      onToggle={toggle}
      onOpenReceive={openReceive} onReceive={receive} onVoid={voidReceipt} />}
  </div>;
}
