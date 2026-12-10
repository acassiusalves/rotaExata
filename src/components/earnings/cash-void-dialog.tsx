'use client';
// Desfazer um recebimento: só admin e sócio (o servidor confere de novo), com motivo. Usado na conta do entregador (aba
// Entregadores) e na aba Recebimentos.
import { useId, useState, type FormEvent } from 'react';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { CashPostResult } from '@/components/earnings/cash-receive-dialog';
import { displayCents } from '@/lib/driver-statement';
import type { CashStaffReceipt } from '@/lib/earnings/cash-contract';
import { cashShortDay } from '@/lib/earnings/cash-text';

export function VoidReceiptDialog({ receipt, busy, onVoid, className = 'mt-2 h-7' }: {
  receipt: CashStaffReceipt; busy: boolean; onVoid: (receiptId: string, reason: string) => Promise<CashPostResult>;
  // Classes do botão Desfazer (o espaço acima serve ao cartão da conta; a tabela da aba Recebimentos não precisa).
  className?: string;
}) {
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (!reason) { setProblem('Informe o motivo.'); return; }
    if (busy) return;
    setProblem('');
    const result = await onVoid(receipt.id, reason);
    if (result.ok) setOpen(false); else setProblem(result.message);
  }
  return <Dialog open={open} onOpenChange={next => { if (!busy) { setOpen(next); setProblem(''); } }}>
    <DialogTrigger asChild>
      <Button type="button" variant="outline" size="sm" className={className + ' gap-1 px-2 text-xs'} disabled={busy}><Undo2 className="size-3.5" aria-hidden="true" />Desfazer</Button>
    </DialogTrigger>
    <DialogContent>
      <form onSubmit={submit} noValidate className="space-y-4">
        <DialogHeader>
          <DialogTitle>Desfazer recebimento</DialogTitle>
          <DialogDescription>{'O recebimento de ' + displayCents(receipt.cents) + ' de ' + cashShortDay(receipt.receivedOn)
            + ' deixa de valer, e as entregas que ele quitava voltam a ficar a repassar. O motivo fica no histórico.'}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1"><Label htmlFor={reasonId}>Motivo</Label>
          <Input id={reasonId} name="reason" maxLength={600} autoFocus disabled={busy} placeholder="Ex.: valor digitado errado" /></div>
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <DialogFooter>
          <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
          <Button type="submit" disabled={busy}>Desfazer recebimento</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
