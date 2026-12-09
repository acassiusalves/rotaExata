'use client';
// Caixa "Registrar pagamento" do fechamento semanal: o valor é sempre o saldo da semana fechada (o banco paga o saldo do fechamento).
import { useId, useState, type FormEvent } from 'react';
import { BadgeDollarSign } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { today } from '@/components/earnings/week-picker';
import { weeklyDayLabel } from '@/components/earnings/weekly-statement-view';
import { displayCents } from '@/lib/driver-statement';
import { weeklyPayoutMethodLabel, weeklyPayoutMethods, type WeeklyCommand, type WeeklyDriverView, type WeeklyPayoutMethod } from '@/lib/earnings/weekly-contract';

export function WeeklyPayoutDialog({ driver, busy, send }: {
  driver: WeeklyDriverView; busy: boolean; send: (command: WeeklyCommand) => Promise<boolean>;
}) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<WeeklyPayoutMethod>('pix');
  const [paidOn, setPaidOn] = useState(() => today());
  const [reference, setReference] = useState('');
  const [problem, setProblem] = useState('');
  // Um id por caixa, renovado só depois de um pagamento aceito: reenviar após falha de rede é idempotente no servidor.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const totals = driver.statement.totals;
  const weekStart = driver.statement.weekStart;
  const closing = driver.closing;
  const limit = today();

  function reset() { setMethod('pix'); setPaidOn(today()); setReference(''); setProblem(''); }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !closing) return;
    if (!paidOn || paidOn < weekStart || paidOn > limit) { setProblem('Informe uma data entre a segunda-feira da semana e hoje.'); return; }
    setProblem('');
    const accepted = await send({ action: 'pay_week', weekStart, sourceUid: driver.sourceUid, expectedRevision: closing.revision,
      method, paidOn, reference: reference.trim() || null, requestId });
    // Fecha também na recusa, como o ActionDialog: o erro aparece no aviso da tela. Os valores e o requestId ficam, e reenviar é um retry idempotente.
    if (accepted) { setRequestId(crypto.randomUUID()); reset(); }
    setOpen(false);
  }

  return <Dialog open={open} onOpenChange={next => { if (!busy) { setOpen(next); if (next) setProblem(''); } }}>
    <DialogTrigger asChild>
      <Button type="button" className="h-10 gap-2" disabled={busy}><BadgeDollarSign className="size-4" aria-hidden="true" />Registrar pagamento</Button>
    </DialogTrigger>
    <DialogContent>
      <form onSubmit={submit} noValidate className="space-y-4">
        <DialogHeader>
          <DialogTitle>Registrar pagamento</DialogTitle>
          <DialogDescription>{driver.name} · semana de {weeklyDayLabel(weekStart)} a {weeklyDayLabel(driver.statement.weekEnd)}</DialogDescription>
        </DialogHeader>
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 dark:border-emerald-900 dark:bg-emerald-950">
          <p className="text-xs font-medium text-emerald-900 dark:text-emerald-100">Saldo da semana fechada</p>
          <p className="text-2xl font-bold tabular-nums text-emerald-900 dark:text-emerald-100">{displayCents(totals.balanceCents)}</p>
          <p className="text-xs text-emerald-900/80 dark:text-emerald-100/80">{totals.advancesCents > 0
            ? 'Total bruto ' + displayCents(totals.grossCents) + ' menos adiantamento de ' + displayCents(totals.advancesCents)
            : 'Total bruto ' + displayCents(totals.grossCents)}</p>
        </div>
        <fieldset className="space-y-1.5" disabled={busy}>
          <legend className="text-sm font-medium">Forma de pagamento</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {weeklyPayoutMethods.map(item => <label key={item}
              className={'flex h-10 cursor-pointer items-center justify-center rounded-md border text-sm font-medium transition-colors focus-within:ring-2 focus-within:ring-ring '
                + (method === item ? 'border-primary bg-primary/10 text-primary' : 'bg-background hover:bg-muted')}>
              <input type="radio" name={ids + 'method'} value={item} checked={method === item} onChange={() => setMethod(item)} className="sr-only" />
              {weeklyPayoutMethodLabel[item]}
            </label>)}
          </div>
        </fieldset>
        <div className="space-y-1">
          <Label htmlFor={ids + 'date'}>Data do pagamento</Label>
          <Input id={ids + 'date'} type="date" required min={weekStart} max={limit} value={paidOn} onChange={event => setPaidOn(event.target.value)} disabled={busy} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids + 'ref'}>Identificação do Pix ou observação</Label>
          <Input id={ids + 'ref'} maxLength={200} value={reference} onChange={event => setReference(event.target.value)} disabled={busy} />
        </div>
        <p className="text-xs text-muted-foreground">O valor é sempre o saldo da semana fechada. Para reabrir uma semana paga, desfaça o pagamento antes.</p>
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <DialogFooter>
          <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
          <Button type="submit" disabled={busy}>Registrar pagamento</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
