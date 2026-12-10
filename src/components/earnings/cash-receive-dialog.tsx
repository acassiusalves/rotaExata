'use client';
// Diálogo "Confirmar recebimento" do fechamento de caixa. O valor vem com o pendente e quita as entregas mais antigas primeiro
// (a conta é do banco); o resumo ao vivo usa as entregas da conta do entregador, na ordem do abatimento.
import { useId, useState, type FormEvent } from 'react';
import { HandCoins } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { displayCents } from '@/lib/driver-statement';
import type { CashDriverDetail, CashDriverRow, CashReceiveInput } from '@/lib/earnings/cash-contract';
import { cashMessages, receiveSummary } from '@/lib/earnings/cash-text';
import { defaultBrlInput } from '@/lib/earnings/currency-input';
import { parseReaisToCents } from '@/lib/earnings/weekly-money';

// Resultado de um envio: o diálogo mostra a mensagem quando o servidor recusa.
export type CashPostResult = { ok: true } | { ok: false; message: string; code: string | null };
// Conta do entregador pedida pela tela (linha aberta ou diálogo).
export type CashLedgerState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; detail: CashDriverDetail };

// Quais entregas o valor digitado quita e quanto fica a repassar. Sem a conta do entregador (erro ao ler), mostra o erro e
// deixa tentar de novo; o recebimento pode ser confirmado mesmo assim, porque o servidor confere o pendente.
export function ReceiveSummary({ ledger, pendingCents, cents, onRetry }: {
  ledger: CashLedgerState | undefined; pendingCents: number; cents: number | null; onRetry?: () => void;
}) {
  if (cents !== null && cents > pendingCents) return <p className="text-sm text-destructive">{cashMessages.earnings_cash_amount_too_high}</p>;
  if (ledger?.status === 'error') return <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
    <p>{'As entregas não carregaram. ' + ledger.message}</p>
    {onRetry && <Button type="button" variant="outline" size="sm" onClick={onRetry}>Tentar de novo</Button>}
  </div>;
  if (cents === null || cents < 1) return null;
  if (!ledger || ledger.status === 'loading') return <p role="status" className="text-xs text-muted-foreground">Carregando as entregas…</p>;
  if (ledger.detail.pendingCents !== pendingCents) return <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
    {cashMessages.earnings_cash_pending_changed}</p>;
  const summary = receiveSummary(ledger.detail.collections, pendingCents, cents);
  if (!summary) return null;
  return <div aria-live="polite" className={summary.full
    ? 'rounded-md bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100'
    : 'rounded-md border border-dashed p-3 text-sm'}>
    <p className="font-medium">{summary.settled}</p>
    <p className="text-xs">{summary.remaining}</p>
  </div>;
}

export function CashReceiveDialog({ driver, ledger, startDay, today, busy, onOpen, post }: {
  driver: CashDriverRow; ledger: CashLedgerState | undefined; startDay: string; today: string; busy: boolean;
  // Abrir (ou "Tentar de novo" no resumo) pede a conta do entregador, se a tela ainda não tem ou deu erro.
  onOpen: () => void; post: (command: CashReceiveInput) => Promise<CashPostResult>;
}) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(() => defaultBrlInput(driver.pendingCents));
  const [receivedOn, setReceivedOn] = useState(today);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  // O mesmo requestId enquanto os campos não mudam: reenviar depois de uma falha de rede é idempotente no servidor.
  // Campos diferentes pedem outro id (o banco recusa o mesmo id com outros dados).
  const [attempt, setAttempt] = useState<{ fields: string; requestId: string } | null>(null);
  const cents = parseReaisToCents(value);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (cents === null || cents < 1) { setProblem('Informe o valor recebido, por exemplo 150,00.'); return; }
    if (cents > driver.pendingCents) { setProblem(cashMessages.earnings_cash_amount_too_high); return; }
    if (!receivedOn || receivedOn < startDay || receivedOn > today) { setProblem(cashMessages.earnings_invalid_cash_date); return; }
    const trimmed = note.trim();
    const fields = JSON.stringify([driver.driverId, cents, receivedOn, trimmed, driver.pendingCents]);
    const requestId = attempt?.fields === fields ? attempt.requestId : crypto.randomUUID();
    setAttempt({ fields, requestId });
    setProblem('');
    const result = await post({ kind: 'receive', driverId: driver.driverId, cents, receivedOn, note: trimmed || null,
      expectedPendingCents: driver.pendingCents, requestId });
    if (result.ok) { setAttempt(null); setOpen(false); return; }
    // O banco já guardou esse id com outros dados: o próximo envio leva outro.
    if (result.code === 'earnings_cash_request_conflict') setAttempt(null);
    setProblem(result.message);
  }

  return <Dialog open={open} onOpenChange={next => { if (!busy) { setOpen(next); setProblem(''); if (next) onOpen(); } }}>
    <DialogTrigger asChild>
      <Button type="button" size="sm" className="h-9 gap-1.5" disabled={busy}><HandCoins className="size-3.5" aria-hidden="true" />Confirmar recebimento</Button>
    </DialogTrigger>
    <DialogContent>
      <form onSubmit={submit} noValidate className="space-y-4">
        <DialogHeader>
          <DialogTitle>Confirmar recebimento</DialogTitle>
          <DialogDescription>{driver.name} · {displayCents(driver.pendingCents)} a repassar em {driver.pendingCount} {driver.pendingCount === 1 ? 'entrega' : 'entregas'}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor={ids + 'value'}>Valor recebido</Label>
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground" aria-hidden="true">R$</span>
            <Input id={ids + 'value'} inputMode="decimal" autoComplete="off" className="pl-10 tabular-nums" value={value}
              onChange={event => setValue(event.target.value)} disabled={busy} />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={ids + 'date'}>Data do recebimento</Label>
          <Input id={ids + 'date'} type="date" required min={startDay} max={today} value={receivedOn} onChange={event => setReceivedOn(event.target.value)} disabled={busy} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={ids + 'note'}>Observação <span className="font-normal text-muted-foreground">(opcional, só o financeiro vê)</span></Label>
          <Textarea id={ids + 'note'} rows={2} maxLength={300} className="min-h-16" placeholder="Ex.: entregou no fim do turno" value={note}
            onChange={event => setNote(event.target.value)} disabled={busy} />
        </div>
        <ReceiveSummary ledger={ledger} pendingCents={driver.pendingCents} cents={cents} onRetry={onOpen} />
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <DialogFooter>
          <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
          <Button type="submit" className="gap-1.5" disabled={busy}><HandCoins className="size-4" aria-hidden="true" />Confirmar recebimento</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
