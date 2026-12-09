'use client';
import { useEarnings } from '@/components/earnings/earnings-shell';
import { WeeklyClosingScreen } from '@/components/earnings/weekly-closing-screen';
import { weeklyClosingUiEnabled } from '@/lib/earnings/client';

// A chave de interface desligada esconde os links; quem abrir o endereço direto vê o aviso em vez da tela.
export default function WeeklyClosingPage() {
  if (!weeklyClosingUiEnabled) return <p className="rounded-lg border p-5 text-sm">O fechamento semanal ainda não está disponível.</p>;
  return <WeeklyClosingFinance />;
}

function WeeklyClosingFinance() {
  const { request } = useEarnings();
  return <WeeklyClosingScreen request={request} />;
}
