'use client';
// Seletor de semana (segunda a domingo) com o calendário do sistema num popover.
import { useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { ptBR } from 'date-fns/locale';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { addDays, mondayOf } from '@/lib/earnings/weekly';
import { weeklyDayLabel } from './weekly-statement-view';

export function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function weekLabel(weekStart: string) {
  return weeklyDayLabel(weekStart) + ' a ' + weeklyDayLabel(addDays(weekStart, 6)) + '/' + addDays(weekStart, 6).slice(0, 4);
}

function dayOf(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}
function dayText(date: Date) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

// Escolha da semana: o calendário do sistema num popover. Clicar em qualquer dia escolhe a semana dele (segunda a domingo).
export function WeekPicker({ week, disabled, onChange, minWeek, align = 'end', className }: {
  week: string; disabled: boolean; onChange: (week: string) => void;
  // Primeira semana que pode ser escolhida (segunda-feira); as anteriores ficam apagadas.
  minWeek?: string; align?: 'start' | 'end'; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const current = mondayOf(today());
  const choose = (value: string) => { onChange(mondayOf(value)); setOpen(false); };
  // Com semana mínima (escolher quando algo começa), os atalhos olham para a frente e para a semana passada, se ela ainda valer.
  const presets: [string, string][] = (minWeek
    ? [['Semana passada', addDays(current, -7)], ['Esta semana', current], ['Próxima semana', addDays(current, 7)], ['Daqui a 2 semanas', addDays(current, 14)]] as [string, string][]
    : [['Esta semana', current], ['Semana passada', addDays(current, -7)], ['Semana retrasada', addDays(current, -14)]] as [string, string][])
    .filter(([, value]) => !minWeek || value >= minWeek);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="ghost" className={cn('h-10 gap-2 rounded-none px-4 font-medium', className)} disabled={disabled} aria-label={'Semana de ' + weekLabel(week) + '. Escolher outra semana'}>
        <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />{weekLabel(week)}
      </Button>
    </PopoverTrigger>
    <PopoverContent align={align} className="w-auto p-0">
      <div className="flex flex-col sm:flex-row">
        <div className="space-y-0.5 border-b bg-muted/30 p-2 sm:w-40 sm:border-b-0 sm:border-r">
          {presets.map(([label, value]) => <Button key={label} type="button" variant={value === week ? 'secondary' : 'ghost'} size="sm"
            className="h-8 w-full justify-start px-2 text-xs font-normal" onClick={() => choose(value)}>{label}</Button>)}
        </div>
        <Calendar mode="single" locale={ptBR} weekStartsOn={1} selected={dayOf(week)} defaultMonth={dayOf(week)}
          onSelect={date => date && choose(dayText(date))}
          disabled={minWeek ? { before: dayOf(minWeek) } : undefined}
          modifiers={{ semana: { from: dayOf(week), to: dayOf(addDays(week, 6)) } }}
          modifiersClassNames={{ semana: 'bg-primary/15 text-foreground rounded-none' }} />
      </div>
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">{minWeek ? 'Clique em qualquer dia para escolher a semana dele, de segunda a domingo.' : 'Clique em qualquer dia para ver a semana dele, de segunda a domingo.'}</p>
    </PopoverContent>
  </Popover>;
}
