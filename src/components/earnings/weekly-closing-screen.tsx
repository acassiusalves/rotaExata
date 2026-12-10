'use client';
// Tela do fechamento semanal do financeiro: conferência pedido a pedido com o entregador. Recebe a função que fala com a API,
// para a página ligar a sessão do financeiro e os testes de tela usarem dados de exemplo.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  AlertTriangle, Award, BadgeDollarSign, CalendarCheck, CalendarDays, ChevronLeft, ChevronRight, ChevronsUpDown, Lock, LockOpen,
  Map as MapIcon, MessageCircleWarning, MoreVertical, Package, Pencil, RefreshCw, Ruler, Save, Search, Undo2, UserRound, Wallet, ListChecks,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { earningsMessage } from '@/components/earnings/earnings-shell';
import { WeeklyPayoutDialog } from '@/components/earnings/weekly-payout-dialog';
import { WeeklyRouteDialog } from '@/components/earnings/weekly-route-dialog';
import { today, weekLabel, WeekPicker } from '@/components/earnings/week-picker';
import { WeeklyOrdersTable, reviewStamp } from '@/components/earnings/weekly-orders-table';
import { percent, stopOnDistanceMap, weeklyDayLabel, WeeklyRules } from '@/components/earnings/weekly-statement-view';
import { displayCents } from '@/lib/driver-statement';
import { defaultBrlInput, parseBrlInput } from '@/lib/earnings/currency-input';
import { addDays, foldText, MAX_MANUAL_FEE_CENTS, mondayOf, statementRules, type WeeklyStopResult } from '@/lib/earnings/weekly';
import { policyFromRule, type WeeklyRuleDefinition } from '@/lib/earnings/weekly-rule';
import {
  activePayout, weeklyPayoutMethodLabel, weeklyPayoutVoidNote,
  type WeeklyAddressReason, type WeeklyAddressRow, type WeeklyCommand, type WeeklyDriverView, type WeeklyPayoutRow, type WeeklyRouteTrace, type WeeklyWeekView,
} from '@/lib/earnings/weekly-contract';
import { parseKmToMeters, parseReaisToCents } from '@/lib/earnings/weekly-money';

const endpoint = '/api/financeiro/fechamento-semanal';
// Devolve true quando o servidor aceitou o comando (a tela já recebeu a semana nova) e false quando deu erro.
type Send = (command: WeeklyCommand) => Promise<boolean>;
const weeklyMessages: Record<string, string> = {
  earnings_weekly_paused: 'O fechamento semanal está desligado para esta operação.',
  earnings_weekly_closed_conflict: 'Esta semana já foi fechada. Reabra antes de alterar.',
  earnings_weekly_revision_conflict: 'Outra pessoa alterou esta semana. Atualize a tela.',
  earnings_weekly_route_overlap_conflict: 'Há lançamentos por rota nesta semana. Resolva em Pagamentos antes de fechar.',
  earnings_invalid_weekly_provisional: 'A semana ainda tem taxas a confirmar ou falhas sem confirmação de ida ao local.',
  earnings_weekly_driver_unmapped_conflict: 'Este entregador ainda não tem conta vinculada no financeiro.',
  earnings_weekly_maps_paused: 'O Google Maps não respondeu (chave não configurada, sem permissão ou limite de uso). Nada foi gravado; tente medir de novo em alguns minutos.',
  earnings_weekly_stop_not_found: 'Esta parada saiu da semana. Atualize a tela.',
  earnings_weekly_review_incomplete: 'Ainda há pedidos a conferir ou com divergência. Confira todos com o entregador antes de fechar.',
  earnings_weekly_rule_changed_conflict: 'As regras de ganhos mudaram para esta semana. Atualize a tela e confira os valores antes de fechar.',
  earnings_weekly_rule_invalid: 'As regras de ganhos desta semana estão com um problema. Confira a página Regras de ganhos.',
  earnings_weekly_paid_order_conflict: 'Um pedido deste extrato já foi pago em outro fechamento (outro entregador ou outra semana). Atualize a tela e confira o extrato antes de fechar.',
  earnings_weekly_paid_conflict: 'Esta semana já tem pagamento registrado. Desfaça o pagamento antes de reabrir ou de registrar outro.',
  earnings_weekly_not_closed_conflict: 'Só dá para registrar pagamento de semana fechada.',
  earnings_invalid_weekly_payout_balance: 'O saldo desta semana é zero ou negativo: não há o que pagar.',
  earnings_invalid_weekly_payout_date: 'A data do pagamento precisa estar entre a segunda-feira da semana e hoje.',
  earnings_weekly_request_conflict: 'Este envio já foi usado em outro registro. Atualize a tela e tente de novo.',
  earnings_weekly_payout_not_found: 'Este pagamento não existe mais. Atualize a tela.',
};
function message(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  return code && weeklyMessages[code] ? weeklyMessages[code] : earningsMessage(error);
}

// A RPC grava a marcação inteira da parada: todo envio parte dos valores atuais da marcação e troca só o que mudou.
type MarkCommand = Extract<WeeklyCommand, { action: 'set_mark' }>;
function markCommand(driver: WeeklyDriverView, stop: WeeklyStopResult, change: Partial<MarkCommand> & { reason: string }): MarkCommand {
  const mark = driver.marks.find(item => item.stopKey === stop.stopKey);
  return {
    action: 'set_mark', weekStart: driver.statement.weekStart, sourceUid: driver.sourceUid, stopKey: stop.stopKey,
    cancelled: mark?.cancelled ?? false, notOrder: mark?.notOrder ?? false, wentToLocation: mark?.wentToLocation ?? null,
    manualFeeCents: mark?.manualFeeCents ?? null, ...change,
  };
}

