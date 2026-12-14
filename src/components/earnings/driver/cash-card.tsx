import { Banknote, ChevronRight, CircleCheck } from 'lucide-react';
import { displayCents } from '@/lib/driver-statement';
import type { CashDriverCash } from '@/lib/earnings/cash-contract';
import { cashShortDay, driverCashCreditLabel, pendingSummary } from '@/lib/earnings/cash-text';
import { PlainLink, type LinkLike } from './earnings-ui';

// Último repasse confirmado (o servidor manda do mais novo ao mais antigo).
export function lastReceiptText(cash: Pick<CashDriverCash, 'receipts'>): string | null {
  const last = cash.receipts[0];
  return last ? 'Último repasse confirmado: ' + displayCents(last.cents) + ' em ' + cashShortDay(last.receivedOn) : null;
}

export function CashCard({ cash, Link = PlainLink }: { cash: CashDriverCash; Link?: LinkLike }) {
  const settled = cash.openCents === 0 && cash.creditCents === 0;
  const creditOnly = cash.openCents === 0 && cash.creditCents > 0;
  const pending = cash.collections.filter(item => item.coveredCents < item.cents);
  const oldest = pending.reduce<string | null>((day, item) => day === null || item.routeDay < day ? item.routeDay : day, null);
  const last = lastReceiptText(cash);
  return <section className="rounded-2xl border bg-background p-4" aria-label="Dinheiro das entregas">
    <div className="flex items-start gap-3">
      <span className={'flex size-9 shrink-0 items-center justify-center rounded-full ' + (settled || creditOnly ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700')}>
        {settled || creditOnly ? <CircleCheck className="size-5" aria-hidden="true" /> : <Banknote className="size-5" aria-hidden="true" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{settled ? 'Tudo repassado' : creditOnly ? 'Crédito' : 'Dinheiro a repassar'}</p>
        <p className="mt-0.5 text-2xl font-bold tabular-nums text-foreground">{displayCents(creditOnly ? cash.creditCents : cash.openCents)}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {creditOnly ? driverCashCreditLabel(cash.creditCents) : settled ? 'Você não tem dinheiro a repassar.' : pendingSummary(pending.length, oldest)}
        </p>
        {!creditOnly && cash.creditCents > 0 && <p className="mt-1 text-xs text-muted-foreground">{driverCashCreditLabel(cash.creditCents)}</p>}
        {last && <p className="mt-1 text-xs text-muted-foreground">{last}</p>}
      </div>
    </div>
    <Link href="/driver/earnings/caixa" className="mt-3 flex items-center justify-between border-t pt-3 text-sm font-medium text-primary">
      <span>Ver entregas em dinheiro</span><ChevronRight className="size-4" aria-hidden="true" />
    </Link>
  </section>;
}
