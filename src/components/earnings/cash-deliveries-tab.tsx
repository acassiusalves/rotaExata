'use client';
// Aba Entregas do fechamento de caixa: cada entrega em dinheiro do período, em aberto ou repassada, agrupada por dia, com os
// totais do período, os chips de situação e a paginação. CashDeliveriesView recebe os dados prontos (os testes usam dados de
// exemplo); CashDeliveriesTab lê a página do servidor.
import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { CashDriverSelect, CashPeriodFilter } from '@/components/earnings/cash-period-filter';
import {
  CASH_ENDPOINT, CashListError, CashPager, Chip, FilterChip, StaleNotice, StatCard, useCashList, type CashListState, type CashRequest,
} from '@/components/earnings/cash-shared';
import { displayCents } from '@/lib/driver-statement';
import type { CashDeliveriesPage, CashListDelivery, CashOverview } from '@/lib/earnings/cash-contract';
import {
  cashListQuery, cashListWindow, emptyCashDeliveries, type CashListFilters, type CashPeriod, type CashSituation,
} from '@/lib/earnings/cash-period';
import { cashByDay, cashCount, cashDayLabel, cashListTexts, cashPeriodProblems, collectionState, type CashDay } from '@/lib/earnings/cash-text';

const situations: { value: CashSituation; label: string; count: keyof CashDeliveriesPage['counts'] }[] = [
  { value: 'aberto', label: 'Em aberto', count: 'open' },
  { value: 'repassado', label: 'Repassadas', count: 'settled' },
  { value: 'todas', label: 'Todas', count: 'all' },
];

function Code({ children }: { children: string }) {
  return <span className="whitespace-nowrap rounded-md border px-2 py-0.5 font-mono text-xs">{children}</span>;
}

function DeliveryDay({ day, onDriver }: { day: CashDay<CashListDelivery>; onDriver: (driverId: string) => void }) {
  return <>
    <tr className="border-b bg-muted/40"><td colSpan={6} className="px-4 py-2 font-semibold">{cashDayLabel(day.day)}</td></tr>
    {day.items.map(item => {
      const state = collectionState(item);
      return <tr key={item.stopKey} data-stop={item.stopKey} className="border-b">
        <td className="px-4 py-2.5">
          <button type="button" data-driver-id={item.driverId} title={'Ver só as entregas de ' + item.driverName}
            className="text-left font-medium hover:underline" onClick={() => onDriver(item.driverId)}>{item.driverName}</button>
        </td>
        <td className="px-3 py-2.5">{item.routeCode ? <Code>{item.routeCode}</Code> : <span className="text-muted-foreground">—</span>}</td>
        <td className="px-3 py-2.5"><Code>{item.orderNumber ?? 'sem pedido'}</Code></td>
        <td className="px-3 py-2.5">{item.customerName ?? '—'}</td>
        <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{displayCents(item.cents)}</td>
        <td className="px-3 py-2.5"><Chip tone={state.tone}>{state.label}</Chip></td>
      </tr>;
    })}
  </>;
}

function DeliveriesTable({ rows, onDriver }: { rows: CashListDelivery[]; onDriver: (driverId: string) => void }) {
  return <div className="relative overflow-x-auto">
    <table className="w-full text-sm">
      <thead><tr className="border-b text-left text-muted-foreground">
        <th className="h-11 px-4 font-medium">Entregador</th><th className="h-11 px-3 font-medium">Rota</th>
        <th className="h-11 px-3 font-medium">Pedido</th><th className="h-11 px-3 font-medium">Cliente</th>
        <th className="h-11 px-3 text-right font-medium">Dinheiro</th><th className="h-11 px-3 font-medium">Situação</th>
      </tr></thead>
      <tbody>{cashByDay(rows).map(day => <DeliveryDay key={day.day} day={day} onDriver={onDriver} />)}</tbody>
    </table>
  </div>;
}

