import { Info } from 'lucide-react';
import { displayCents } from '@/lib/driver-statement';
import { dayShortLabel, driverGoalNote, driverStopFacts, feeExplanation, livePending, livePendingExplanation, livePendingFee, livePendingGoalNote, livePendingLabel } from '@/lib/earnings/driver-earnings-text';
import { weeklyStopSituation } from '@/lib/earnings/weekly-contract';
import type { WeeklyRuleDefinition } from '@/lib/earnings/weekly-rule';
import type { WeeklyStopResult } from '@/lib/earnings/weekly';
import { km } from '@/lib/earnings/weekly-format';
import { MoneyRow, StateChip } from './earnings-ui';

const tones = { delivered: 'green', failed: 'red', open: 'gray' } as const;

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex items-start justify-between gap-3 py-3"><span className="font-medium text-foreground">{label}</span><span className="text-right text-foreground">{children}</span></div>;
}

export function StopDetail({ stop, rule, adjustedVisit, live = false }: { stop: WeeklyStopResult; rule: WeeklyRuleDefinition; adjustedVisit: boolean; live?: boolean }) {
  const base = weeklyStopSituation(stop);
  const pending = livePending(stop, live);
  const situation = pending ? { ...base, label: livePendingLabel } : base;
  const facts = driverStopFacts(stop, adjustedVisit);
  const explanation = pending ? { title: livePendingExplanation, hint: null } : feeExplanation(stop, rule);
  const earned = pending ? livePendingFee : stop.payable && stop.feeCents !== null ? displayCents(stop.feeCents) : stop.payable ? 'A confirmar' : 'Sem taxa';
  return <div>
    <h1 className="sr-only">{'Pedido ' + (stop.orderNumber ?? 'Parada ' + stop.sequence)}</h1>
    <section className="rounded-2xl border bg-background p-5" aria-label="Pedido">
      <p className="text-center text-sm text-muted-foreground">Seus ganhos</p>
      <p className="text-center text-4xl font-bold tracking-tight tabular-nums text-foreground">{earned}</p>
      <div className="mt-5 grid grid-cols-2 gap-4 text-sm">
        <div><p className="text-muted-foreground">Distância da loja</p><p className="text-lg font-medium text-foreground">{km(stop.distanceMeters)}</p></div>
        <div><p className="text-muted-foreground">Cidade</p><p className="text-lg font-medium text-foreground">{stop.city ?? '–'}</p></div>
      </div>
      <div className="mt-4 divide-y border-t text-sm">
        <Line label="Situação"><StateChip tone={tones[situation.outcome]} label={situation.label} /></Line>
        {situation.reason && <Line label="Motivo">{situation.reason}</Line>}
        {facts.visit && <Line label="Foi até o local">{facts.visit.answer}<span className="block text-xs text-muted-foreground">{facts.visit.source}</span></Line>}
        <Line label="Data da rota">{dayShortLabel(stop.routeDate)}</Line>
        <Line label="Rota">{stop.routeCode ?? '–'}</Line>
        <Line label="Bairro">{stop.neighborhood ?? '–'}</Line>
        <Line label="Pedido">{stop.orderNumber ?? 'Parada ' + stop.sequence}</Line>
      </div>
    </section>
    <section className="mt-4 rounded-2xl border bg-background p-5 text-sm" aria-label="Como a taxa foi calculada">
      <h2 className="text-base font-semibold">Como a taxa foi calculada</h2>
      <div className="divide-y">
        <MoneyRow label={explanation.title} value={earned} hint={explanation.hint} />
        <MoneyRow label="Seus ganhos" value={earned} strong />
      </div>
      <p className="mt-3 flex gap-2 rounded-xl bg-muted p-3 text-xs text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span>{pending ? livePendingGoalNote : driverGoalNote(stop)}</span></p>
    </section>
  </div>;
}
