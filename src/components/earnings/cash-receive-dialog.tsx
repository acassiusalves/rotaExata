'use client';
// Janela "Confirmar recebimento" do fechamento de caixa: as entregas que estão sendo recebidas (as marcadas, as do dia ou
// todas as em aberto), por dia, cada uma com o valor recebido, a forma (dinheiro ou Pix) e, quando veio a menos, o que fazer
// com o resto; totais, data, observação e o que fica em aberto depois. A tela abre e fecha a janela.
import { useId, useState, type FormEvent } from 'react';
import { Banknote, HandCoins, QrCode } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { displayCents } from '@/lib/driver-statement';
import type { CashDriverDetail, CashDriverRow, CashReceiveInput } from '@/lib/earnings/cash-contract';
import type { CashMethod, CashRest } from '@/lib/earnings/cash-contract';
import {
  cashDraftItems, cashDraftLines, cashDraftTotals, cashInputText, cashOpenDays, cashPatchDraft, cashParseCents, cashRemainingAfter,
  type CashDraft, type CashDraftLine,
} from '@/lib/earnings/cash-open';
import {
  cashCount, cashDayLabel, cashDraftDiffText, cashExtraText, cashInvalidValueText, cashMessages, cashMethodLabel, cashMissingText,
  cashRemainingText, cashRestHint, cashRowLabel, cashTooHighText,
} from '@/lib/earnings/cash-text';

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
  // Só para teste: rascunhos já preenchidos (por chave da parada) para a renderização estática.
  initialDrafts?: Record<string, CashDraft>;
};

// Chave do recebimento: o mesmo requestId vale enquanto entregador, itens (valor, forma e resto), data e observação não mudam.
export function cashReceiveKey(driverId: string, items: unknown[], receivedOn: string, note: string): string {
  return JSON.stringify([driverId, items, receivedOn, note]);
}

// Decide o requestId do envio: repete o da tentativa anterior só se os dados são os mesmos (reenvio depois de falha de rede).
export function cashRequestId(attempt: { fields: string; requestId: string } | null, fields: string, newId: () => string): string {
  return attempt?.fields === fields ? attempt.requestId : newId();
}

// Colunas da lista: a de Entrega nunca passa de 9rem para baixo; no celular a lista rola para o lado em vez de sumir com o nome.
// Linha e cabeçalho usam o mesmo modelo para as colunas alinharem.
const ROW_COLS = 'grid-cols-[minmax(9rem,1fr)_5.5rem_8.5rem_9.5rem]';

const methodIcon = { dinheiro: Banknote, pix: QrCode } as const;

// Uma linha da lista: pedido · cliente, Valor, campo Recebido e forma; abaixo, o aviso de a mais / a menos.
function ReceiveRow({ line, text, busy, onText, onMethod, onRest }: {
  line: CashDraftLine; text: string; busy: boolean;
  onText: (text: string) => void; onMethod: (method: CashMethod) => void; onRest: (rest: CashRest) => void;
}) {
  const { item } = line;
  const invalidId = useId() + 'invalid';
  const invalid = line.cents === null;
  const diff = line.cents === null ? 0 : line.cents - item.dueCents;
  return <div className="border-t px-3 py-2">
    <div className={'grid items-center gap-2 ' + ROW_COLS}>
      <span className="min-w-0 truncate text-foreground"><span className="font-mono text-xs text-muted-foreground">{item.orderNumber ?? 'sem pedido'}</span>
        {item.customerName ? ' · ' + item.customerName : ''}</span>
      <span className="text-right tabular-nums text-muted-foreground">{displayCents(item.dueCents)}</span>
      <span className="relative block">
        <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground" aria-hidden="true">R$</span>
        <Input type="text" inputMode="decimal" autoComplete="off" className={'h-9 pl-8 text-right tabular-nums' + (invalid ? ' border-destructive focus-visible:ring-destructive' : '')}
          aria-label={cashRowLabel('Recebido', item)} aria-invalid={invalid} aria-describedby={invalid ? invalidId : undefined} disabled={busy}
          value={text} onChange={event => onText(event.target.value)}
          // Enter num campo de valor não envia o recebimento: a pessoa confirma pelo botão, depois de conferir os totais.
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
          // Ao sair do campo, um valor válido volta no formato padrão ("135" vira "135,00"); digitando, o texto não muda.
          onBlur={() => { const cents = cashParseCents(text); if (cents !== null && text !== cashInputText(cents)) onText(cashInputText(cents)); }} />
      </span>
      <span role="group" aria-label={cashRowLabel('Forma', item)} className="grid grid-cols-2 overflow-hidden rounded-md border">
        {(['dinheiro', 'pix'] as const).map(method => {
          const Icon = methodIcon[method];
          const on = line.method === method;
          return <button key={method} type="button" aria-pressed={on} disabled={busy} onClick={() => onMethod(method)}
            className={'flex h-9 items-center justify-center gap-1 text-xs font-medium ' + (on ? 'bg-primary text-primary-foreground' : 'bg-background text-foreground hover:bg-muted')}>
            <Icon className="size-3.5" aria-hidden="true" />{cashMethodLabel[method]}</button>;
        })}
      </span>
    </div>
    {invalid && <p id={invalidId} className="mt-1 text-xs text-destructive">{cashInvalidValueText}</p>}
    {diff > 0 && <p className="mt-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">{cashExtraText(diff)}</p>}
    {line.tooHigh && <p className="mt-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">{cashTooHighText}</p>}
    {diff < 0 && <div className="mt-2 space-y-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
      <p className="font-medium">{cashMissingText(-diff)}</p>
      <div role="group" aria-label={cashRowLabel('O que fazer com o que falta', item)} className="flex flex-wrap gap-2">
        {([['open', 'Fica em aberto'], ['waive', 'Não cobrar']] as const).map(([rest, text]) =>
          <button key={rest} type="button" aria-pressed={line.rest === rest} disabled={busy} onClick={() => onRest(rest)}
            className={'h-8 rounded-md border px-3 font-medium ' + (line.rest === rest ? 'border-primary bg-primary text-primary-foreground' : 'border-amber-300 bg-background text-foreground hover:bg-muted')}>{text}</button>)}
      </div>
      <p>{cashRestHint(line.rest, -diff, line.cents as number)}</p>
    </div>}
  </div>;
}

