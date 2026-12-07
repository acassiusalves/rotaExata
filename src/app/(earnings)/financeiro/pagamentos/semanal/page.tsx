'use client';
import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { earningsMessage, useEarnings } from '@/components/earnings/earnings-shell';
import { WeeklyStatementView, weeklyDayLabel } from '@/components/earnings/weekly-statement-view';
import { displayCents } from '@/lib/driver-statement';
import { defaultBrlInput, parseBrlInput } from '@/lib/earnings/currency-input';
import { addDays, MAX_MANUAL_FEE_CENTS, mondayOf, type WeeklyStopResult } from '@/lib/earnings/weekly';
import type { WeeklyCommand, WeeklyDriverView, WeeklyWeekView } from '@/lib/earnings/weekly-contract';
import { parseReaisToCents } from '@/lib/earnings/weekly-money';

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

function StopMarkForm({ stop, driver, send, busy }: { stop: WeeklyStopResult; driver: WeeklyDriverView; send: Send; busy: boolean }) {
  const mark = driver.marks.find(item => item.stopKey === stop.stopKey);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const went = String(data.get('went'));
    await send(markCommand(driver, stop, {
      cancelled: data.get('cancelled') === 'on', notOrder: data.get('notOrder') === 'on',
      ...(stop.status === 'failed' ? { wentToLocation: went === 'sim' ? true : went === 'nao' ? false : null } : {}),
      reason: String(data.get('reason')),
    }));
  }
  return <details className="mt-1 text-xs">
    <summary className="cursor-pointer text-muted-foreground underline">Ajustar parada{mark ? ' (ajustada)' : ''}</summary>
    <form onSubmit={submit} className="mt-2 flex flex-col gap-2 rounded-md border p-2">
      <label className="flex items-center gap-2"><input type="checkbox" name="cancelled" defaultChecked={mark?.cancelled} /> Cancelada / culpa do cliente ou vendedor</label>
      <label className="flex items-center gap-2"><input type="checkbox" name="notOrder" defaultChecked={mark?.notOrder} /> Não é pedido (coleta, embalagem)</label>
      {stop.status === 'failed' && <label className="flex items-center gap-2">Foi até o local?
        <select name="went" defaultValue={mark?.wentToLocation === true ? 'sim' : mark?.wentToLocation === false ? 'nao' : 'fonte'} className="h-8 rounded-md border bg-background px-2">
          <option value="fonte">Como registrado na rota</option><option value="sim">Sim</option><option value="nao">Não</option>
        </select></label>}
      <Input name="reason" required maxLength={600} placeholder="Motivo do ajuste" defaultValue={mark?.reason ?? ''} />
      <Button size="sm" type="submit" disabled={busy}>Salvar ajuste</Button>
    </form>
  </details>;
}

const manualFeeReasons: readonly string[] = ['missing_distance', 'city_not_in_policy', 'manual'];

// Taxa digitada pelo financeiro para a parada paga cuja taxa não sai da tabela (ou que já tem taxa manual).
function ManualFeeForm({ stop, driver, send, busy }: { stop: WeeklyStopResult; driver: WeeklyDriverView; send: Send; busy: boolean }) {
  const [problem, setProblem] = useState('');
  const mark = driver.marks.find(item => item.stopKey === stop.stopKey);
  const current = mark?.manualFeeCents ?? null;
  if (!stop.payable || !stop.feeReason || !manualFeeReasons.includes(stop.feeReason)) return null;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const cents = parseReaisToCents(String(data.get('fee')));
    const reason = String(data.get('reason') ?? '').trim();
    if (cents === null || cents > MAX_MANUAL_FEE_CENTS) { setProblem('Informe a taxa em reais, de 0,00 a 1.000,00 (exemplo: 17,50).'); return; }
    if (!reason) { setProblem('Informe o motivo da taxa manual.'); return; }
    setProblem('');
    if (busy) return;
    await send(markCommand(driver, stop, { manualFeeCents: cents, reason }));
  }
  async function remove() {
    setProblem('');
    if (busy) return;
    await send(markCommand(driver, stop, { manualFeeCents: null, reason: mark?.reason || 'taxa manual removida' }));
  }
  return <details className="mt-1 text-xs">
    <summary className="cursor-pointer text-muted-foreground underline">Taxa manual{current !== null ? ' (' + displayCents(current) + ')' : ''}</summary>
    <form key={mark?.updatedAt ?? 'sem-marcacao'} onSubmit={save} noValidate className="mt-2 flex flex-col gap-2 rounded-md border p-2">
      <Input name="fee" inputMode="decimal" aria-label="Taxa manual (R$)" placeholder="Taxa em R$ (ex.: 17,50)" defaultValue={defaultBrlInput(current ?? undefined)} disabled={busy} />
      <Input name="reason" maxLength={600} aria-label="Motivo da taxa manual" placeholder="Motivo da taxa manual" defaultValue={current !== null ? mark?.reason : ''} disabled={busy} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={busy}>Salvar taxa</Button>
        {current !== null && <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => void remove()}>Remover taxa manual</Button>}
      </div>
      {problem && <p role="alert" className="text-destructive">{problem}</p>}
    </form>
  </details>;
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
      {!advance.voidedAt && !frozen && <Button size="sm" variant="outline" onClick={() => {
        const reason = window.prompt('Motivo para anular este adiantamento');
        if (reason?.trim()) void send({ action: 'void_advance', weekStart: driver.statement.weekStart, advanceId: advance.id, reason: reason.trim() });
      }}>Anular</Button>}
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

