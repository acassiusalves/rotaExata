'use client';
// Janela "Confirmar recebimento" do fechamento de caixa: as entregas que estão sendo recebidas (as marcadas, as do dia ou
// todas as em aberto), por dia e com totais, a data do recebimento, a observação e o que fica em aberto depois. Não tem campo
// de valor: o recebimento é a soma das entregas, cada uma pelo que falta dela. A tela abre e fecha a janela.
import { useId, useState, type FormEvent } from 'react';
import { HandCoins } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { displayCents } from '@/lib/driver-statement';
import type { CashDriverDetail, CashDriverRow, CashReceiveInput } from '@/lib/earnings/cash-contract';
import { cashOpenDays, cashReceiveItems, cashRemainingAfter } from '@/lib/earnings/cash-open';
import { cashCount, cashDayLabel, cashMessages, cashRemainingText } from '@/lib/earnings/cash-text';

// Resultado de um envio: a janela mostra a mensagem quando o servidor recusa.
export type CashPostResult = { ok: true } | { ok: false; message: string; code: string | null };
// Conta do entregador pedida pela tela (linha aberta ou janela).
export type CashLedgerState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; detail: CashDriverDetail };
// O que a janela recebe: entregas de um entregador (chaves das paradas) ou todas as que ele tem em aberto.
export type CashReceiving = { driverId: string; stopKeys: string[] | 'all' };
type CashReceiveDriver = Pick<CashDriverRow, 'driverId' | 'name'>;

type FormProps = {
  ledger: CashLedgerState | undefined; startDay: string; today: string; busy: boolean;
  onClose: () => void;
  // "Tentar de novo" quando a conta do entregador não carregou.
  onRetry: () => void;
  post: (command: CashReceiveInput) => Promise<CashPostResult>;
};

// "Depois deste recebimento fica em aberto: <b>Quarta, 09/12 · 2 entregas · R$ 116,90</b>"
function Remaining({ text }: { text: string }) {
  const split = text.indexOf(': ');
  return <p className="rounded-md border border-dashed p-3 text-sm text-foreground">
    {split < 0 ? text : <>{text.slice(0, split + 1)} <b>{text.slice(split + 2)}</b></>}</p>;
}

