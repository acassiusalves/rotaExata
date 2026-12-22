'use client';

import { useState, type FormEvent } from 'react';
import { ArrowRight, Info, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { displayCents } from '@/lib/driver-statement';
import { defaultBrlInput, parseBrlInput } from '@/lib/earnings/currency-input';
import { MAX_MANUAL_FEE_CENTS, stopFee, weeklyFeeMode, type WeeklyPolicy, type WeeklyStopResult } from '@/lib/earnings/weekly';
import type { WeeklyCommand, WeeklyDriverView } from '@/lib/earnings/weekly-contract';
import { parseReaisToCents } from '@/lib/earnings/weekly-money';
import { weeklyDayLabel } from './weekly-statement-view';
import { feeSourceLabel } from './weekly-stop-situation';

const options = {
  replace: { label: 'Valor final', reason: 'Correção do valor do frete', save: 'Salvar ajuste' },
  attempt: { label: 'Frete da tentativa', reason: 'Tentativa com ida ao local', save: 'Incluir tentativa' },
  redelivery: { label: 'Frete da reentrega', reason: 'Nova viagem para concluir a entrega', save: 'Adicionar frete da reentrega' },
  unconfirmed: { label: 'Frete desta parada', reason: 'Entrega confirmada fora do app', save: 'Incluir frete' },
  no_visit: { label: 'Frete desta parada', reason: 'Frete combinado com o entregador', save: 'Incluir frete' },
  no_order: { label: 'Frete desta parada', reason: 'Coleta ou serviço avulso', save: 'Incluir frete' },
};
// Lançamentos fora do cálculo: o motivo é escolhido por quem lança, nunca vem marcado.
const asksReason = ['unconfirmed', 'redelivery', 'no_visit', 'no_order'];

export function WeeklyFeeDialog({ stop, driver, policy, send, busy, error, onDone }: {
  stop: WeeklyStopResult; driver: WeeklyDriverView; policy: WeeklyPolicy; busy: boolean; error: string;
  send: (command: WeeklyCommand) => Promise<boolean>; onDone: () => void;
}) {
  const mode = weeklyFeeMode(stop);
  const existing = mode === 'replace' ? driver.marks.find(mark => mark.stopKey === stop.stopKey) : driver.credits?.[stop.stopKey];
  const manual = existing?.manualFeeCents != null;
  const suggestion = mode === 'attempt' || mode === 'redelivery' ? stopFee(stop, policy).cents : mode === 'replace' ? stop.feeCents : null;
  const previousReason = manual ? existing.reason : '';
  const [value, setValue] = useState(() => defaultBrlInput(existing?.manualFeeCents ?? suggestion ?? undefined));
  const [reason, setReason] = useState(() => {
    if (previousReason) return mode && previousReason === options[mode].reason ? 'preset' : 'other';
    return mode && asksReason.includes(mode) ? '' : 'preset';
  });
  const [detail, setDetail] = useState(previousReason);
  const [problem, setProblem] = useState('');
  if (!mode) return null;

  const config = options[mode];
  const cents = parseReaisToCents(value) ?? parseBrlInput(value);
  const valid = cents !== undefined && cents <= MAX_MANUAL_FEE_CENTS && (mode === 'replace' || cents > 0);
  const related = driver.relatedFees?.[stop.stopKey];
  const others = related?.items ?? [];
  const primary = others.find(item => !item.extra);
  const prior = stop.feeCents ?? 0;
  const remaining = others.reduce((total, item) => total + (item.feeCents ?? 0), 0);
  const delta = valid ? cents - prior : 0;
  const missingPrimary = mode === 'redelivery' && !primary;
  const blocked = missingPrimary || (mode === 'unconfirmed' && (!!primary || stop.classification === 'paid_elsewhere'));
  const info = missingPrimary ? 'Não foi possível identificar o frete principal. Atualize o fechamento e confira o pedido.'
    : blocked ? 'O pedido já tem frete em outra parada. Confira o lançamento para evitar duplicidade.'
    : mode === 'redelivery' ? 'Confirme o adicional apenas se houve outra viagem. O valor será somado ao frete principal, sem alterar a diária ou o bônus.'
    : mode === 'attempt' ? (primary ? '' : 'Confira o frete em outro fechamento. ') + 'O frete da tentativa é adicional. A falha continua na meta do bônus.'
    : mode === 'no_visit' ? (stop.wentToLocation === null ? 'O entregador não informou se foi até o local.' : 'A parada está sem ida ao local.')
      + ' Se ele foi, corrija em Ajustar parada e o frete sai pela tabela. O valor daqui é avulso: a falha continua na meta do bônus.'
    : mode === 'no_order' ? 'Parada sem número de pedido. O frete é avulso e não muda a diária nem a meta do bônus.'
      : mode === 'unconfirmed' ? 'Ajuste só o frete. A entrega continua sem baixa na rota e fora da meta do bônus.'
        : 'O valor substitui o frete desta parada. A distância e os demais pedidos permanecem iguais.';
  async function save(amount: number | null, why: string) {
    if (busy || !mode) return;
    setProblem('');
    if (await send({
      action: 'set_fee', weekStart: driver.statement.weekStart, sourceUid: driver.sourceUid,
      stopKey: stop.stopKey, mode, cents: amount, reason: why,
      expectedOrder: stop.orderKey, expectedFee: stop.feeCents, expectedUpdatedAt: existing?.updatedAt ?? null,
      expectedRelated: related?.version,
    })) onDone();
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked) return;
    if (!valid) { setProblem('Informe um valor entre ' + (mode === 'replace' ? 'R$ 0,00' : 'R$ 0,01') + ' e ' + displayCents(MAX_MANUAL_FEE_CENTS) + '.'); return; }
    const why = reason === 'preset' ? config.reason : reason === 'other' ? detail.trim() : '';
    if (!why) { setProblem('Informe o motivo do ajuste.'); return; }
    void save(cents, why);
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onDone(); }}>
    <DialogContent className="max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-lg overflow-y-auto rounded-lg">
      <DialogHeader className="text-left">
        <DialogTitle>{mode === 'redelivery' ? 'Frete da reentrega' : 'Ajustar frete'} · {stop.orderNumber ?? 'parada sem número'}</DialogTitle>
        <DialogDescription>{driver.name} · {weeklyDayLabel(stop.routeDate)}{stop.routeCode && ' · ' + stop.routeCode}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} onChange={() => setProblem('')} noValidate className="space-y-4 text-sm">
        <div className={'space-y-2 rounded-lg p-3 ' + (others.length || blocked ? 'bg-amber-50 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100' : 'bg-primary/5')}>
          {others.map((fee, index) => <p key={index}><strong>{fee.extra ? 'Adicional' : 'Frete principal'}</strong>
            <span className="block tabular-nums">{feeSourceLabel(fee)}</span></p>)}
          <p className="flex gap-2"><Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{info}</p>
        </div>
        {!blocked && <>
          <div className="grid gap-3 sm:grid-cols-[9rem_1fr]">
            <label className="flex flex-col gap-1.5 font-medium">{config.label}
              <span className="relative">
                <span aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">R$</span>
                <Input className="pl-10 tabular-nums" inputMode="decimal" placeholder="0,00" value={value}
                  onChange={event => setValue(event.target.value)} onFocus={event => event.target.select()} autoFocus disabled={busy} />
              </span>
            </label>
            <label className="flex min-w-0 flex-col gap-1.5 font-medium">Motivo
              <select className="h-10 w-full rounded-md border border-input bg-background px-2 font-normal" disabled={busy}
                value={reason} onChange={event => setReason(event.target.value)}>
                {asksReason.includes(mode) && <option value="">Selecione o motivo</option>}
                <option value="preset">{config.reason}</option>
                <option value="other">Outro motivo</option>
              </select>
            </label>
          </div>
          {reason === 'other' && <Input aria-label="Descreva o motivo" placeholder="Descreva o motivo" maxLength={600}
            disabled={busy} value={detail} onChange={event => setDetail(event.target.value)} />}
          <div aria-live="polite" className="flex flex-wrap items-center gap-2 tabular-nums">
            <span className="text-muted-foreground">{mode === 'no_order' || (mode === 'attempt' && !primary) ? 'Nesta parada' : 'Total de fretes do pedido'}</span>
            {stop.feeCents === null || others.some(item => item.feeCents === null) ? 'A confirmar' : displayCents(prior + remaining)}
            {valid && <><ArrowRight aria-hidden="true" className="size-4" /><strong>{displayCents(cents + remaining)}{others.some(item => item.feeCents === null) && ' + frete a confirmar'}</strong>
              {delta !== 0 && stop.feeCents !== null && <span className="font-medium text-primary">({delta > 0 ? '+' : '−'}{displayCents(Math.abs(delta))})</span>}</>}
          </div>
        </>}
        {(problem || error) && <p role="alert" className="text-destructive">{problem || error}</p>}
        {manual && <Button type="button" variant="link" className="h-auto gap-1 p-0" disabled={busy}
          onClick={() => void save(null, 'Retorno ao cálculo automático')}>
          <Undo2 aria-hidden="true" className="size-4" />Voltar ao cálculo automático
        </Button>}
        <DialogFooter className="gap-2">
          <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
          {!blocked && <Button type="submit" disabled={busy}>{manual ? 'Salvar ajuste' : config.save}</Button>}
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
