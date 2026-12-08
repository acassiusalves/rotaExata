'use client';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MoreVertical } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { earningsMessage, useEarnings } from '@/components/earnings/earnings-shell';
import { WeeklyRouteDialog } from '@/components/earnings/weekly-route-dialog';
import { WeeklyStatementView, weeklyDayLabel } from '@/components/earnings/weekly-statement-view';
import { displayCents } from '@/lib/driver-statement';
import { weeklyClosingUiEnabled } from '@/lib/earnings/client';
import { defaultBrlInput, parseBrlInput } from '@/lib/earnings/currency-input';
import { addDays, MAX_MANUAL_FEE_CENTS, mondayOf, type WeeklyStopResult } from '@/lib/earnings/weekly';
import type { WeeklyAddressRow, WeeklyCommand, WeeklyDriverView, WeeklyRouteTrace, WeeklyWeekView } from '@/lib/earnings/weekly-contract';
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
  earnings_weekly_paid_order_conflict: 'Um pedido deste extrato já foi pago em outro fechamento (outro entregador ou outra semana). Atualize a tela e confira o extrato antes de fechar.',
};
function message(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  return code && weeklyMessages[code] ? weeklyMessages[code] : earningsMessage(error);
}
function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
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

// Ações da parada num menu de três pontos na linha: cada opção abre um diálogo com o formulário.
function StopActionsMenu({ stop, driver, send, busy }: Omit<StopFormProps, 'onDone'>) {
  const [open, setOpen] = useState<'mark' | 'fee' | null>(null);
  const mark = driver.marks.find(item => item.stopKey === stop.stopKey);
  const order = stop.orderNumber ?? 'sem pedido';
  const close = () => setOpen(null);
  return <>
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="icon" variant="ghost" className="relative size-8" disabled={busy}
          aria-label={'Ações da parada ' + order + (mark ? ' (ajustada)' : '')}>
          <MoreVertical className="size-4" aria-hidden="true" />
          {mark && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-amber-500" aria-hidden="true" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => setOpen('mark')}>Ajustar parada{mark ? ' (ajustada)' : ''}</DropdownMenuItem>
        {manualFeeAllowed(stop) && <DropdownMenuItem onSelect={() => setOpen('fee')}>
          Taxa manual{mark?.manualFeeCents != null ? ' (' + displayCents(mark.manualFeeCents) + ')' : ''}</DropdownMenuItem>}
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
        <DialogHeader><DialogTitle>Taxa manual da parada {order}</DialogTitle>
          <DialogDescription>Vale no lugar da tabela para esta parada paga. O motivo fica no histórico.</DialogDescription></DialogHeader>
        <ManualFeeForm stop={stop} driver={driver} send={send} busy={busy} onDone={close} />
      </DialogContent>
    </Dialog>
  </>;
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

function DistanceForm({ driver, row, send, busy }: { driver: WeeklyDriverView; row: WeeklyAddressRow; send: Send; busy: boolean }) {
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
    await send({ action: 'set_distance', weekStart: driver.statement.weekStart, addressKey: row.addressKey, distanceMeters: meters, reason });
  }
  return <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={save} noValidate>
    <Input name="km" inputMode="decimal" aria-label="Distância em km" placeholder="km no Maps (moto)" className="w-40" disabled={busy} />
    <Input name="reason" maxLength={600} aria-label="Como a distância foi conferida" placeholder="Como foi conferido" className="w-64" disabled={busy} />
    <Button size="sm" type="submit" disabled={busy}>Gravar distância</Button>
    {problem && <p role="alert" className="basis-full text-destructive">{problem}</p>}
  </form>;
}

function AddressesPanel({ driver, send, frozen, busy }: { driver: WeeklyDriverView; send: Send; frozen: boolean; busy: boolean }) {
  const pending = driver.addresses.filter(row => row.status === 'missing' || row.status === 'failed' || row.cepDivergent || row.travelMode === 'DRIVE');
  if (!pending.length || frozen) return null;
  return <section aria-labelledby="weekly-addresses" className="space-y-2 rounded-xl border bg-card p-4 text-sm">
    <h2 id="weekly-addresses" className="font-semibold">Endereços para revisar</h2>
    <ul className="space-y-2">{pending.map(row => <li key={row.addressKey} className="rounded-md border p-2">
      <p>{row.street}, CEP {row.cep}, {row.city} · {row.status === 'missing' ? 'não medido' : row.status === 'failed' ? 'o Maps não encontrou' :
        (row.distanceMeters! / 1000).toLocaleString('pt-BR') + ' km' + (row.cepDivergent ? ' · conferir o ponto do endereço' : '') + (row.travelMode === 'DRIVE' ? ' · medido de carro' : '')}</p>
      <DistanceForm driver={driver} row={row} send={send} busy={busy} />
    </li>)}</ul>
  </section>;
}

// A chave de interface desligada esconde os links; quem abrir o endereço direto vê o aviso em vez da tela.
export default function WeeklyClosingPage() {
  if (!weeklyClosingUiEnabled) return <p className="rounded-lg border p-5 text-sm">O fechamento semanal ainda não está disponível.</p>;
  return <WeeklyClosingScreen />;
}

function WeeklyClosingScreen() {
  const { request } = useEarnings();
  const weekId = useId();
  const [week, setWeek] = useState(() => addDays(mondayOf(today()), -7));
  const [view, setView] = useState<WeeklyWeekView | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [mapStop, setMapStop] = useState<{ weekStart: string; stop: WeeklyStopResult } | null>(null);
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
  return <section className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-semibold tracking-tight">Fechamento semanal</h1>
        <p className="mt-1 text-sm text-muted-foreground">Taxas, ajuda de custo, bônus e adiantamentos de segunda a domingo.</p></div>
      <div className="space-y-1"><Label htmlFor={weekId}>Semana (qualquer dia)</Label>
        <Input id={weekId} type="date" value={week} disabled={busy} onChange={event => event.target.value && setWeek(mondayOf(event.target.value))} /></div>
    </div>
    {error && <div role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm">
      <p>{error}</p>
      {!view && <Button variant="outline" size="sm" className="mt-2" onClick={() => load()}>Tentar novamente</Button>}
    </div>}
    {!view && !error && <p role="status" className="text-sm text-muted-foreground">Carregando semana…</p>}
    {view && !view.enabled && <p className="rounded-lg border p-5 text-sm">O fechamento semanal está desligado para esta operação.</p>}
    {view?.enabled && <>
      <div className="flex flex-wrap items-center gap-2">
        {view.drivers.map(item => <Button key={item.sourceUid} size="sm" variant={item.sourceUid === driver?.sourceUid ? 'default' : 'outline'} onClick={() => setSelected(item.sourceUid)}>
          {item.name} · {displayCents(item.statement.totals.balanceCents)}{item.frozen ? ' · fechada' : item.statement.provisional ? ' · provisória' : ''}
        </Button>)}
        {view.missingDistances > 0 && <Button size="sm" variant="secondary" disabled={busy}
          onClick={() => void send({ action: 'measure_distances', weekStart: view.weekStart, limit: 25 })}>Medir {view.missingDistances} endereço(s) pendente(s)</Button>}
      </div>
      {!view.drivers.length && <p className="rounded-lg border p-5 text-sm text-muted-foreground">Nenhuma rota nesta semana.</p>}
      {driver && <>
        {!driver.driverId && <p role="alert" className="rounded-lg border border-amber-300 p-3 text-sm">Entregador sem conta vinculada no financeiro: dá para conferir, mas não para salvar.</p>}
        <div className="flex flex-wrap gap-2">
          {!driver.frozen && <Button size="sm" variant="outline" disabled={busy || !driver.driverId}
            onClick={() => void send({ action: 'save', weekStart: view.weekStart, sourceUid: driver.sourceUid, expectedRevision: driver.closing?.revision ?? 0, close: false })}>Salvar prévia para o entregador</Button>}
          {!driver.frozen && <ActionDialog askReason={false} busy={busy} confirmLabel="Fechar semana" title={'Fechar a semana de ' + driver.name}
            description={'O extrato fica congelado e aparece como fechado para o entregador. O servidor recalcula na hora de fechar; o saldo exibido agora é '
              + displayCents(driver.statement.totals.balanceCents) + '. Se algo mudou desde a última atualização, o extrato fechado mostra o valor recalculado.'}
            trigger={<Button size="sm" disabled={busy || !driver.driverId || driver.statement.provisional}>Fechar semana</Button>}
            onConfirm={() => send({ action: 'save', weekStart: view.weekStart, sourceUid: driver.sourceUid, expectedRevision: driver.closing?.revision ?? 0, close: true })} />}
          {driver.frozen && driver.closing && <ActionDialog askReason busy={busy} confirmLabel="Reabrir semana" title={'Reabrir a semana de ' + driver.name}
            description="A semana volta a ser prévia e pode ser alterada. Só administrador ou sócio pode reabrir; o motivo fica no histórico."
            trigger={<Button size="sm" variant="outline" disabled={busy}>Reabrir semana</Button>}
            onConfirm={reason => send({ action: 'reopen', weekStart: view.weekStart, sourceUid: driver.sourceUid, expectedRevision: driver.closing!.revision, reason })} />}
        </div>
        <WeeklyStatementView statement={driver.statement} title={driver.name} frozen={driver.frozen} stopDetails={driver.stopDetails}
          onShowMap={stop => setMapStop({ weekStart: view.weekStart, stop })}
          stopActions={driver.frozen || !driver.driverId ? undefined : stop => <StopActionsMenu stop={stop} driver={driver} send={send} busy={busy} />}
          footer={<>
            <AddressesPanel driver={driver} send={send} frozen={driver.frozen} busy={busy} />
            {driver.driverId && <AdvancesPanel key={driver.sourceUid + '|' + driver.statement.weekStart} driver={driver} send={send} frozen={driver.frozen} busy={busy} />}
          </>} />
      </>}
    </>}
    <WeeklyRouteDialog open={!!mapStop} onOpenChange={open => { if (!open) setMapStop(null); }}
      requestKey={mapStop ? mapStop.weekStart + '|' + mapStop.stop.stopKey : ''}
      title={'Trajeto até ' + (mapStop?.stop.orderNumber ? 'o pedido ' + mapStop.stop.orderNumber : 'a parada')}
      load={loadTrace} formatError={message} />
  </section>;
}