function ReceiveForm({ receiving, driver, ledger, startDay, today, busy, onClose, onRetry, post }: FormProps & {
  receiving: CashReceiving; driver: CashReceiveDriver;
}) {
  const ids = useId();
  const [receivedOn, setReceivedOn] = useState(today);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  // O mesmo requestId enquanto entregador, entregas, data e observação não mudam: reenviar depois de uma falha de rede não
  // grava duas vezes. Dados diferentes pedem outro id (o banco recusa o mesmo id com outros dados).
  const [attempt, setAttempt] = useState<{ fields: string; requestId: string } | null>(null);
  const detail = ledger?.status === 'ready' ? ledger.detail : null;
  const days = detail ? cashOpenDays(detail.collections) : [];
  const keys = receiving.stopKeys === 'all' ? 'all' as const : new Set(receiving.stopKeys);
  const items = cashReceiveItems(days, keys);
  const total = items.reduce((sum, item) => sum + item.cents, 0);
  // Alguma entrega escolhida deixou de estar em aberto (a conta foi relida): não confirma sem conferir de novo.
  const changed = !!detail && (items.length === 0 || (receiving.stopKeys !== 'all' && items.length !== receiving.stopKeys.length));
  const ready = !!detail && !changed;
  const chosen = days.map(day => ({ ...day, items: day.items.filter(item => keys === 'all' || keys.has(item.stopKey)) }))
    .filter(day => day.items.length > 0);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !ready) return;
    if (!receivedOn || receivedOn < startDay || receivedOn > today) { setProblem(cashMessages.earnings_invalid_cash_date); return; }
    const trimmed = note.trim();
    const fields = JSON.stringify([driver.driverId, items, receivedOn, trimmed]);
    const requestId = attempt?.fields === fields ? attempt.requestId : crypto.randomUUID();
    setAttempt({ fields, requestId });
    setProblem('');
    const result = await post({ kind: 'receive', driverId: driver.driverId, items, receivedOn, note: trimmed || null, requestId });
    if (result.ok) { setAttempt(null); onClose(); return; }
    // O banco já guardou esse id com outros dados: o próximo envio leva outro.
    if (result.code === 'earnings_cash_request_conflict') setAttempt(null);
    setProblem(result.message);
  }

  return <form onSubmit={submit} noValidate className="space-y-4">
    <DialogHeader>
      <DialogTitle>Confirmar recebimento</DialogTitle>
      <DialogDescription>{driver.name + (ready ? ' · ' + cashCount(items.length, 'entrega', 'entregas') + ' · ' + displayCents(total) : '')}</DialogDescription>
    </DialogHeader>
    {!ledger || ledger.status === 'loading'
      ? <p role="status" className="text-sm text-muted-foreground">Carregando as entregas…</p>
      : ledger.status === 'error'
        ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
          <p>{'As entregas não carregaram. ' + ledger.message}</p>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>Tentar de novo</Button>
        </div>
        : changed
          ? <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
            {cashMessages.earnings_cash_pending_changed}</p>
          : <div className="max-h-72 overflow-y-auto rounded-md border text-sm">
            {chosen.map((day, n) => {
              const codes = [...new Set(day.items.map(item => item.routeCode).filter((code): code is string => !!code))];
              return <div key={day.day} className={n ? 'border-t' : ''}>
                <div className="flex items-center justify-between gap-2 bg-muted/60 px-3 py-2">
                  <span className="flex flex-wrap items-center gap-2 font-medium text-foreground">{cashDayLabel(day.day)}
                    {codes.map(code => <span key={code} className="rounded-md border bg-background px-2 py-0.5 font-mono text-xs font-normal">{code}</span>)}</span>
                  <b className="tabular-nums">{displayCents(day.items.reduce((sum, item) => sum + item.dueCents, 0))}</b>
                </div>
                {day.items.map(item => <div key={item.stopKey} className="flex items-center justify-between gap-2 border-t px-3 py-2">
                  <span className="text-foreground"><span className="font-mono text-xs text-muted-foreground">{item.orderNumber ?? 'sem pedido'}</span>
                    {item.customerName ? ' · ' + item.customerName : ''}</span>
                  <span className="tabular-nums text-foreground">{displayCents(item.dueCents)}</span>
                </div>)}
              </div>;
            })}
          </div>}
    <div className="space-y-1.5">
      <Label htmlFor={ids + 'date'}>Data do recebimento</Label>
      <Input id={ids + 'date'} type="date" required min={startDay} max={today} value={receivedOn} onChange={event => setReceivedOn(event.target.value)} disabled={busy} />
    </div>
    <div className="space-y-1.5">
      <Label htmlFor={ids + 'note'}>Observação <span className="font-normal text-muted-foreground">(opcional, só o financeiro vê)</span></Label>
      <Textarea id={ids + 'note'} rows={2} maxLength={300} className="min-h-16" placeholder="Ex.: entregou no fim do turno" value={note}
        onChange={event => setNote(event.target.value)} disabled={busy} />
    </div>
    {ready && <Remaining text={cashRemainingText(cashRemainingAfter(days, keys))} />}
    {problem && !(changed && problem === cashMessages.earnings_cash_pending_changed) && <p role="alert" className="text-sm text-destructive">{problem}</p>}
    <DialogFooter>
      <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
      <Button type="submit" className="gap-1.5" disabled={busy || !ready}><HandCoins className="size-4" aria-hidden="true" />
        {ready ? 'Confirmar ' + displayCents(total) : 'Confirmar'}</Button>
    </DialogFooter>
  </form>;
}

type Shown = { receiving: CashReceiving; driver: CashReceiveDriver; ledger: CashLedgerState | undefined };

export function CashReceiveDialog({ receiving, driver, ledger, ...props }: Omit<FormProps, 'ledger'> & {
  // null: janela fechada. O entregador vem da visão (null se ele saiu dela; a tela então limpa receiving, e a janela não volta
  // sozinha se ele reaparecer).
  receiving: CashReceiving | null; driver: CashReceiveDriver | null; ledger: CashLedgerState | undefined;
}) {
  const current: Shown | null = receiving && driver ? { receiving, driver, ledger } : null;
  // Enquanto a janela some (animação de fechar), ela continua mostrando o que mostrava.
  const [last, setLast] = useState<Shown | null>(null);
  if (current && (last?.receiving !== current.receiving || last.driver !== current.driver || last.ledger !== current.ledger)) setLast(current);
  const shown = current ?? last;
  const target = shown && shown.receiving.driverId + '|' + (shown.receiving.stopKeys === 'all' ? 'all' : shown.receiving.stopKeys.join(','));
  return <Dialog open={current !== null} onOpenChange={next => { if (!next && !props.busy) props.onClose(); }}>
    <DialogContent className="max-h-[90vh] overflow-y-auto">
      {shown && <ReceiveForm key={target} {...props} receiving={shown.receiving} driver={shown.driver} ledger={shown.ledger} />}
    </DialogContent>
  </Dialog>;
}
