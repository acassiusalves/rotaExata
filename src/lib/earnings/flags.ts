// Chaves de interface dos ganhos. Módulo comum, sem diretiva de cliente: Server Components também leem estas chaves
// (num módulo de cliente cada export vira referência de cliente, sempre verdadeira no servidor).
import { nativeDriverEnabled } from '../driver/mode.ts';

export const nativeEarningsEnabled = process.env.NEXT_PUBLIC_ROTA_EARNINGS_ENABLED === 'true';
export const weeklyClosingUiEnabled = process.env.NEXT_PUBLIC_ROTA_EARNINGS_WEEKLY_ENABLED === 'true';
// As telas novas usam a sessão nova do app e o fechamento semanal: só valem com as três condições.
export const driverEarningsHomeEnabled = process.env.NEXT_PUBLIC_ROTA_EARNINGS_DRIVER_HOME === 'true' && nativeDriverEnabled && weeklyClosingUiEnabled;
