'use client';
// Coluna "Situação" da conferência: o status da entrega vira um botão que abre os detalhes da tentativa
// (motivo, ida ao local, taxa, meta, observação, fotos e saída da rota). Na célula ficam só os avisos que pedem ação.
import { useState, type ReactNode } from 'react';
import { ChevronRight, CircleCheck, CircleDashed, CircleX, ExternalLink, MessageSquare, Route } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { displayCents } from '@/lib/driver-statement';
import { weekdayName, type WeeklyStopResult } from '@/lib/earnings/weekly';
import { weeklyStopFacts, weeklyStopSituation, type WeeklyFeeSource, type WeeklyMark, type WeeklyStopDetail, type WeeklyStopSituation } from '@/lib/earnings/weekly-contract';
import { weeklyDayLabel } from './weekly-statement-view';

const badgeTone: Record<WeeklyStopSituation['outcome'], string> = {
  delivered: 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-200 dark:hover:bg-emerald-900',
  failed: 'bg-red-50 text-red-800 hover:bg-red-100 dark:bg-red-950 dark:text-red-200 dark:hover:bg-red-900',
  open: 'bg-muted text-muted-foreground hover:bg-muted/70',
};
const badgeIcon = { delivered: CircleCheck, failed: CircleX, open: CircleDashed } as const;
const pendingFeeText: Record<string, string> = { missing_distance: 'Distância a medir', city_not_in_policy: 'Cidade fora da tabela' };
const moment = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function when(iso: string | null) {
  return iso ? moment.format(new Date(iso)).replace(', ', ' às ') : null;
}

// Avisos que o financeiro precisa resolver antes de fechar: continuam visíveis na linha.
export function feeSourceLabel(fee: WeeklyFeeSource, compact = false) {
  return [weeklyDayLabel(fee.routeDate), compact ? fee.driverName.split(' ')[0] : fee.driverName,
    compact ? null : fee.routeCode, fee.feeCents == null ? 'A confirmar' : displayCents(fee.feeCents)].filter(Boolean).join(' · ');
}

export function stopAttention(stop: WeeklyStopResult, primary?: WeeklyFeeSource): string[] {
  return [
    stop.cancelled ? 'Cancelada pelo financeiro' : null,
    stop.classification === 'paid_elsewhere' ? (primary ? 'Frete em ' + feeSourceLabel(primary, true)
      : stop.paidElsewhereOn ? 'Frete em ' + weeklyDayLabel(stop.paidElsewhereOn) : 'Frete em outro fechamento') : null,
    stop.classification === 'manual_redelivery' ? 'Adicional de reentrega' : null,
    stop.classification === 'manual_attempt' ? 'Frete da tentativa' : null,
    stop.classification === 'manual_open' ? 'Frete sem baixa' : null,
    stop.classification === 'manual_failure' ? 'Frete sem ida ao local' : null,
    stop.classification === 'manual_service' ? 'Frete avulso' : null,
    stop.classification === 'failure' && stop.unknownVisit ? 'Ida ao local a confirmar' : null,
    stop.payable && stop.feeCents === null ? pendingFeeText[stop.feeReason ?? ''] ?? 'Taxa a confirmar' : null,
    stop.distanceNeedsReview ? 'Distância a conferir' : null,
  ].filter((item): item is string => !!item);
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid grid-cols-[8.5rem_1fr] gap-3 border-t py-2.5 first:border-t-0">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="min-w-0">{children}</dd>
  </div>;
}

function Photo({ url, label }: { url: string; label: string }) {
  return <a href={url} target="_blank" rel="noreferrer" className="group flex flex-col gap-1.5 text-xs text-muted-foreground">
    {/* eslint-disable-next-line @next/next/no-img-element -- foto do Storage com token na URL, aberta só pelo financeiro */}
    <img src={url} alt={label} className="h-28 w-full rounded-md border object-cover transition-opacity group-hover:opacity-90" />
    <span className="inline-flex items-center gap-1 group-hover:text-foreground">{label}<ExternalLink className="size-3" aria-hidden="true" /></span>
  </a>;
}

