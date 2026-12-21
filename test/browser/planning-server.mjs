import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

import { appPort, pages, source, sourcePort, project, publishableKey, requirePlanningEmulator } from './planning-data.mjs';

requirePlanningEmulator();
const userId = '413d4756-2c7e-4a6c-b75c-624147f954c0';
const sessionId = '0f9476b7-57d2-4829-9c6e-020161e0bb59';
const scopeId = '250e9645-1a90-4bdc-9b38-19f9294685ec';
const expires = Math.floor(Date.now() / 1000) + 7200;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const secret = 'sb_secret_planning_fixture';

function operator(id, sid, pagePermissions={}) {
  const profile = { id, aud:'authenticated',role:'authenticated',email:id+'@example.test',
    is_anonymous:false,factors:[],app_metadata:{},user_metadata:{} };
  const token = encode({alg:'HS256',typ:'JWT'})+'.'+encode({
    sub:id,session_id:sid,iss:source+'/auth/v1',exp:expires,aud:'authenticated',role:'authenticated',aal:'aal1',
  })+'.planning-fixture';
  const identity={userId:id,sessionId:sid,scopeId,sourceProject:project,revision:0,policyRevision:0};
  return {id,sid,profile,token,session:{
    access_token:token,refresh_token:'planning-fixture',expires_at:expires,expires_in:7200,token_type:'bearer',user:profile,
  },rpc:{
    '/rest/v1/rpc/rota_staff_source_context':{...identity,authority:'supabase'},
    '/rest/v1/rpc/rota_staff_resolve_actor':{...identity,role:'admin',name:'Operador de teste',application:'lunna',
      policy:{pagePermissions,inactivePages:[]}},
  }};
}
const planner=operator(userId,sessionId);
const limited=operator('5c87cb24-c4d7-4d0a-bf09-95f12a4ed5cc','ac547488-7aa1-4db0-846b-c414772df719',{[pages.completed]:[]});
const operators=[planner,limited];
const auth = createServer(async (req,res)=>{
  res.setHeader('Access-Control-Allow-Origin','http://127.0.0.1:' + appPort);
  res.setHeader('Access-Control-Allow-Headers','*');
  res.setHeader('Content-Type','application/json');
  const reply = (status,message) => { res.writeHead(status); res.end(JSON.stringify(message)); };
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  if (req.url === '/auth/v1/user') {
    const actor=operators.find(actor=>req.headers.authorization==='Bearer '+actor.token);
    if (actor) { reply(200,actor.profile); return; }
  }
  if (req.method === 'POST' && req.url === '/auth/v1/token?grant_type=password' && req.headers.apikey === publishableKey) {
    reply(200,req.headers['x-planning-limited'] ? limited.session : planner.session); return;
  }
  if (req.method === 'POST' && planner.rpc[req.url] && req.headers.apikey === secret) {
    const body = JSON.parse((await Array.fromAsync(req)).join(''));
    const actor=operators.find(actor=>body.p_user_id===actor.id && body.p_session_id===actor.sid);
    if (actor && body.p_scope_id===scopeId) {
      reply(200,actor.rpc[req.url]); return;
    }
  }
  console.error('[auth fixture] unexpected',req.method,req.url);
  reply(401,{ code: 'fixture_access_denied', msg: 'fixture access denied' });
});
await new Promise((resolve,reject)=>{auth.once('error',reject);auth.listen(sourcePort,'127.0.0.1',resolve);});

const next = spawn(process.execPath,['node_modules/next/dist/bin/next','dev','--turbopack','--hostname','127.0.0.1','-p',String(appPort)],{
  stdio:'inherit',env:{ PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,NEXT_TELEMETRY_DISABLED:'1',
    FIRESTORE_EMULATOR_HOST:process.env.FIRESTORE_EMULATOR_HOST, FIREBASE_PROJECT_ID:project,
    ROTA_EARNINGS_SOURCE_PROJECT:project, ROTA_EARNINGS_SCOPE_ID:scopeId, NEXT_PUBLIC_ROTA_STAFF_AUTH:'supabase',
    NEXT_PUBLIC_SUPABASE_URL:source,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:publishableKey,
    SUPABASE_EARNINGS_SECRET_KEY:secret,NEXT_PUBLIC_FIREBASE_PROJECT_ID:project,NEXT_PUBLIC_FIREBASE_API_KEY:'planning-fixture',
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN:'planning-fixture.invalid',NEXT_PUBLIC_FIREBASE_APP_ID:'1:123456789:web:planning',
  },
});
const exit = signal => next.kill(signal);
process.on('SIGTERM',()=>exit('SIGTERM'));
process.on('SIGINT',()=>exit('SIGINT'));
next.on('exit',code=>{auth.close();process.exitCode=code ?? 0;});
