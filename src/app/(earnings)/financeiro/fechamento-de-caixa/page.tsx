'use client';
import { earningsMessage, useEarnings } from '@/components/earnings/earnings-shell';
import { CashClosingScreen } from '@/components/earnings/cash-closing-screen';
import { useLayoutIdentity } from '@/components/staff/staff-session';

// A chave desligada esconde o item do menu; quem abrir o endereço direto vê o aviso em vez da tela (a API também responde 404).
export default function CashClosingPage() {
  if (process.env.NEXT_PUBLIC_ROTA_CASH_ENABLED !== 'true') return <p className="rounded-lg border p-5 text-sm">O fechamento de caixa ainda não está disponível.</p>;
  return <CashClosingFinance />;
}

function CashClosingFinance() {
  const { request } = useEarnings();
  const { userRole } = useLayoutIdentity();
  // Desfazer recebimento é só de admin e sócio; o servidor recusa os outros papéis mesmo assim.
  return <CashClosingScreen request={request} canVoid={userRole === 'admin' || userRole === 'socio'} fallbackMessage={earningsMessage} />;
}