// Quadro de totais: cada forma só quando houver, o total recebido e as diferenças.
function Totals({ totals }: { totals: ReturnType<typeof cashDraftTotals> }) {
  const diff = cashDraftDiffText(totals);
  return <div className="space-y-1 rounded-md border bg-muted/40 p-3 text-sm tabular-nums">
    {totals.cashCents > 0 && <p className="flex justify-between"><span>Em dinheiro</span><span>{displayCents(totals.cashCents)}</span></p>}
    {totals.pixCents > 0 && <p className="flex justify-between"><span>Em Pix</span><span>{displayCents(totals.pixCents)}</span></p>}
    <p className="flex justify-between font-semibold"><span>Total recebido</span><span>{displayCents(totals.totalCents)}</span></p>
    {diff && <p className="text-xs text-muted-foreground">{diff}</p>}
  </div>;
}

// "Depois deste recebimento fica em aberto: <b>Quarta, 09/12 · 2 entregas · R$ 116,90</b>"
function Remaining({ text }: { text: string }) {
  const split = text.indexOf(': ');
  return <p className="rounded-md border border-dashed p-3 text-sm text-foreground">
    {split < 0 ? text : <>{text.slice(0, split + 1)} <b>{text.slice(split + 2)}</b></>}</p>;
}

// Exportado só para o teste renderizar com rascunhos iniciais.
export function ReceiveForm({ receiving, driver, ledger, startDay, today, busy, onClose, onRetry, post, initialDrafts }: FormProps & {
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
  const [drafts, setDrafts] = useState<Record<string, CashDraft>>(initialDrafts ?? {});
  const lines = cashDraftLines(days, keys, drafts);
  const totals = cashDraftTotals(lines);
  const items = cashDraftItems(lines);
  // Alguma entrega escolhida deixou de estar em aberto (a conta foi relida): não confirma sem conferir de novo.
  const changed = !!detail && (lines.length === 0 || (receiving.stopKeys !== 'all' && lines.length !== receiving.stopKeys.length));
  const ready = !!detail && !changed && totals.ready;
  const lineOf = new Map(lines.map(line => [line.item.stopKey, line]));
  // Muda um campo do rascunho; sem rascunho antes, parte do que a linha mostra (valor da entrega em dinheiro).
  function patch(stopKey: string, change: Partial<CashDraft>) {
    const line = lineOf.get(stopKey);
    if (!line) return;
    setDrafts(previous => cashPatchDraft(previous, line.item, change));
  }
  const chosen = days.map(day => ({ ...day, items: day.items.filter(item => keys === 'all' || keys.has(item.stopKey)) }))
    .filter(day => day.items.length > 0);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !ready) return;
    if (!receivedOn || receivedOn < startDay || receivedOn > today) { setProblem(cashMessages.earnings_invalid_cash_date); return; }
    const trimmed = note.trim();
    // Valor, forma e resto entram no id: outro valor ou outra forma pede outro id.
    const fields = cashReceiveKey(driver.driverId, items, receivedOn, trimmed);
    const requestId = cashRequestId(attempt, fields, () => crypto.randomUUID());
    setAttempt({ fields, requestId });
    setProblem('');
    const result = await post({ kind: 'receive', driverId: driver.driverId, items, receivedOn, note: trimmed || null, requestId });
    if (result.ok) { setAttempt(null); onClose(); return; }
    // O banco já guardou esse id com outros dados: o próximo envio leva outro.
    if (result.code === 'earnings_cash_request_conflict') setAttempt(null);
    setProblem(result.message);
  }

  // A janela do Dialog é uma grade; sem min-w-0 a lista larga estica a janela no celular em vez de rolar de lado.
  return <form onSubmit={submit} noValidate className="min-w-0 space-y-4">
    <DialogHeader>
      <DialogTitle>Confirmar recebimento</DialogTitle>
      <DialogDescription>{driver.name + (detail && !changed ? ' · ' + cashCount(lines.length, 'entrega', 'entregas') + ' · ' + displayCents(totals.dueCents) : '')}</DialogDescription>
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
          : <div className="max-h-[45vh] overflow-auto rounded-md border text-sm">
            <div className="min-w-[35.5rem]">
            <div className={'sticky top-0 z-10 grid gap-2 border-b bg-background px-3 py-2 text-xs font-medium text-muted-foreground ' + ROW_COLS}>
              <span>Entrega</span><span className="text-right">Valor</span><span className="text-right">Recebido</span><span>Forma</span></div>
            {chosen.map((day, n) => {
              const codes = [...new Set(day.items.map(item => item.routeCode).filter((code): code is string => !!code))];
              return <div key={day.day} className={n ? 'border-t' : ''}>
                <div className="flex items-center justify-between gap-2 bg-muted/60 px-3 py-2">
                  <span className="flex flex-wrap items-center gap-2 font-medium text-foreground">{cashDayLabel(day.day)}
                    {codes.map(code => <span key={code} className="rounded-md border bg-background px-2 py-0.5 font-mono text-xs font-normal">{code}</span>)}</span>
                  <b className="tabular-nums">{displayCents(day.items.reduce((sum, item) => sum + item.dueCents, 0))}</b>
                </div>
                {day.items.map(item => {
                  const line = lineOf.get(item.stopKey);
                  if (!line) return null;
                  return <ReceiveRow key={item.stopKey} line={line} busy={busy} text={drafts[item.stopKey]?.text ?? cashInputText(item.dueCents)}
                    onText={text => patch(item.stopKey, { text })} onMethod={method => patch(item.stopKey, { method })}
                    onRest={rest => patch(item.stopKey, { rest })} />;
                })}
              </div>;
            })}
            </div>
          </div>}
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="space-y-4">
    <div className="space-y-1.5">
      <Label htmlFor={ids + 'date'}>Data do recebimento</Label>
      <Input id={ids + 'date'} type="date" required min={startDay} max={today} value={receivedOn} onChange={event => setReceivedOn(event.target.value)} disabled={busy} />
    </div>
    <div className="space-y-1.5">
      <Label htmlFor={ids + 'note'}>Observação <span className="font-normal text-muted-foreground">(opcional, só o financeiro vê)</span></Label>
      <Textarea id={ids + 'note'} rows={2} maxLength={300} className="min-h-16" placeholder="Ex.: entregou no fim do turno" value={note}
        onChange={event => setNote(event.target.value)} disabled={busy} />
    </div>
      </div>
      {detail && !changed && <Totals totals={totals} />}
    </div>
    {ready && <Remaining text={cashRemainingText(cashRemainingAfter(days, keys, lines))} />}
    {problem && !(changed && problem === cashMessages.earnings_cash_pending_changed) && <p role="alert" className="text-sm text-destructive">{problem}</p>}
    <DialogFooter>
      <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
      <Button type="submit" className="gap-1.5" disabled={busy || !ready}><HandCoins className="size-4" aria-hidden="true" />
        {detail && !changed && totals.ready ? 'Confirmar ' + displayCents(totals.totalCents) : 'Confirmar'}</Button>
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
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
      {shown && <ReceiveForm key={target} {...props} receiving={shown.receiving} driver={shown.driver} ledger={shown.ledger} />}
    </DialogContent>
  </Dialog>;
}
