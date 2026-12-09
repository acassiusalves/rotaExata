'use client';

import { Settings } from 'lucide-react';
import { RouteRulesEditor } from '@/components/earnings/route-rules-editor';
import { useEarnings } from '@/components/earnings/earnings-shell';
import { WeeklyRulesEditor } from '@/components/earnings/weekly-rules-editor';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { weeklyClosingUiEnabled } from '@/lib/earnings/client';

export default function RulesPage() {
  const { request } = useEarnings();
  return <section className="flex flex-col gap-5">
    <div className="space-y-1">
      <h2 className="flex items-center gap-2 text-3xl font-bold tracking-tight"><Settings className="size-8" aria-hidden="true" />Regras de ganhos</h2>
      <p className="text-muted-foreground">Taxas por entrega, ajuda de custo e bônus que o fechamento semanal usa para calcular o que cada entregador recebe.</p>
    </div>
    {weeklyClosingUiEnabled ? <Tabs defaultValue="weekly" className="flex flex-col gap-5">
      <TabsList className="w-fit">
        <TabsTrigger value="weekly">Fechamento semanal</TabsTrigger>
        <TabsTrigger value="route" className="gap-1.5">Por rota <span className="rounded-full bg-background/70 px-1.5 text-xs text-muted-foreground">pausado</span></TabsTrigger>
      </TabsList>
      <TabsContent value="weekly" className="mt-0"><WeeklyRulesEditor request={request} /></TabsContent>
      <TabsContent value="route" className="mt-0"><RouteRulesEditor /></TabsContent>
    </Tabs> : <RouteRulesEditor />}
  </section>;
}