function AddressesPanel({ driver, send, frozen }: { driver: WeeklyDriverView; send: Send; frozen: boolean }) {
  const pending = driver.addresses.filter(row => row.status === 'missing' || row.status === 'failed' || row.cepDivergent || row.travelMode === 'DRIVE');
  if (!pending.length || frozen) return null;
  return <section aria-labelledby="weekly-addresses" className="space-y-2 rounded-xl border bg-card p-4 text-sm">
    <h2 id="weekly-addresses" className="font-semibold">Endereços para revisar</h2>
    <ul className="space-y-2">{pending.map(row => <li key={row.addressKey} className="rounded-md border p-2">
      <p>{row.street}, CEP {row.cep}, {row.city} · {row.status === 'missing' ? 'não medido' : row.status === 'failed' ? 'o Maps não encontrou' :
        (row.distanceMeters! / 1000).toLocaleString('pt-BR') + ' km' + (row.cepDivergent ? ' · CEP divergente' : '') + (row.travelMode === 'DRIVE' ? ' · medido de carro' : '')}</p>
      <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const kmValue = Number(String(data.get('km')).replace(',', '.'));
        if (!Number.isFinite(kmValue) || kmValue < 0) return;
        void send({ action: 'set_distance', weekStart: driver.statement.weekStart, addressKey: row.addressKey,
          distanceMeters: Math.round(kmValue * 1000), reason: String(data.get('reason')) });
      }}>
        <Input name="km" inputMode="decimal" required placeholder="km no Maps (moto)" className="w-40" />
        <Input name="reason" required maxLength={600} placeholder="Como foi conferido" className="w-64" />
        <Button size="sm" type="submit">Gravar distância</Button>
      </form>
    </li>)}</ul>
  </section>;
}

export default function WeeklyClosingPage() {
  const { request } = useEarnings();
  const weekId = useId();
  const [week, setWeek] = useState(() => addDays(mondayOf(today()), -7));
  const [view, setView] = useState<WeeklyWeekView | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback((signal?: AbortSignal) => {
    setError('');
    request<WeeklyWeekView>(endpoint + '?week=' + week, { signal })
      .then(result => { if (!signal?.aborted) setView(result); })
      .catch(reason => { if (!signal?.aborted) { setView(null); setError(message(reason)); } });
  }, [request, week]);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const send = useCallback<Send>(async command => {
    setBusy(true); setError('');
    try { setView(await request<WeeklyWeekView>(endpoint, { method: 'POST', body: JSON.stringify(command) })); return true; }
    catch (reason) { setError(message(reason)); return false; }
    finally { setBusy(false); }
  }, [request]);

  const driver = view?.drivers.find(item => item.sourceUid === selected) ?? view?.drivers[0] ?? null;
  return <section className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-semibold tracking-tight">Fechamento semanal</h1>
        <p className="mt-1 text-sm text-muted-foreground">Taxas, ajuda de custo, bônus e adiantamentos de segunda a domingo.</p></div>
      <div className="space-y-1"><Label htmlFor={weekId}>Semana (qualquer dia)</Label>
        <Input id={weekId} type="date" value={week} onChange={event => event.target.value && setWeek(mondayOf(event.target.value))} /></div>
    </div>
    {error && <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm">{error}</p>}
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
          {!driver.frozen && <Button size="sm" disabled={busy || !driver.driverId || driver.statement.provisional}
            onClick={() => { if (window.confirm('Fechar a semana congela o extrato de ' + driver.name + '. Continuar?'))
              void send({ action: 'save', weekStart: view.weekStart, sourceUid: driver.sourceUid, expectedRevision: driver.closing?.revision ?? 0, close: true }); }}>Fechar semana</Button>}
          {driver.frozen && driver.closing && <Button size="sm" variant="outline" disabled={busy} onClick={() => {
            const reason = window.prompt('Motivo para reabrir a semana');
            if (reason?.trim()) void send({ action: 'reopen', weekStart: view.weekStart, sourceUid: driver.sourceUid, expectedRevision: driver.closing!.revision, reason: reason.trim() });
          }}>Reabrir semana</Button>}
        </div>
        <WeeklyStatementView statement={driver.statement} title={driver.name} frozen={driver.frozen}
          stopActions={driver.frozen || !driver.driverId ? undefined : stop => <>
            <StopMarkForm stop={stop} driver={driver} send={send} busy={busy} />
            <ManualFeeForm stop={stop} driver={driver} send={send} busy={busy} />
          </>}
          footer={<>
            <AddressesPanel driver={driver} send={send} frozen={driver.frozen} />
            {driver.driverId && <AdvancesPanel key={driver.sourceUid + '|' + driver.statement.weekStart} driver={driver} send={send} frozen={driver.frozen} busy={busy} />}
          </>} />
      </>}
    </>}
  </section>;
}
