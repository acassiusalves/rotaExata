'use client';
// Aba Recebimentos do fechamento de caixa: o que o financeiro recebeu no período, inclusive os desfeitos (riscados, com quem
// desfez e o motivo), com Desfazer só para admin e sócio. CashReceiptsView recebe os dados prontos (os testes usam dados de
// exemplo); CashReceiptsTab lê a página do servidor.
import { CashDriverSelect, CashPeriodFilter } from '@/components/earnings/cash-period-filter';
import type { CashPostResult } from '@/components/earnings/cash-receive-dialog';
import {
  CASH_ENDPOINT, CashListError, CashPager, Chip, StaleNotice, StatCard, useCashList, type CashListState, type CashRequest,
} from '@/components/earnings/cash-shared';
import { VoidReceiptDialog } from '@/components/earnings/cash-void-dialog';
import { displayCents } from '@/lib/driver-statement';
import type { CashListReceipt, CashOverview, CashReceiptsPage } from '@/lib/earnings/cash-contract';
import { cashListQuery, cashListWindow, emptyCashReceipts, type CashListFilters, type CashPeriod } from '@/lib/earnings/cash-period';
import { cashCount, cashDayLabel, cashListTexts, cashPeriodProblems, cashReceiptBy, cashVoidNote } from '@/lib/earnings/cash-text';

type VoidAction = { canVoid: boolean; busy: boolean; onVoid: (receiptId: string, reason: string) => Promise<CashPostResult> };

function ReceiptRow({ receipt, canVoid, busy, onVoid }: VoidAction & { receipt: CashListReceipt }) {
  const voided = !!receipt.voidedAt;
  return <tr data-receipt={receipt.id} className={'border-b' + (voided ? ' text-muted-foreground' : '')}>
    <td className={'whitespace-nowrap px-4 py-3' + (voided ? ' line-through' : '')}>{cashDayLabel(receipt.receivedOn)}</td>
    <td className="px-3 py-3 font-medium">{receipt.driverName}</td>
    <td className={'whitespace-nowrap px-3 py-3 text-right tabular-nums' + (voided ? ' line-through' : ' font-semibold')}>{displayCents(receipt.cents)}</td>
    <td className="whitespace-nowrap px-3 py-3 text-muted-foreground">{cashReceiptBy(receipt)}</td>
    <td className="max-w-64 px-3 py-3 text-xs text-muted-foreground">
      {voided && <p>{cashVoidNote(receipt)}</p>}
      {receipt.note ? <p className={'whitespace-pre-line' + (voided ? ' mt-0.5' : '')}>{receipt.note}</p> : !voided && '—'}
    </td>
    <td className="px-3 py-3">{voided ? <Chip tone="red">Desfeito</Chip> : <Chip tone="green">Ativo</Chip>}</td>
    <td className="px-3 py-3 text-right">{canVoid && !voided && <VoidReceiptDialog receipt={receipt} busy={busy} onVoid={onVoid} className="h-8" />}</td>
  </tr>;
}

