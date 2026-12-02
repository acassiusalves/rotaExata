'use client';

import { useCallback,useEffect,useRef,useState } from 'react';
import { retainAuthorizedStaffData } from '@/lib/staff/query-refresh';

export function useStaffQuery<T>(
  load:(signal:AbortSignal)=>Promise<T>,interval:number|false=10_000,enabled=true,refreshOnForeground=true,
) {
  const [data,setData]=useState<T>();
  const [error,setError]=useState<unknown>();
  const [trigger,setTrigger]=useState(0);
  const activeQuery=useRef<AbortController>();
  const refresh=useCallback(()=>setTrigger(count=>count+1),[]);
  const cancel=useCallback(()=>activeQuery.current?.abort(),[]);
  const replaceData=useCallback((next:T|undefined,error?:unknown)=>{
    setData(next);
    setError(error);
  },[]);

  useEffect(()=>{
    if (!enabled) return;
    const controller=new AbortController();
    activeQuery.current=controller;
    let timer:number|undefined;
    let pending=false;
    let failures=0;
    async function run() {
      if (pending || controller.signal.aborted) return;
      pending=true;
      try {
        const next=await load(controller.signal);
        if (controller.signal.aborted) return;
        replaceData(next);
        failures=0;
      } catch (err) {
        if (controller.signal.aborted) return;
        if (!retainAuthorizedStaffData(err,navigator.onLine)) setData(undefined);
        setError(err);
        failures++;
      } finally {
        pending=false;
        if (interval!==false && !controller.signal.aborted) {
          timer=window.setTimeout(foreground,Math.min(60_000,interval*2**failures));
        }
      }
    }
    function foreground() {
      window.clearTimeout(timer);
      if (document.visibilityState==='visible') void run();
    }
    void run();
    if (refreshOnForeground) {
      document.addEventListener('visibilitychange',foreground);
      window.addEventListener('online',foreground);
    }
    return ()=>{
      controller.abort();
      if (activeQuery.current===controller) activeQuery.current=undefined;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',foreground);
      window.removeEventListener('online',foreground);
    };
  },[load,interval,trigger,enabled,refreshOnForeground,replaceData]);

  return {data:enabled ? data:undefined,error:enabled ? error:undefined,loading:enabled && data===undefined && !error,refresh,cancel,replaceData};
}
