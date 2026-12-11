import { displayCents } from '@/lib/driver-statement';
import type { CashDriverCash } from '@/lib/earnings/cash-contract';
import { cashByDay, cashDayLabel, collectionState, driverCashCreditLabel, pendingSummary } from '@/lib/earnings/cash-text';
import { lastReceiptText } from './cash-card';
import { StateChip } from './earnings-ui';

export function CashView({ cash }: { cash: CashDriverCash }) {
  const days = cashByDay(cash.collections);
  const pending = cash.collections.filter(item => item.coveredCents < item.cents);
  const oldest = pending.reduce<string | null>((day, item) => day === null || item.routeDay < day ? item.routeDay : day, null);
  const last = lastReceiptText(cash);
  const settled = cash.openCents === 0 && cash.creditCents === 0;
  const creditOnly = cash.openCents === 0 && cash.creditCents > 0;
  return <div className="space-y-4">
    <h1 className="text-xl font-semibold tracking-tight text-foreground">Dinheiro das entregas</h1>
    <section className="rounded-2xl border bg-background p-4" aria-label="Total a repassar">
      {settled ? <p className="text-2xl font-bold text-foreground">Tudo repassado</p> : <>
        <p className="text-xs text-muted-foreground">{creditOnly ? 'Crédito' : 'A repassar'}</p>
        <p className="mt-1 text-3xl font-bold tabular-nums text-foreground">{displayCents(creditOnly ? cash.creditCents : cash.openCents)}</p>
      </>}
      {!creditOnly && pending.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{pendingSummary(pending.length, oldest)}</p>}
      {cash.creditCents > 0 && <p className="mt-1 text-xs text-muted-foreground">{driverCashCreditLabel(cash.creditCents)}</p>}
      {last && <p className="mt-1 text-xs text-muted-foreground">{last}</p>}
      <p className="mt-3 text-sm text-foreground">Repasse o dinheiro ao financeiro. Quando ele confirmar, a entrega aparece como repassada.</p>
    </section>
    <section className="space-y-3" aria-label="Entregas por dia">
      {days.length === 0 && <p className="rounded-2xl border bg-background p-4 text-sm text-muted-foreground">Nenhuma entrega em dinheiro nos últimos 60 dias.</p>}
      {days.map(group => <div key={group.day} className="rounded-2xl border bg-background px-4">
        <h2 className="pt-4 text-xs font-semibold text-muted-foreground">
          {cashDayLabel(group.day) + ' · ' + displayCents(group.items.reduce((sum, item) => sum + item.cents, 0))}
        </h2>
        <ul className="divide-y">
          {group.items.map(item => {
            const state = collectionState(item);
            return <li key={item.stopKey} className="flex items-start justify-between gap-3 py-3 text-sm">
              <span className="min-w-0">
                <span className="block font-medium text-foreground">{item.orderNumber ? 'Pedido ' + item.orderNumber : 'Entrega'}</span>
                {item.customerName && <span className="block truncate text-xs text-muted-foreground">{item.customerName}</span>}
                <span className="mt-1 block"><StateChip label={state.label} tone={state.tone} /></span>
              </span>
              <span className="shrink-0 font-semibold tabular-nums text-foreground">{displayCents(item.cents)}</span>
            </li>;
          })}
        </ul>
      </div>)}
    </section>
    {cash.receipts.length > 0 && <section className="rounded-2xl border bg-background px-4 pb-1" aria-label="Repasses confirmados">
      <h2 className="pt-4 text-xs font-semibold text-muted-foreground">Repasses confirmados</h2>
      <ul className="divide-y">
        {cash.receipts.map((receipt, index) => <li key={index} className="flex items-center justify-between gap-3 py-3 text-sm">
          <span className="text-foreground">{cashDayLabel(receipt.receivedOn)}</span>
          <span className="font-semibold tabular-nums text-foreground">{displayCents(receipt.cents)}</span>
        </li>)}
      </ul>
    </section>}
  </div>;
}