// Confirmação em diálogo (com motivo quando a ação pede). Fecha depois do envio: um erro aparece no aviso da tela.
function ActionDialog({ trigger, title, description, confirmLabel, askReason, busy, onConfirm }: {
  trigger: ReactNode; title: string; description: string; confirmLabel: string; askReason: boolean; busy: boolean;
  onConfirm: (reason: string) => Promise<unknown>;
}) {
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (askReason && !reason) { setProblem('Informe o motivo.'); return; }
    if (busy) return;
    setProblem('');
    await onConfirm(reason);
    setOpen(false);
  }
  return <Dialog open={open} onOpenChange={next => { if (!busy) { setOpen(next); setProblem(''); } }}>
    <DialogTrigger asChild>{trigger}</DialogTrigger>
    <DialogContent>
      <form onSubmit={submit} noValidate className="space-y-4">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
        {askReason && <div className="space-y-1"><Label htmlFor={reasonId}>Motivo</Label>
          <Input id={reasonId} name="reason" maxLength={600} autoFocus disabled={busy} /></div>}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <DialogFooter>
          <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
          <Button type="submit" disabled={busy}>{confirmLabel}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

type StopFormProps = { stop: WeeklyStopResult; driver: WeeklyDriverView; send: Send; busy: boolean; onDone: () => void };

function StopMarkForm({ stop, driver, send, busy, onDone }: StopFormProps) {
  const mark = driver.marks.find(item => item.stopKey === stop.stopKey);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const went = String(data.get('went'));
    const accepted = await send(markCommand(driver, stop, {
      cancelled: data.get('cancelled') === 'on', notOrder: data.get('notOrder') === 'on',
      ...(stop.status === 'failed' ? { wentToLocation: went === 'sim' ? true : went === 'nao' ? false : null } : {}),
      reason: String(data.get('reason')),
    }));
    if (accepted) onDone();
  }
  return <form onSubmit={submit} className="flex flex-col gap-3 text-sm">
    <label className="flex items-center gap-2"><input type="checkbox" name="cancelled" defaultChecked={mark?.cancelled} /> Cancelada / culpa do cliente ou vendedor</label>
    <label className="flex items-center gap-2"><input type="checkbox" name="notOrder" defaultChecked={mark?.notOrder} /> Não é pedido (coleta, embalagem)</label>
    {stop.status === 'failed' && <label className="flex items-center gap-2">Foi até o local?
      <select name="went" defaultValue={mark?.wentToLocation === true ? 'sim' : mark?.wentToLocation === false ? 'nao' : 'fonte'} className="h-8 rounded-md border bg-background px-2">
        <option value="fonte">Como registrado na rota</option><option value="sim">Sim</option><option value="nao">Não</option>
      </select></label>}
    <Input name="reason" required maxLength={600} aria-label="Motivo do ajuste" placeholder="Motivo do ajuste" defaultValue={mark?.reason ?? ''} disabled={busy} />
    <DialogFooter>
      <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
      <Button type="submit" disabled={busy}>Salvar ajuste</Button>
    </DialogFooter>
  </form>;
}

const manualFeeReasons: readonly string[] = ['missing_distance', 'city_not_in_policy', 'manual'];
function manualFeeAllowed(stop: WeeklyStopResult) {
  return stop.payable && !!stop.feeReason && manualFeeReasons.includes(stop.feeReason);
}

// Taxa digitada pelo financeiro para a parada paga cuja taxa não sai da tabela (ou que já tem taxa manual).
function ManualFeeForm({ stop, driver, send, busy, onDone }: StopFormProps) {
  const [problem, setProblem] = useState('');
  const mark = driver.marks.find(item => item.stopKey === stop.stopKey);
  const current = mark?.manualFeeCents ?? null;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const cents = parseReaisToCents(String(data.get('fee')));
    const reason = String(data.get('reason') ?? '').trim();
    if (cents === null || cents > MAX_MANUAL_FEE_CENTS) { setProblem('Informe a taxa em reais, de 0,00 a 1.000,00 (exemplo: 17,50).'); return; }
    if (!reason) { setProblem('Informe o motivo da taxa manual.'); return; }
    setProblem('');
    if (busy) return;
    if (await send(markCommand(driver, stop, { manualFeeCents: cents, reason }))) onDone();
  }
  async function remove() {
    setProblem('');
    if (busy) return;
    if (await send(markCommand(driver, stop, { manualFeeCents: null, reason: mark?.reason || 'taxa manual removida' }))) onDone();
  }
  return <form key={mark?.updatedAt ?? 'sem-marcacao'} onSubmit={save} noValidate className="flex flex-col gap-3 text-sm">
    <Input name="fee" inputMode="decimal" aria-label="Taxa manual (R$)" placeholder="Taxa em R$ (ex.: 17,50)" defaultValue={defaultBrlInput(current ?? undefined)} disabled={busy} />
    <Input name="reason" maxLength={600} aria-label="Motivo da taxa manual" placeholder="Motivo da taxa manual" defaultValue={current !== null ? mark?.reason : ''} disabled={busy} />
    {problem && <p role="alert" className="text-destructive">{problem}</p>}
    <DialogFooter className="gap-2">
      {current !== null && <Button type="button" variant="outline" disabled={busy} onClick={() => void remove()}>Remover taxa manual</Button>}
      <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
      <Button type="submit" disabled={busy}>Salvar taxa</Button>
    </DialogFooter>
  </form>;
}

