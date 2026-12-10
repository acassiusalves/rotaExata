// Monta as dependências das rotas de ganhos do entregador a partir de funções injetadas. É a fronteira de
// segurança do modo operador, por isso fica num arquivo sem imports de "@/": os testes rodam com as dependências falsas.
import type { WeeklyRpc } from './weekly-closing.ts';
import type { WeeklyDriverHttp } from './weekly-http.ts';

export type DriverWeeklyHttpDeps<Actor> = {
  enabled: () => boolean;
  assistHeader: string;
  // Confere o acesso do operador ao entregador e devolve de qual entregador é a leitura (lança se vencido ou inválido).
  assistAuthority: (request: Request) => Promise<{ sourceUid: string }>;
  // Conta do próprio entregador (extrato).
  driverActor: (request: Request) => Promise<Actor>;
  // Conta do operador pelo caminho do financeiro ('payment:read').
  staffActor: (request: Request) => Promise<Actor>;
  rpcFor: (actor: Actor) => WeeklyRpc;
  // Entregador da conta (para ler as rotas dele na prévia da semana atual).
  sourceUidOf: (actor: Actor) => string | null;
};

export function driverWeeklyHttpWith<Actor>(deps: DriverWeeklyHttpDeps<Actor>): WeeklyDriverHttp<Actor> {
  return {
    enabled: deps.enabled,
    actor: deps.driverActor,
    rpc: deps.rpcFor,
    sourceUidOf: deps.sourceUidOf,
    assist: async request => {
      if (!request.headers.get(deps.assistHeader)) return null;
      // O acesso vem antes da conta do operador: sem acesso válido, nada é lido.
      const { sourceUid } = await deps.assistAuthority(request);
      const actor = await deps.staffActor(request);
      return { rpc: deps.rpcFor(actor), sourceUid };
    },
  };
}