export function CashDeliveriesView({ overview, filters, list, onPeriod, onDriver, onSituacao, onSearch, onPage, onRetry }: {
  overview: CashOverview; filters: CashListFilters; list: CashListState<CashDeliveriesPage>;
  onPeriod: (period: CashPeriod) => void; onDriver: (driverId: string | null) => void; onSituacao: (situacao: CashSituation) => void;
  onSearch: (search: string) => void; onPage: (page: number) => void; onRetry?: () => void;
}) {
  const { page, loading, error } = list;
  return <>
    <div className="flex flex-wrap items-center gap-3">
      <CashPeriodFilter period={filters.period} startDay={overview.startDay} today={overview.today} onChange={onPeriod} />
      <CashDriverSelect drivers={overview.drivers} driverId={filters.driverId} onChange={onDriver} />
      <div className="relative w-full sm:ml-auto sm:w-64">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input value={filters.search} onChange={event => onSearch(event.target.value)} maxLength={100} placeholder="Buscar pedido ou cliente"
          aria-label="Buscar pedido ou cliente" className="h-10 pl-9" />
      </div>
    </div>
    <CashListError message={error} onRetry={onRetry} />
    {!page && loading && <p role="status" className="text-sm text-muted-foreground">Carregando as entregas…</p>}
    {page && <div aria-busy={loading} className={'flex flex-col gap-5 transition-opacity ' + (loading ? 'opacity-60' : '')}>
      {page.stale && <StaleNotice />}
      <div className="grid gap-4 md:grid-cols-3">
        <StatCard title="Em aberto no período" value={displayCents(page.openCents)}
          hint={page.counts.open ? cashCount(page.counts.open, 'entrega', 'entregas') : 'Nenhuma entrega em aberto'} />
        <StatCard title="Repassado no período" value={displayCents(page.settledCents)}
          hint={page.counts.settled ? cashCount(page.counts.settled, 'entrega quitada', 'entregas quitadas') : 'Nenhuma entrega quitada'} />
        <StatCard title="Total recebido em dinheiro" value={displayCents(page.collectedCents)}
          hint={page.deliveries ? cashCount(page.deliveries, 'entrega', 'entregas') + ' de ' + cashCount(page.drivers, 'entregador', 'entregadores') : 'Nenhuma entrega no período'} />
      </div>
      <section aria-label="Entregas" className="rounded-lg border bg-card shadow-sm">
        <div role="group" aria-label="Filtrar entregas por situação" className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <span className="mr-1 text-xs text-muted-foreground">Situação:</span>
          {situations.map(item => <FilterChip key={item.value} active={filters.situacao === item.value} label={item.label + ' ' + page.counts[item.count]}
            onClick={() => onSituacao(item.value)} />)}
        </div>
        {page.rows.length > 0 ? <DeliveriesTable rows={page.rows} onDriver={onDriver} />
          : <p className="p-6 text-sm text-muted-foreground">{cashListTexts.noDeliveries}</p>}
        <CashPager page={page.page} pageSize={page.pageSize} total={page.total} shown={page.rows.length} one="entrega" many="entregas"
          disabled={loading} onPage={onPage} />
      </section>
    </div>}
  </>;
}

export function CashDeliveriesTab({ request, message, overview, filters, onChange, refresh }: {
  request: CashRequest; message: (error: unknown) => string; overview: CashOverview; filters: CashListFilters;
  onChange: (change: Partial<CashListFilters>) => void;
  // Muda depois de confirmar ou desfazer um recebimento e no Atualizar: a página é relida.
  refresh: number;
}) {
  // A busca vai ao servidor depois de uma pausa na digitação.
  const [search, setSearch] = useState(filters.search);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(filters.search), 350);
    return () => clearTimeout(timer);
  }, [filters.search]);
  // O período é cortado aqui, antes de pedir: o servidor recusa mais de 93 dias nas datas pedidas, e período todo antes do
  // início do controle não tem o que pedir.
  const info = cashListWindow(filters.period, overview.startDay, overview.today);
  const path = info.empty || info.tooLong ? null : CASH_ENDPOINT + '?' + cashListQuery({
    lista: 'entregas', range: info.range, page: filters.deliveriesPage, driverId: filters.driverId, situacao: filters.situacao, search,
  });
  const [state, retry] = useCashList<CashDeliveriesPage>(request, path, refresh, message);
  const list = info.empty ? { page: emptyCashDeliveries(info.range, overview.startDay), loading: false, error: '' }
    : info.tooLong ? { page: null, loading: false, error: cashPeriodProblems.too_long } : state;
  return <CashDeliveriesView overview={overview} filters={filters} list={list}
    onPeriod={period => onChange({ period })} onDriver={driverId => onChange({ driverId })} onSituacao={situacao => onChange({ situacao })}
    onSearch={text => onChange({ search: text })} onPage={page => onChange({ deliveriesPage: page })} onRetry={path ? retry : undefined} />;
}