// Ações do pedido no menu de três pontos da linha: cada opção abre um diálogo com o formulário.
function StopActionsMenu({ stop, driver, rule, send, busy, readOnly, onShowMap, onDispute, onUndo }: Omit<StopFormProps, 'onDone'> & {
  rule: WeeklyRuleDefinition; readOnly: boolean; onShowMap: () => void; onDispute: () => void; onUndo: () => void;
}) {
  const [open, setOpen] = useState<'mark' | 'fee' | 'distance' | null>(null);
  const mark = driver.marks.find(item => item.stopKey === stop.stopKey);
  const review = driver.reviews[stop.stopKey];
  const address = driver.addresses.find(row => row.stopKeys.includes(stop.stopKey));
  const order = stop.orderNumber ?? 'sem pedido';
  const close = () => setOpen(null);
  const onMap = stopOnDistanceMap(stop, rule);
  if (readOnly && !onMap) return null;
  return <>
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="icon" variant="ghost" className="relative size-8" disabled={busy}
          aria-label={'Ações do pedido ' + order + (mark ? ' (ajustado)' : '')}>
          <MoreVertical className="size-4" aria-hidden="true" />
          {mark && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-amber-500" aria-hidden="true" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {!readOnly && <DropdownMenuItem onSelect={() => setOpen('mark')}><Pencil className="mr-2 size-4" aria-hidden="true" />Ajustar parada{mark ? ' (ajustada)' : ''}</DropdownMenuItem>}
        {!readOnly && manualFeeAllowed(stop) && <DropdownMenuItem onSelect={() => setOpen('fee')}>
          <BadgeDollarSign className="mr-2 size-4" aria-hidden="true" />Taxa manual{mark?.manualFeeCents != null ? ' (' + displayCents(mark.manualFeeCents) + ')' : ''}</DropdownMenuItem>}
        {!readOnly && address && <DropdownMenuItem onSelect={() => setOpen('distance')}><Ruler className="mr-2 size-4" aria-hidden="true" />Digitar distância</DropdownMenuItem>}
        {onMap && <DropdownMenuItem onSelect={onShowMap}><MapIcon className="mr-2 size-4" aria-hidden="true" />Ver no mapa</DropdownMenuItem>}
        {!readOnly && <>
          <DropdownMenuSeparator />
          {review?.status !== 'disputed' && <DropdownMenuItem onSelect={onDispute}><MessageCircleWarning className="mr-2 size-4" aria-hidden="true" />Marcar divergência</DropdownMenuItem>}
          {review && review.status !== 'pending' && <DropdownMenuItem onSelect={onUndo}><Undo2 className="mr-2 size-4" aria-hidden="true" />Voltar para a conferir</DropdownMenuItem>}
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
    <Dialog open={open === 'mark'} onOpenChange={next => { if (!next && !busy) close(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Ajustar parada {order}</DialogTitle>
          <DialogDescription>Marque se a parada sai da conta ou corrija a ida ao local. O motivo fica no histórico.</DialogDescription></DialogHeader>
        <StopMarkForm stop={stop} driver={driver} send={send} busy={busy} onDone={close} />
      </DialogContent>
    </Dialog>
    <Dialog open={open === 'fee'} onOpenChange={next => { if (!next && !busy) close(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Taxa manual do pedido {order}</DialogTitle>
          <DialogDescription>Vale no lugar da tabela para este pedido pago. O motivo fica no histórico.</DialogDescription></DialogHeader>
        <ManualFeeForm stop={stop} driver={driver} send={send} busy={busy} onDone={close} />
      </DialogContent>
    </Dialog>
    {address && <Dialog open={open === 'distance'} onOpenChange={next => { if (!next && !busy) close(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Distância do pedido {order}</DialogTitle>
          <DialogDescription>{address.street}, CEP {address.cep}, {address.city}. Vale para todas as entregas neste endereço e não é trocada pela medição automática.</DialogDescription></DialogHeader>
        <DistanceForm driver={driver} row={address} send={send} busy={busy} onDone={close} />
      </DialogContent>
    </Dialog>}
  </>;
}

// Motivo obrigatório (divergência): diálogo controlado, aberto pelo menu da linha ou pela barra de seleção.
function ReasonDialog({ open, title, description, confirmLabel, busy, onOpenChange, onConfirm }: {
  open: boolean; title: string; description: string; confirmLabel: string; busy: boolean;
  onOpenChange: (open: boolean) => void; onConfirm: (reason: string) => Promise<boolean>;
}) {
  const [problem, setProblem] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (!reason) { setProblem('Informe o motivo.'); return; }
    if (busy) return;
    setProblem('');
    if (await onConfirm(reason)) onOpenChange(false);
  }
  return <Dialog open={open} onOpenChange={next => { if (!busy) { onOpenChange(next); setProblem(''); } }}>
    <DialogContent>
      <form onSubmit={submit} noValidate className="space-y-4">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
        <div className="space-y-1"><Label htmlFor="weekly-reason">Motivo</Label>
          <Input id="weekly-reason" name="reason" maxLength={600} autoFocus disabled={busy} placeholder="O que o entregador contestou" /></div>
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <DialogFooter>
          <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancelar</Button></DialogClose>
          <Button type="submit" disabled={busy}>{confirmLabel}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function AdvancesPanel({ driver, send, frozen, busy }: { driver: WeeklyDriverView; send: Send; frozen: boolean; busy: boolean }) {
  const [problem, setProblem] = useState('');
  // Um id por formulário, renovado só depois de um lançamento aceito: reenviar após falha de rede é idempotente no servidor.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const cents = parseBrlInput(String(data.get('value')));
    if (!cents) { setProblem('Informe o valor no formato 150,00.'); return; }
    setProblem('');
    if (busy) return;
    const accepted = await send({ action: 'add_advance', weekStart: driver.statement.weekStart, sourceUid: driver.sourceUid,
      paidOn: String(data.get('paidOn')), cents, note: String(data.get('note') ?? '').trim() || null, requestId });
    if (accepted) { form.reset(); setRequestId(crypto.randomUUID()); }
  }
  return <section aria-labelledby="weekly-advances" className="space-y-2 rounded-xl border bg-card p-4 text-sm">
    <h2 id="weekly-advances" className="font-semibold">Adiantamentos da semana</h2>
    <ul className="space-y-1">{driver.advances.map(advance => <li key={advance.id} className="flex flex-wrap items-center justify-between gap-2">
      <span className={advance.voidedAt ? 'line-through text-muted-foreground' : ''}>{weeklyDayLabel(advance.paidOn)} · {displayCents(advance.cents)}{advance.note ? ' · ' + advance.note : ''}</span>
      {!advance.voidedAt && !frozen && <ActionDialog askReason busy={busy} confirmLabel="Anular adiantamento"
        title="Anular adiantamento" description={'Anular ' + displayCents(advance.cents) + ' de ' + weeklyDayLabel(advance.paidOn) + '. O valor sai do saldo e fica riscado no histórico.'}
        trigger={<Button size="sm" variant="outline" disabled={busy}>Anular</Button>}
        onConfirm={reason => send({ action: 'void_advance', weekStart: driver.statement.weekStart, advanceId: advance.id, reason })} />}
    </li>)}</ul>
    {!frozen && <form onSubmit={add} className="flex flex-wrap items-end gap-2">
      <div className="space-y-1"><Label htmlFor="advance-date">Data</Label>
        <Input id="advance-date" name="paidOn" type="date" required min={driver.statement.weekStart} max={driver.statement.weekEnd} defaultValue={driver.statement.weekStart} disabled={busy} /></div>
      <div className="space-y-1"><Label htmlFor="advance-value">Valor (R$)</Label><Input id="advance-value" name="value" inputMode="decimal" required placeholder="150,00" disabled={busy} /></div>
      <div className="space-y-1"><Label htmlFor="advance-note">Observação</Label><Input id="advance-note" name="note" maxLength={300} disabled={busy} /></div>
      <Button size="sm" type="submit" disabled={busy}>Lançar adiantamento</Button>
    </form>}
    {problem && <p role="alert" className="text-destructive">{problem}</p>}
  </section>;
}

function DistanceForm({ driver, row, send, busy, onDone }: { driver: WeeklyDriverView; row: WeeklyAddressRow; send: Send; busy: boolean; onDone?: () => void }) {
  const [problem, setProblem] = useState('');
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const meters = parseKmToMeters(String(data.get('km') ?? ''));
    const reason = String(data.get('reason') ?? '').trim();
    if (meters === null) { setProblem('Informe a distância em km, de 0 a 1.000, com vírgula ou ponto nos decimais (exemplo: 6,9).'); return; }
    if (!reason) { setProblem('Informe como a distância foi conferida.'); return; }
    setProblem('');
    if (busy) return;
    if (await send({ action: 'set_distance', weekStart: driver.statement.weekStart, addressKey: row.addressKey, distanceMeters: meters, reason })) onDone?.();
  }
  return <form className="flex flex-wrap items-end gap-2" onSubmit={save} noValidate>
    <Input name="km" inputMode="decimal" aria-label="Distância em km" placeholder="km no Maps (moto)" className="w-40" disabled={busy} />
    <Input name="reason" maxLength={600} aria-label="Como a distância foi conferida" placeholder="Como foi conferido" className="min-w-56 flex-1" disabled={busy} />
    <Button size="sm" type="submit" disabled={busy}>Gravar distância</Button>
    {problem && <p role="alert" className="basis-full text-sm text-destructive">{problem}</p>}
  </form>;
}

function addressesToReview(driver: WeeklyDriverView) {
  return driver.addresses.filter(row => row.reasons.length > 0);
}

// O que cada motivo quer dizer e o que fazer, na língua do financeiro.
const addressReasonText: Record<WeeklyAddressReason, { title: string; detail: string }> = {
  not_measured: { title: 'Ainda não medido', detail: 'A distância deste endereço ainda não foi calculada. Use “Medir endereços” no topo da tela ou digite a distância.' },
  maps_failed: { title: 'O Google não achou o endereço', detail: 'Não foi possível encontrar o endereço nem um trajeto até ele. Confira no mapa e digite a distância.' },
  route_alert: { title: 'A rota marcou este endereço', detail: 'Quando a rota foi montada, o sistema avisou que o endereço pode estar errado ou incompleto. Por isso o ponto no mapa pode não ser o lugar exato da entrega.' },
  pins_apart: { title: 'Pinos diferentes para o mesmo endereço', detail: 'Entregas com a mesma rua e o mesmo CEP têm pinos a mais de 300 m um do outro na rota. Um deles pode estar no lugar errado.' },
  cep_divergent: { title: 'CEP diferente', detail: 'O CEP que o Google encontrou para o endereço não é o CEP do pedido.' },
  measured_by_car: { title: 'Medido de carro', detail: 'O Google não tinha trajeto de moto até este ponto, então a distância foi medida de carro.' },
};

function AddressesPanel({ driver, send, frozen, busy, onShowMap }: {
  driver: WeeklyDriverView; send: Send; frozen: boolean; busy: boolean; onShowMap: (stop: WeeklyStopResult) => void;
}) {
  const pending = addressesToReview(driver);
  const stops = new Map(driver.statement.days.flatMap(day => day.stops).map(stop => [stop.stopKey, stop]));
  if (frozen) return <p className="p-6 text-sm text-muted-foreground">Semana fechada: as distâncias ficaram como estavam no fechamento.</p>;
  if (!pending.length) return <p className="p-6 text-sm text-muted-foreground">Nenhum endereço para revisar. As distâncias deste entregador estão medidas e sem aviso.</p>;
  return <div>
    <p className="border-b bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
      Endereços de Goiânia e Aparecida cuja distância (e por isso a taxa) precisa de atenção antes de fechar. Confira no mapa e, se precisar,
      digite a distância: ela vale para todas as entregas no endereço e resolve o aviso.
    </p>
    <ul className="divide-y">{pending.map(row => {
      const rowStops = row.stopKeys.map(key => stops.get(key)).filter((stop): stop is WeeklyStopResult => !!stop);
      return <li key={row.addressKey} className="space-y-3 px-4 py-4 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-medium">{row.street}, CEP {row.cep}, {row.city}</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {rowStops.map(stop => <span key={stop.stopKey} className="rounded-md border px-1.5 py-0.5 font-mono">{stop.orderNumber ?? 'sem pedido'}</span>)}
              <span>· {row.status === 'missing' ? 'distância ainda não medida' : row.status === 'failed' ? 'sem distância' :
                'distância atual ' + (row.distanceMeters! / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' km' + (row.travelMode === 'DRIVE' ? ' (de carro)' : '')}</span>
            </div>
          </div>
          {rowStops[0] && <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => onShowMap(rowStops[0])}>
            <MapIcon className="size-4" aria-hidden="true" />Ver no mapa</Button>}
        </div>
        <ul className="space-y-1.5">{row.reasons.map(reason => <li key={reason} className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
          <div>
            <p className="font-medium">{reason === 'route_alert' && row.routeAlert === 'grave' ? 'A rota marcou este endereço como provavelmente errado' : addressReasonText[reason].title}</p>
            <p className="text-xs opacity-90">{addressReasonText[reason].detail}</p>
            {reason === 'route_alert' && row.routeIssues.length > 0 && <ul className="mt-1 list-disc pl-4 text-xs">
              {row.routeIssues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
          </div>
        </li>)}</ul>
        <DistanceForm driver={driver} row={row} send={send} busy={busy} />
      </li>;
    })}</ul>
  </div>;
}


function StatCard({ title, icon, value, hint, tone }: { title: string; icon: ReactNode; value: ReactNode; hint: ReactNode; tone?: string }) {
  return <div className="rounded-lg border bg-card p-5 shadow-sm">
    <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">{title}</p>{icon}</div>
    <div className={'mt-2 text-2xl font-bold tabular-nums ' + (tone ?? '')}>{value}</div>
    <div className="text-xs text-muted-foreground">{hint}</div>
  </div>;
}

function ProgressBar({ value, total }: { value: number; total: number }) {
  const width = total ? Math.round(value / total * 100) : 0;
  return <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={value}>
    <div className="h-full rounded-full bg-emerald-500 transition-[width]" style={{ width: width + '%' }} />
  </div>;
}

function driverState(driver: WeeklyDriverView): { label: string; className: string } {
  const summary = driver.reviewSummary;
  if (driver.frozen) {
    if (activePayout(driver)) return { label: 'Paga', className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' };
    if (driver.statement.totals.balanceCents <= 0) return { label: 'Fechada · nada a pagar', className: 'bg-muted text-muted-foreground' };
    return { label: 'Fechada · a pagar', className: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100' };
  }
  if (summary.total > 0 && summary.confirmed === summary.total && !driver.statement.provisional) return { label: 'Pronta para fechar', className: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200' };
  if (summary.confirmed + summary.disputed > 0) return { label: 'Em conferência', className: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200' };
  return { label: 'A conferir', className: 'bg-muted text-muted-foreground' };
}

// O que falta para fechar, em linguagem do financeiro (vazio quando dá para fechar).
function closeBlockers(driver: WeeklyDriverView): string[] {
  const summary = driver.reviewSummary;
  const totals = driver.statement.totals;
  const items: string[] = [];
  if (!driver.driverId) items.push('vincular a conta do entregador no financeiro');
  if (summary.pending) items.push(`conferir ${summary.pending} pedido(s)`);
  if (summary.disputed) items.push(`resolver ${summary.disputed} divergência(s)`);
  if (totals.pendingFees) items.push(`definir ${totals.pendingFees} taxa(s)`);
  if (totals.unknownVisits) items.push(`confirmar ida ao local em ${totals.unknownVisits} falha(s)`);
  return items;
}

function DriverPicker({ drivers, selected, onSelect }: { drivers: WeeklyDriverView[]; selected: WeeklyDriverView | null; onSelect: (sourceUid: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const found = drivers.filter(driver => !query || foldText(driver.name).includes(foldText(query)));
  return <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setQuery(''); }}>
    <PopoverTrigger asChild>
      <Button type="button" variant="outline" role="combobox" aria-expanded={open} className="h-10 w-80 justify-between gap-2 font-normal">
        <span className="flex min-w-0 items-center gap-2"><UserRound className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="text-muted-foreground">Entregador:</span><span className="truncate font-medium">{selected?.name ?? 'escolha'}</span></span>
        <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="w-80 p-0">
      <div className="flex items-center gap-2 border-b px-3">
        <Search className="size-4 text-muted-foreground" aria-hidden="true" />
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar entregador" aria-label="Buscar entregador"
          className="h-10 w-full bg-transparent text-sm outline-none" autoFocus />
      </div>
      <div role="listbox" aria-label="Entregadores da semana" className="max-h-72 overflow-y-auto p-1 text-sm">
        {!found.length && <p className="px-2 py-3 text-muted-foreground">Nenhum entregador com esse nome nesta semana.</p>}
        {found.map(driver => <button key={driver.sourceUid} type="button" role="option" aria-selected={driver.sourceUid === selected?.sourceUid}
          onClick={() => { onSelect(driver.sourceUid); setOpen(false); setQuery(''); }}
          className={'flex w-full items-center justify-between gap-2 rounded-sm px-2 py-2 text-left hover:bg-muted ' + (driver.sourceUid === selected?.sourceUid ? 'bg-muted font-medium' : '')}>
          <span className="truncate">{driver.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{displayCents(driver.statement.totals.balanceCents)}</span>
        </button>)}
      </div>
    </PopoverContent>
  </Popover>;
}

function DriverCards({ drivers, selected, onSelect }: { drivers: WeeklyDriverView[]; selected: WeeklyDriverView | null; onSelect: (sourceUid: string) => void }) {
  return <div role="list" aria-label="Entregadores da semana" className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(15rem,1fr))]">
    {drivers.map(driver => {
      const state = driverState(driver);
      const summary = driver.reviewSummary;
      const active = driver.sourceUid === selected?.sourceUid;
      return <button key={driver.sourceUid} type="button" role="listitem" aria-current={active} onClick={() => onSelect(driver.sourceUid)}
        className={'rounded-lg border bg-card p-4 text-left text-card-foreground shadow-sm transition-colors ' + (active ? 'ring-2 ring-primary' : 'hover:border-primary/50')}>
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-semibold text-foreground" title={driver.name}>{driver.name}</span>
          <span className={'shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ' + state.className}>{state.label}</span>
        </div>
        <p className={'mt-2 text-xl font-bold tabular-nums ' + (active ? 'text-primary' : '')}>{displayCents(driver.statement.totals.balanceCents)}</p>
        <div className="mt-2"><ProgressBar value={summary.confirmed} total={summary.total} /></div>
        <p className="mt-1 text-xs text-muted-foreground">{summary.confirmed} de {summary.total} conferido(s){summary.disputed ? ` · ${summary.disputed} divergência(s)` : ''}</p>
      </button>;
    })}
  </div>;
}

function payoutText(payout: WeeklyPayoutRow) {
  return 'Pago em ' + weeklyDayLabel(payout.paidOn) + ' · ' + weeklyPayoutMethodLabel[payout.method] + ' · ' + displayCents(payout.cents)
    + ' · registrado por ' + (payout.actorName ?? 'sistema');
}

function HistoryPanel({ driver }: { driver: WeeklyDriverView }) {
  const payouts = [...driver.payouts].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const stops = new Map(driver.statement.days.flatMap(day => day.stops).map(stop => [stop.stopKey, stop]));
  const rows = Object.entries(driver.reviews).filter(([, review]) => review.updatedAt)
    .sort(([, a], [, b]) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  return <div className="space-y-4 p-4 text-sm">
    {driver.closing && <div className="rounded-md border bg-muted/40 px-3 py-2">
      {driver.closing.closedAt ? <>Semana fechada em {reviewStamp({ actorName: null, updatedAt: driver.closing.closedAt })}.</>
        : <>Prévia salva em {reviewStamp({ actorName: null, updatedAt: driver.closing.updatedAt })} (revisão {driver.closing.revision}).</>}
    </div>}
    {payouts.length > 0 && <ul aria-label="Pagamentos da semana" className="divide-y rounded-md border">{payouts.map(payout => <li key={payout.id} className="px-3 py-2">
      {payout.voidedAt
        ? <><span className="text-muted-foreground line-through">{payoutText(payout)}</span> <span>{weeklyPayoutVoidNote(payout)}</span></>
        : <span>{payoutText(payout)}</span>}
    </li>)}</ul>}
    {!rows.length ? <p className="text-muted-foreground">Nenhuma conferência registrada nesta semana.</p> :
      <ul className="divide-y rounded-md border">{rows.map(([key, review]) => <li key={key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <span><span className="font-mono text-xs">{stops.get(key)?.orderNumber ?? key}</span>
          {' · '}{review.changed ? 'conferido, mas o valor mudou depois' : review.status === 'disputed' ? 'divergência' : 'conferido'}
          {review.note ? <span className="text-muted-foreground"> · “{review.note}”</span> : null}</span>
        <span className="text-xs text-muted-foreground">{reviewStamp(review)}</span>
      </li>)}</ul>}
  </div>;
}


export type WeeklyRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

export function WeeklyClosingScreen({ request }: { request: WeeklyRequest }) {
  const [week, setWeek] = useState(() => addDays(mondayOf(today()), -7));
  const [view, setView] = useState<WeeklyWeekView | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState('orders');
  const [mapStop, setMapStop] = useState<{ weekStart: string; stop: WeeklyStopResult } | null>(null);
  const [dispute, setDispute] = useState<string[] | null>(null);
  const loadTrace = useCallback(() => mapStop
    ? request<WeeklyRouteTrace>(endpoint + '/trajeto?week=' + mapStop.weekStart + '&stopKey=' + encodeURIComponent(mapStop.stop.stopKey))
    : Promise.reject(new Error('sem parada')), [request, mapStop]);
  // Semana escolhida agora: resposta que chega depois de trocar de semana (leitura ou comando) é descartada.
  const currentWeek = useRef(week);
  useEffect(() => { currentWeek.current = week; }, [week]);

  const load = useCallback((signal?: AbortSignal) => {
    // Some com a semana anterior na hora: nada da semana antiga fica na tela enquanto a nova carrega.
    setError(''); setView(null);
    const stale = () => signal?.aborted || currentWeek.current !== week;
    request<WeeklyWeekView>(endpoint + '?week=' + week, { signal })
      .then(result => { if (!stale()) setView(result); })
      .catch(reason => { if (!stale()) { setView(null); setError(message(reason)); } });
  }, [request, week]);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const send = useCallback<Send>(async command => {
    setBusy(true); setError('');
    try {
      const result = await request<WeeklyWeekView>(endpoint, { method: 'POST', body: JSON.stringify(command) });
      if (currentWeek.current === command.weekStart) setView(result);
      return true;
    } catch (reason) {
      if (currentWeek.current === command.weekStart) setError(message(reason));
      return false;
    }
    finally { setBusy(false); }
  }, [request]);

  const driver = view?.drivers.find(item => item.sourceUid === selected) ?? view?.drivers[0] ?? null;
  const readOnly = !driver || driver.frozen || !driver.driverId;
  const review = useCallback((stopKeys: string[], status: 'confirmed' | 'disputed' | 'pending', note: string | null = null) => driver
    ? send({ action: 'set_reviews', weekStart: driver.statement.weekStart, sourceUid: driver.sourceUid, stopKeys, status, note })
    : Promise.resolve(false), [driver, send]);
  const blockers = useMemo(() => driver ? closeBlockers(driver) : [], [driver]);
  const totals = driver?.statement.totals;
  const summary = driver?.reviewSummary;
  const payout = driver ? activePayout(driver) : null;
  const rules = driver ? statementRules(driver.statement) : null;
  const target = rules ? Math.round(rules.bonusTargetBasisPoints / 100) : 0;
  const weekRule = view?.rule;
  const weekPolicy = useMemo(() => weekRule ? policyFromRule(weekRule.version, weekRule.definition) : undefined, [weekRule]);
  const toReview = driver ? addressesToReview(driver).length : 0;

  return <div className="flex flex-col gap-6">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h2 className="flex items-center gap-2 text-3xl font-bold tracking-tight"><CalendarCheck className="size-8" aria-hidden="true" />Fechamento semanal</h2>
        <p className="text-muted-foreground">Confira com cada entregador as entregas, taxas, ajuda de custo e bônus da semana, de segunda a domingo.</p>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-md border bg-background shadow-sm">
          <Button type="button" variant="ghost" size="icon" className="h-10 w-10 rounded-r-none border-r" aria-label="Semana anterior" disabled={busy}
            onClick={() => setWeek(addDays(week, -7))}><ChevronLeft className="size-4" aria-hidden="true" /></Button>
          <WeekPicker week={week} disabled={busy} onChange={setWeek} />
          <Button type="button" variant="ghost" size="icon" className="h-10 w-10 rounded-l-none border-l" aria-label="Próxima semana" disabled={busy}
            onClick={() => setWeek(addDays(week, 7))}><ChevronRight className="size-4" aria-hidden="true" /></Button>
        </div>
        {view?.enabled && view.missingDistances > 0 && <Button type="button" variant="outline" className="h-10 gap-2" disabled={busy}
          onClick={() => void send({ action: 'measure_distances', weekStart: view.weekStart, limit: 25 })}>
          <Ruler className="size-4" aria-hidden="true" />Medir {view.missingDistances} endereço(s)</Button>}
        <Button type="button" variant="outline" size="icon" className="size-10" aria-label="Atualizar" title="Atualizar" disabled={busy} onClick={() => load()}>
          <RefreshCw className={'size-4 ' + (busy ? 'animate-spin' : '')} aria-hidden="true" /></Button>
      </div>
    </div>

    {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">
      <span className="flex items-center gap-2"><AlertTriangle className="size-4 text-destructive" aria-hidden="true" />{error}</span>
      {!view && <Button variant="outline" size="sm" onClick={() => load()}>Tentar novamente</Button>}
    </div>}
    {!view && !error && <p role="status" className="text-sm text-muted-foreground">Carregando semana…</p>}
    {view && !view.enabled && <p className="rounded-lg border bg-card p-5 text-sm">O fechamento semanal está desligado para esta operação.</p>}

    {view?.enabled && <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">Entregadores da semana</h3>
          <p className="text-xs text-muted-foreground">Escolha o entregador pelo cartão ou pela busca para conferir a semana com ele.</p>
        </div>
        {view.drivers.length > 0 && <DriverPicker drivers={view.drivers} selected={driver} onSelect={setSelected} />}
      </div>
      {!view.drivers.length
        ? <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">Nenhuma entrega feita nesta semana.</p>
        : <DriverCards drivers={view.drivers} selected={driver} onSelect={setSelected} />}

      {driver && totals && summary && <section aria-label={'Fechamento de ' + driver.name} className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-xl font-semibold">{driver.name}</h3>
            <p className="text-sm text-muted-foreground">{driver.frozen && driver.closing?.closedAt
              ? 'Semana fechada em ' + reviewStamp({ actorName: null, updatedAt: driver.closing.closedAt }) + '. Só consulta.'
              : driver.closing ? 'Conferência com o entregador · prévia salva em ' + reviewStamp({ actorName: null, updatedAt: driver.closing.updatedAt })
                : 'Conferência com o entregador · prévia ainda não salva'}</p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <div className="flex flex-wrap items-center gap-2">
              {!driver.frozen && <Button type="button" variant="outline" className="h-10 gap-2" disabled={busy || !driver.driverId}
                onClick={() => void send({ action: 'save', weekStart: view.weekStart, sourceUid: driver.sourceUid, expectedRevision: driver.closing?.revision ?? 0, close: false })}>
                <Save className="size-4" aria-hidden="true" />Salvar prévia</Button>}
              {!driver.frozen && <ActionDialog askReason={false} busy={busy} confirmLabel="Fechar semana" title={'Fechar a semana de ' + driver.name}
                description={'Todos os ' + summary.total + ' pedidos foram conferidos com o entregador. O extrato fica congelado e aparece como fechado para ele, com saldo de '
                  + displayCents(totals.balanceCents) + '. O servidor recalcula na hora de fechar e recusa se algo tiver mudado.'}
                trigger={<Button type="button" className="h-10 gap-2" disabled={busy || blockers.length > 0}><Lock className="size-4" aria-hidden="true" />Fechar semana</Button>}
                onConfirm={() => send({ action: 'save', weekStart: view.weekStart, sourceUid: driver.sourceUid, expectedRevision: driver.closing?.revision ?? 0, close: true })} />}
              {driver.frozen && !payout && totals.balanceCents > 0 && <WeeklyPayoutDialog key={driver.sourceUid + '|' + driver.statement.weekStart + '|' + (driver.closing?.revision ?? 0)} driver={driver} busy={busy} send={send} />}
              {payout && <>
                <span className="inline-flex h-10 items-center gap-2 rounded-md bg-emerald-100 px-3 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                  <BadgeDollarSign className="size-4" aria-hidden="true" />
                  Pago em {weeklyDayLabel(payout.paidOn)} · {weeklyPayoutMethodLabel[payout.method]} · {displayCents(payout.cents)}</span>
                <ActionDialog askReason busy={busy} confirmLabel="Desfazer pagamento" title="Desfazer pagamento"
                  description={'O pagamento de ' + displayCents(payout.cents) + ' de ' + weeklyDayLabel(payout.paidOn) + ' deixa de valer e a semana volta a aparecer como a pagar. Só administrador ou sócio pode desfazer; o motivo fica no histórico.'}
                  trigger={<Button type="button" variant="outline" className="h-10 gap-2" disabled={busy}><Undo2 className="size-4" aria-hidden="true" />Desfazer pagamento</Button>}
                  onConfirm={reason => send({ action: 'void_payout', weekStart: view.weekStart, payoutId: payout.id, reason })} />
              </>}
              {driver.frozen && driver.closing && (payout
                ? <Button type="button" variant="outline" className="h-10 gap-2" disabled><LockOpen className="size-4" aria-hidden="true" />Reabrir semana</Button>
                : <ActionDialog askReason busy={busy} confirmLabel="Reabrir semana" title={'Reabrir a semana de ' + driver.name}
                  description="A semana volta a ser prévia e pode ser alterada. Só administrador ou sócio pode reabrir; o motivo fica no histórico."
                  trigger={<Button type="button" variant="outline" className="h-10 gap-2" disabled={busy}><LockOpen className="size-4" aria-hidden="true" />Reabrir semana</Button>}
                  onConfirm={reason => send({ action: 'reopen', weekStart: view.weekStart, sourceUid: driver.sourceUid, expectedRevision: driver.closing!.revision, reason })} />)}
            </div>
            {driver.frozen && !payout && totals.balanceCents <= 0 && <p className="text-xs text-muted-foreground">Saldo zero ou negativo: nada a pagar.</p>}
            {payout && <p className="text-xs text-muted-foreground">Para reabrir: desfaça o pagamento.</p>}
            {!driver.frozen && blockers.length > 0 && <p className="text-xs text-muted-foreground">Para fechar: {blockers.join(', ')}.</p>}
          </div>
        </div>

        {!driver.driverId && <p role="alert" className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />Entregador sem conta vinculada no financeiro: dá para consultar, mas não para conferir nem salvar.</p>}
        {!driver.frozen && driver.statement.provisional && <p role="status" className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span><span className="font-semibold">Extrato provisório.</span> {totals.pendingFees ? `${totals.pendingFees} entrega(s) sem taxa definida. ` : ''}
            {totals.unknownVisits ? `${totals.unknownVisits} falha(s) sem confirmar se o entregador foi até o local. ` : ''}O saldo muda quando forem resolvidas.</span></p>}

        <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-5">
          <StatCard title="Saldo a receber" icon={<Wallet className="size-4 text-primary" aria-hidden="true" />} tone="text-primary" value={displayCents(totals.balanceCents)}
            hint={totals.advancesCents ? 'já descontados ' + displayCents(totals.advancesCents) + ' de adiantamento' : totals.pendingFees ? `sem as ${totals.pendingFees} taxa(s) a confirmar` : 'sem adiantamentos'} />
          <StatCard title="Taxas de entrega" icon={<Package className="size-4 text-muted-foreground" aria-hidden="true" />} value={displayCents(totals.feesCents)}
            hint={`${(totals.paid ?? totals.realized) - totals.pendingFees} de ${totals.paid ?? totals.realized} entrega(s) com taxa`} />
          <StatCard title="Ajuda de custo" icon={<CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />} value={displayCents(totals.allowanceCents)}
            hint={`${totals.daysWorked} dia(s) × ${displayCents(rules?.allowancePerDayCents ?? 0)}`} />
          <StatCard title="Bônus" icon={<Award className="size-4 text-muted-foreground" aria-hidden="true" />} value={displayCents(totals.bonusCents)}
            hint={<><span className={totals.targetMet ? 'font-medium text-emerald-600' : 'font-medium text-red-600'}>{percent(totals.realizedBasisPoints)}</span> realizadas · meta {target}%</>} />
          <div className="rounded-lg border border-emerald-200 bg-card p-5 shadow-sm dark:border-emerald-900">
            <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">Conferência</p><ListChecks className="size-4 text-emerald-600" aria-hidden="true" /></div>
            <p className="mt-2 text-2xl font-bold tabular-nums">{summary.confirmed} <span className="text-base font-medium text-muted-foreground">de {summary.total}</span></p>
            <div className="mt-1"><ProgressBar value={summary.confirmed} total={summary.total} /></div>
            <p className="mt-1 text-xs text-muted-foreground">{summary.pending} a conferir{summary.disputed ? <> · <span className="text-red-600">{summary.disputed} divergência(s)</span></> : null}</p>
          </div>
        </div>

        <Tabs value={tab} onValueChange={setTab} className="rounded-lg border bg-card shadow-sm">
          <div className="border-b px-4 py-3">
            <TabsList>
              <TabsTrigger value="orders">Pedidos <span className="ml-1.5 text-xs text-muted-foreground">{summary.total}</span></TabsTrigger>
              <TabsTrigger value="addresses">Endereços a revisar{toReview > 0 && <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 text-xs text-amber-800">{toReview}</span>}</TabsTrigger>
              <TabsTrigger value="advances">Adiantamentos</TabsTrigger>
              <TabsTrigger value="history">Histórico</TabsTrigger>
              <TabsTrigger value="rules">Regras</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="orders" className="mt-0">
            <WeeklyOrdersTable key={driver.sourceUid + '|' + driver.statement.weekStart} driver={driver} rule={view.rule.definition} readOnly={readOnly} busy={busy}
              onReview={(keys, status) => review(keys, status)} onDispute={keys => setDispute(keys)}
              onShowMap={stop => setMapStop({ weekStart: view.weekStart, stop })}
              rowMenu={stop => <StopActionsMenu stop={stop} driver={driver} rule={view.rule.definition} send={send} busy={busy} readOnly={readOnly}
                onShowMap={() => setMapStop({ weekStart: view.weekStart, stop })} onDispute={() => setDispute([stop.stopKey])}
                onUndo={() => void review([stop.stopKey], 'pending')} />} />
          </TabsContent>
          <TabsContent value="addresses" className="mt-0"><AddressesPanel driver={driver} send={send} frozen={driver.frozen} busy={busy}
            onShowMap={stop => setMapStop({ weekStart: view.weekStart, stop })} /></TabsContent>
          <TabsContent value="advances" className="mt-0 p-4">
            {driver.driverId ? <AdvancesPanel key={driver.sourceUid + '|' + driver.statement.weekStart} driver={driver} send={send} frozen={driver.frozen} busy={busy} />
              : <p className="text-sm text-muted-foreground">Vincule a conta do entregador no financeiro para lançar adiantamentos.</p>}
          </TabsContent>
          <TabsContent value="history" className="mt-0"><HistoryPanel driver={driver} /></TabsContent>
          <TabsContent value="rules" className="mt-0 space-y-3 p-4 text-sm">
            <p className="text-muted-foreground">Versão {view.rule.version} das regras{view.rule.effectiveWeek ? ', em vigor desde a semana de ' + weeklyDayLabel(view.rule.effectiveWeek) : ''}. Para mudar, use Regras de ganhos.</p>
            <WeeklyRules rule={view.rule.definition} />
          </TabsContent>
        </Tabs>
      </section>}
    </>}

    <WeeklyRouteDialog open={!!mapStop} onOpenChange={open => { if (!open) setMapStop(null); }}
      requestKey={mapStop ? mapStop.weekStart + '|' + mapStop.stop.stopKey : ''}
      title={'Trajeto até ' + (mapStop?.stop.orderNumber ? 'o pedido ' + mapStop.stop.orderNumber : 'a parada')}
      load={loadTrace} formatError={message} policy={weekPolicy} />
    <ReasonDialog open={!!dispute} onOpenChange={open => { if (!open) setDispute(null); }} busy={busy}
      title={dispute && dispute.length > 1 ? `Marcar divergência em ${dispute.length} pedidos` : 'Marcar divergência'}
      description="Registre o que o entregador contestou. O pedido fica com divergência até ser ajustado e conferido de novo, e a semana não fecha enquanto isso."
      confirmLabel="Marcar divergência" onConfirm={reason => review(dispute ?? [], 'disputed', reason)} />
  </div>;
}
