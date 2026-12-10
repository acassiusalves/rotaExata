'use client';
// Filtros das abas Entregas e Recebimentos: o período (atalhos ou datas personalizadas, cortado na data de início do controle
// e em hoje) e o entregador (os entregadores da visão do caixa).
import { useState, type FormEvent } from 'react';
import { CalendarDays, Check, ChevronDown, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { CashDriverRow } from '@/lib/earnings/cash-contract';
import { CASH_PRESETS, cashCustomProblem, cashListWindow, type CashPeriod } from '@/lib/earnings/cash-period';
import { cashPeriodProblems, cashPresetLabels, cashRangeLabel, cashStartNotice } from '@/lib/earnings/cash-text';

export function CashPeriodFilter({ period, startDay, today, onChange }: {
  period: CashPeriod; startDay: string; today: string; onChange: (period: CashPeriod) => void;
}) {
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState('');
  const info = cashListWindow(period, startDay, today);
  // O rótulo mostra o período efetivo; se ele ficou vazio (todo antes do início), mostra o pedido, nunca "de" depois de "até".
  const shown = info.empty ? info.requested : info.range;
  function choose(next: CashPeriod) {
    onChange(next);
    setProblem('');
    setOpen(false);
  }
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const range = { from: String(data.get('from') ?? ''), to: String(data.get('to') ?? '') };
    const found = cashCustomProblem(range, startDay, today);
    if (found) { setProblem(cashPeriodProblems[found]); return; }
    choose({ preset: 'custom', ...range });
  }
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
    <Popover open={open} onOpenChange={next => { setOpen(next); setProblem(''); }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="h-10 gap-2 px-3 font-normal shadow-sm">
          <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />
          <span className="text-muted-foreground">Período:</span>
          <span className="font-medium">{cashPresetLabels[period.preset] + ' · ' + cashRangeLabel(shown)}</span>
          <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        <div role="group" aria-label="Atalhos de período">
          {CASH_PRESETS.map(preset => <button key={preset} type="button" aria-pressed={period.preset === preset} onClick={() => choose({ preset })}
            className={'flex w-full items-center justify-between rounded-md px-3 py-2 text-sm hover:bg-muted ' + (period.preset === preset ? 'bg-muted font-medium' : '')}>
            {cashPresetLabels[preset]}{period.preset === preset && <Check className="size-4 text-primary" aria-hidden="true" />}</button>)}
        </div>
        <form onSubmit={apply} noValidate className="mt-1 space-y-2 border-t px-3 pb-1 pt-2">
          <p className="text-xs text-muted-foreground">{cashPresetLabels.custom}</p>
          <div className="flex items-center gap-2">
            <Input type="date" name="from" aria-label="Data inicial" defaultValue={shown.from} min={startDay} max={today} className="h-9 flex-1 px-2 tabular-nums" />
            <span className="text-muted-foreground">a</span>
            <Input type="date" name="to" aria-label="Data final" defaultValue={shown.to} min={startDay} max={today} className="h-9 flex-1 px-2 tabular-nums" />
          </div>
          {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}
          <p className="text-xs text-muted-foreground">{cashStartNotice(startDay)}</p>
          <Button type="submit" size="sm" className="w-full">Aplicar</Button>
        </form>
      </PopoverContent>
    </Popover>
    {info.clamped && <span className="text-xs text-muted-foreground">{cashStartNotice(startDay)}</span>}
  </div>;
}

const ALL = 'todos';

export function CashDriverSelect({ drivers, driverId, onChange }: {
  drivers: CashDriverRow[]; driverId: string | null; onChange: (driverId: string | null) => void;
}) {
  const sorted = [...drivers].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const current = driverId ? drivers.find(driver => driver.driverId === driverId)?.name ?? 'Outro entregador' : 'Todos';
  return <Select value={driverId ?? ALL} onValueChange={value => onChange(value === ALL ? null : value)}>
    <SelectTrigger aria-label="Entregador" className="h-10 w-auto min-w-48 gap-2 shadow-sm">
      <span className="flex items-center gap-2">
        <UserRound className="size-4 text-muted-foreground" aria-hidden="true" />
        <span className="text-muted-foreground">Entregador:</span>
        <span className="font-medium"><SelectValue>{current}</SelectValue></span>
      </span>
    </SelectTrigger>
    <SelectContent>
      <SelectItem value={ALL}>Todos</SelectItem>
      {sorted.map(driver => <SelectItem key={driver.driverId} value={driver.driverId}>{driver.name}</SelectItem>)}
    </SelectContent>
  </Select>;
}