export function CashReceiptsView({ overview, filters, list, canVoid, busy, onPeriod, onDriver, onPage, onVoid, onRetry }: VoidAction & {
  overview: CashOverview; filters: CashListFilters; list: CashListState<CashReceiptsPage>;
  onPeriod: (period: CashPeriod) => void; onDriver: (driverId: string | null) => void; onPage: (page: number) => void; onRetry?: () => void;
}) {
  const { page, loading, error } = list;
  // "Ainda a repassar" é o de hoje, da visão que a tela já tem (do entregador escolhido, se houver).
  const scope = filters.driverId ? overview.drivers.filter(driver => driver.driverId === filters.driverId) : overview.drivers;
  const owing = scope.filter(driver => driver.pendingCents > 0);
  const owingCents = owing.reduce((sum, driver) => sum + driver.pendingCents, 0);
  return <>
    <div className="flex flex-wrap items-center gap-3">
      <CashPeriodFilter period={filters.period} startDay={overview.startDay} today={overview.today} onChange={onPeriod} />
      <CashDriverSelect drivers={overview.drivers} driverId={filters.driverId} onChange={onDriver} />
    </div>
    <CashListError message={error} onRetry={onRetry} />
    {!page && loading && <p role="status" className="text-sm text-muted-foreground">Carregando os recebimentos…</p>}
    {page && <div aria-busy={loading} className={'flex flex-col gap-5 transition-opacity ' + (loading ? 'opacity-60' : '')}>
      {page.stale && <StaleNotice />}
      <div className="grid gap-4 md:grid-cols-3">
        <StatCard title="Recebido no período" value={displayCents(page.activeCents)}
          hint={page.activeCount ? cashCount(page.activeCount, 'recebimento confirmado', 'recebimentos confirmados') : 'Nenhum recebimento confirmado'} />
        <StatCard title="Ainda a repassar" value={displayCents(owingCents)}
          hint={owing.length ? 'hoje, de ' + cashCount(owing.length, 'entregador', 'entregadores') : 'Nada a repassar hoje'} />
        <StatCard title="Desfeitos no período" value={page.voidedCount} hint="não contam no recebido" />
      </div>
      <section aria-label="Recebimentos" className="rounded-lg border bg-card shadow-sm">
        {page.rows.length > 0 ? <div className="relative overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-muted-foreground">
              <th className="h-11 px-4 font-medium">Data do recebimento</th><th className="h-11 px-3 font-medium">Entregador</th>
              <th className="h-11 px-3 text-right font-medium">Valor</th><th className="h-11 px-3 font-medium">Confirmado por</th>
              <th className="h-11 px-3 font-medium">Observação</th><th className="h-11 px-3 font-medium">Situação</th>
              <th className="h-11 px-3"><span className="sr-only">Ações</span></th>
            </tr></thead>
            <tbody>{page.rows.map(receipt => <ReceiptRow key={receipt.id} receipt={receipt} canVoid={canVoid} busy={busy} onVoid={onVoid} />)}</tbody>
          </table>
        </div> : <p className="p-6 text-sm text-muted-foreground">{cashListTexts.noReceipts}</p>}
        <CashPager page={page.page} pageSize={page.pageSize} total={page.total} shown={page.rows.length} one="recebimento" many="recebimentos"
          disabled={loading} onPage={onPage} />
      </section>
    </div>}
  </>;
}

export function CashReceiptsTab({ request, message, overview, filters, onChange, refresh, canVoid, busy, onVoid }: VoidAction & {
  request: CashRequest; message: (error: unknown) => string; overview: CashOverview; filters: CashListFilters;
  onChange: (change: Partial<CashListFilters>) => void;
  // Muda depois de confirmar ou desfazer um recebimento e no Atualizar: a página é relida.
  refresh: number;
}) {
  // O período é cortado antes de pedir, como na aba Entregas.
  const info = cashListWindow(filters.period, overview.startDay, overview.today);
  const path = info.empty || info.tooLong ? null : CASH_ENDPOINT + '?' + cashListQuery({
    lista: 'recebimentos', range: info.range, page: filters.receiptsPage, driverId: filters.driverId, situacao: filters.situacao, search: '',
  });
  const [state, retry] = useCashList<CashReceiptsPage>(request, path, refresh, message);
  const list = info.empty ? { page: emptyCashReceipts(info.range, overview.startDay), loading: false, error: '' }
    : info.tooLong ? { page: null, loading: false, error: cashPeriodProblems.too_long } : state;
  return <CashReceiptsView overview={overview} filters={filters} list={list} canVoid={canVoid} busy={busy} onVoid={onVoid}
    onPeriod={period => onChange({ period })} onDriver={driverId => onChange({ driverId })} onPage={page => onChange({ receiptsPage: page })}
    onRetry={path ? retry : undefined} />;
}
