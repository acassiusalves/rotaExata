// Ajudantes puros da prévia da semana atual (sem React, sem 'use client'): servem a tela e os testes.
import type { WeeklyDriverPage, WeeklyDriverWeek } from './weekly-contract.ts';
import { mondayOf, routeDayFromInstant } from './weekly.ts';

export const DRIVER_LIVE_URL = '/api/driver/earnings/semana-atual';

// Segunda-feira da semana de hoje, no dia de São Paulo.
export function currentWeekStart(nowMs: number): string {
  return mondayOf(routeDayFromInstant(new Date(nowMs).toISOString()));
}

// null ou a semana atual leva à prévia; outra semana, à leitura da semana salva.
export function driverWeekUrl(week: string | null, current: string): string {
  return week === null || week === current ? DRIVER_LIVE_URL : '/api/driver/earnings/semanal?week=' + week;
}

export function liveWeekOf(page: WeeklyDriverPage | undefined): WeeklyDriverWeek | null {
  if (!page?.live) return null;
  return page.weeks.find(week => week.live) ?? null;
}

// Põe a semana ao vivo na lista de uma página de semana antiga (para as setas e o seletor). Não mexe em closing.
export function withLiveWeek(page: WeeklyDriverPage, live: WeeklyDriverPage | undefined): WeeklyDriverPage {
  const liveWeek = live?.live ? liveWeekOf(live) : null;
  if (!liveWeek) return page;
  const weeks = [liveWeek, ...page.weeks.filter(week => week.weekStart !== liveWeek.weekStart)]
    .sort((a, b) => (a.weekStart < b.weekStart ? 1 : a.weekStart > b.weekStart ? -1 : 0));
  return { ...page, weeks };
}
