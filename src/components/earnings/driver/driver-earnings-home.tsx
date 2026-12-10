'use client';
import NextLink from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useDriverResource } from '@/hooks/use-driver-resource';
import { currentWeekStart, driverWeekUrl, liveWeekOf, withLiveWeek } from '@/lib/earnings/driver-live-week';
import { homeWeekState } from '@/lib/earnings/driver-earnings-text';
import { weekStartSchema, type WeeklyDriverPage } from '@/lib/earnings/weekly-contract';
import { cashCardVisible } from '@/lib/earnings/cash-text';
import { earningsErrorText, useDriverCash, useDriverLiveWeek, useDriverWallet } from './use-driver-earnings';
import { ScreenMessage, type LinkLike } from './earnings-ui';
import { CashCard } from './cash-card';
import { WalletCard } from './wallet-card';
import { WeekSummary } from './week-summary';

const Link: LinkLike = props => <NextLink {...props} />;

// Só com a chave ligada. Erro do caixa (inclusive 404) esconde o cartão e nunca derruba a tela.
function DriverCashSection() {
  const cash = useDriverCash();
  return cash.data && cashCardVisible(cash.data) ? <CashCard cash={cash.data} Link={Link} /> : null;
}

export function DriverEarningsHome() {
  const router = useRouter();
  const requested = weekStartSchema.safeParse(useSearchParams().get('semana'));
  const wallet = useDriverWallet();
  const livePage = useDriverLiveWeek();
  const current = currentWeekStart(Date.now());
  const pastWeek = requested.success && requested.data !== current ? requested.data : null;
  const pastPage = useDriverResource<WeeklyDriverPage>(pastWeek ? driverWeekUrl(pastWeek, current) : null, 0);
  const weekPage = pastWeek ? pastPage : livePage;
  const page = pastWeek && pastPage.data ? withLiveWeek(pastPage.data, livePage.data) : weekPage.data;
  const shown = page?.closing ? page.weeks.find(week => week.weekStart === page.closing!.weekStart) : undefined;
  return <div className="space-y-4 p-4">
    <h1 className="text-xl font-semibold tracking-tight text-foreground">Meus ganhos</h1>
    {wallet.data ? <WalletCard wallet={wallet.data} Link={Link} liveWeek={liveWeekOf(livePage.data)} />
      : wallet.error ? <ScreenMessage title={earningsErrorText(wallet.error)} retry={wallet.refresh} />
        : <p role="status" className="text-sm text-muted-foreground">Carregando…</p>}
    {process.env.NEXT_PUBLIC_ROTA_CASH_ENABLED === 'true' && <DriverCashSection />}
    {page && shown && homeWeekState(page) === 'shown' ? <WeekSummary page={page} week={shown} Link={Link} onWeek={weekStart => router.replace('/driver/earnings?semana=' + weekStart)} />
      : page && homeWeekState(page) === 'missing' ? <ScreenMessage title="Não encontramos esta semana." back={{ href: '/driver/earnings', label: 'Voltar para Meus ganhos' }} Link={Link} />
      : page ? <ScreenMessage title="Nenhuma semana ainda. Ela aparece aqui quando o financeiro salvar a primeira conferência." />
        : weekPage.error ? <ScreenMessage title={earningsErrorText(weekPage.error)} retry={weekPage.refresh} />
          : <p role="status" className="text-sm text-muted-foreground">Carregando…</p>}
  </div>;
}
