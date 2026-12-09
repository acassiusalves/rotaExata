'use client';

import { useCallback,useEffect,useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card,CardContent,CardHeader,CardTitle } from '@/components/ui/card';
import { EarningsRequestError } from '@/lib/earnings/session-request';
import type { StaffProvision } from '@/lib/staff/directory-contract';
import { lunaAppUrl } from '@/lib/staff/luna-links';
import { useStaff } from './staff-session';

const endpoint='/api/staff/directory/provision';

export function StaffProvisioning({onReady}:{onReady:()=>void}) {
  const {request}=useStaff();
  const lunaLink=lunaAppUrl('/configuracoes/usuarios');
  const [pending,setPending]=useState<StaffProvision[]>([]);
  const [saving,setSaving]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');

  const load=useCallback(async(signal?:AbortSignal)=>{
    const data=await request<{pending:StaffProvision[]}>(endpoint,{signal});
    if (!signal?.aborted) setPending(data.pending);
  },[request]);
  useEffect(()=>{
    const controller=new AbortController();
    void load(controller.signal).catch(()=>{if (!controller.signal.aborted) setError('Não foi possível carregar os cadastros pendentes.');});
    return ()=>controller.abort();
  },[load]);

  async function submit(command:Record<string,unknown>) {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const result=await request<StaffProvision>(endpoint,{method:'POST',body:JSON.stringify(command)});
      if (result.state==='ready') {
        setMessage('Cadastro preparado. A pessoa deve confirmar seu e-mail e definir a senha no primeiro acesso.');
        onReady();
      }
    } catch(err) {
      const code=err instanceof EarningsRequestError ? err.code:'';
      const exists=['staff_email_exists','staff_legacy_email_exists'].includes(code);
      setError(code==='staff_provision_retired'?'O cadastro de equipe agora é feito no Luna.':
        exists?'Este e-mail já está cadastrado. Confira o vínculo antes de continuar.':'Não foi possível concluir o cadastro. Retome pela lista de pendências.');
    } finally {
      await load().catch(()=>{});
      setSaving(false);
    }
  }

  return <Card>
    <CardHeader><CardTitle>Cadastro de equipe</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p>O cadastro de equipe agora é feito no Luna.</p>
      {lunaLink && <Button variant="outline" size="sm" asChild><a href={lunaLink} target="_blank" rel="noopener noreferrer">Abrir usuários do Luna</a></Button>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {message && <p role="status" className="text-sm">{message}</p>}
      {pending.map(item=><div key={item.commandId} className="flex flex-wrap items-center justify-between gap-3 rounded border p-3">
        <div><p className="font-medium">{item.name}</p><p className="text-sm text-muted-foreground">{item.email}</p></div>
        {item.state==='reserved' ?
          <Button size="sm" variant="outline" disabled={saving} onClick={()=>void submit({action:'resume',commandId:item.commandId})}>Retomar cadastro</Button>:
          <Button variant="outline" size="sm" asChild><Link href="/driver/conta?next=%2Fdashboard">Abrir primeiro acesso</Link></Button>}
      </div>)}
    </CardContent>
  </Card>;
}