export function WeeklyStopSituation({ stop, detail, mark, credit, related, readOnly }: {
  stop: WeeklyStopResult;
  detail: WeeklyStopDetail | undefined;
  mark: WeeklyMark | null;
  credit?: Pick<WeeklyMark, 'reason' | 'updatedAt'>;
  related?: WeeklyFeeSource[];
  readOnly: boolean;
}) {
  const [open, setOpen] = useState(false);
  const situation = weeklyStopSituation(stop);
  const facts = weeklyStopFacts(stop, mark);
  const Icon = badgeIcon[situation.outcome];
  const attention = stopAttention(stop, related?.find(fee => !fee.extra));
  const order = stop.orderNumber ?? 'sem número';
  const recorded = when(detail?.recordedAt ?? null);
  const removed = when(detail?.removedFromRouteAt ?? null);
  const photos = [
    detail?.attemptPhotoUrl ? { url: detail.attemptPhotoUrl, label: 'Foto da tentativa' } : null,
    detail?.deliveryPhotoUrl ? { url: detail.deliveryPhotoUrl, label: 'Foto da entrega' } : null,
  ].filter((item): item is { url: string; label: string } => !!item);

  return <div className="flex flex-col items-start gap-1">
    <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" title="Ver detalhes da entrega"
      aria-label={situation.label + (situation.reason ? ': ' + situation.reason : '') + '. Ver detalhes do pedido ' + order}
      className={'group inline-flex items-center gap-1 rounded-full py-0.5 pl-2 pr-1.5 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 ' + badgeTone[situation.outcome]}>
      <Icon className="size-3" aria-hidden="true" />{situation.label}
      <ChevronRight className="size-3 opacity-50 transition-opacity group-hover:opacity-100" aria-hidden="true" />
    </button>
    {attention.map(item => <span key={item} className="text-[11px] font-medium text-amber-700 dark:text-amber-300">{item}</span>)}

    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Pedido {order}</DialogTitle>
          <DialogDescription>
            {[stop.routeCode, 'rota de ' + weekdayName(stop.routeDate).toLowerCase() + ', ' + weeklyDayLabel(stop.routeDate)].filter(Boolean).join(' · ')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ' + badgeTone[situation.outcome]}>
            <Icon className="size-3.5" aria-hidden="true" />{situation.label}</span>
          {recorded && <span className="text-xs text-muted-foreground">Registrado no app em {recorded}</span>}
        </div>

        <dl className="text-sm">
          {situation.outcome === 'failed' && <Fact label="Motivo">{situation.reason ?? 'Não informado'}</Fact>}
          {facts.visit && <Fact label="Foi até o local">
            <span className={'font-medium ' + (facts.visit.answer === 'Não informado' ? 'text-amber-700 dark:text-amber-300' : '')}>{facts.visit.answer}</span>
            <span className="block text-xs text-muted-foreground">{facts.visit.source}</span>
          </Fact>}
          <Fact label="Frete desta parada">
            {facts.fee.cents !== null
              ? <><span className="font-medium tabular-nums">{displayCents(facts.fee.cents)}</span> <span className="text-muted-foreground">({facts.fee.note})</span></>
              : <span className={facts.fee.note.startsWith('A confirmar') ? 'font-medium text-amber-700 dark:text-amber-300' : ''}>
                {stop.cancelled ? 'Cancelada pelo financeiro' : stop.classification === 'paid_elsewhere' && related?.some(item => !item.extra) ? 'Frete em outra parada' : facts.fee.note}
              </span>}
          </Fact>
          {related?.map((fee, index) => <Fact key={index} label={fee.extra ? 'Adicional' : 'Frete principal'}>{feeSourceLabel(fee)}</Fact>)}
          <Fact label="Meta do bônus">{facts.goal}</Fact>
        </dl>

        {[mark, credit].map((item, index) => item?.reason && <div key={index} className="rounded-md border px-3 py-2 text-sm">
          <p className="text-xs font-medium text-muted-foreground">{index ? 'Ajuste de frete' : 'Ajuste do financeiro'}{item.updatedAt ? ' em ' + when(item.updatedAt) : ''}</p>
          <p className="mt-0.5 whitespace-pre-wrap">{item.reason}</p>
        </div>)}

        {detail?.driverNotes && <p className="flex gap-2 rounded-md bg-muted px-3 py-2 text-sm">
          <MessageSquare className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="whitespace-pre-wrap"><span className="text-muted-foreground">Observação do entregador:</span> {detail.driverNotes}</span>
        </p>}

        {photos.length > 0 && <div className="grid grid-cols-2 gap-3">
          {photos.map(photo => <Photo key={photo.label} url={photo.url} label={photo.label} />)}
        </div>}

        {removed && <p className="flex gap-2 rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
          <Route className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>Tirada da rota em {removed}, depois da tentativa, para uma nova entrega. A tentativa continua neste fechamento.</span>
        </p>}

        {!readOnly && stop.status === 'failed' && <p className="text-xs text-muted-foreground">
          Para mudar a ida ao local ou cancelar a parada, use Ajustar parada no menu da linha.</p>}
      </DialogContent>
    </Dialog>
  </div>;
}
