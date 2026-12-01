export const staffBoardOpeningHeader='X-Rota-Board-Opening';
export type StaffBoardOpeningSource='supabase'|'firestore';

const openingMark='rota-board-first-services';
const openingPattern=/^(supabase|firestore),(navigate|reload),([1-9]\d{0,7}),([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
let openingAbandoned=false;

export function isStaffBoardChrome(agent:string,brands?:string|null) {
  return /\b(?:Chrome|CriOS)\/\d+/.test(agent) &&
    !/\b(?:Edg(?:A|iOS)?|OPR|SamsungBrowser|Vivaldi|Electron|YaBrowser|DuckDuckGo|HeadlessChrome)\//.test(agent) &&
    (!brands || /"Google Chrome";/.test(brands));
}

function initialRoutesNavigation() {
  const navigation=performance.getEntriesByType('navigation')[0] as (PerformanceNavigationTiming & {activationStart?:number})|undefined;
  if (!navigation || (navigation.type!=='navigate' && navigation.type!=='reload') ||
      (navigation.activationStart ?? 0)>0 || new URL(navigation.name).pathname!=='/routes') return;
  return navigation;
}

export function watchStaffBoardOpening(pathname:string) {
  if (openingAbandoned || !isStaffBoardChrome(navigator.userAgent) || !initialRoutesNavigation()) return;
  if (pathname!=='/routes') {
    openingAbandoned=true;
    return;
  }
  const visibility=()=>{if (document.visibilityState!=='visible') openingAbandoned=true;};
  visibility();
  document.addEventListener('visibilitychange',visibility);
  return ()=>{
    if (window.location.pathname!=='/routes') openingAbandoned=true;
    document.removeEventListener('visibilitychange',visibility);
  };
}

export function measureStaffBoardOpening(source:StaffBoardOpeningSource) {
  if (openingAbandoned || document.visibilityState!=='visible' || !isStaffBoardChrome(navigator.userAgent) ||
      !globalThis.crypto?.randomUUID || performance.getEntriesByName(openingMark,'mark').length) return;
  const navigation=initialRoutesNavigation();
  if (!navigation || (PerformanceObserver.supportedEntryTypes.includes('visibility-state') &&
      performance.getEntriesByType('visibility-state').some(entry=>entry.name==='hidden'))) return;
  const durationMs=Math.max(1,Math.round(performance.mark(openingMark).startTime));
  return `${source},${navigation.type},${durationMs},${crypto.randomUUID()}`;
}

export function parseStaffBoardOpening(value:string) {
  const match=openingPattern.exec(value);
  if (!match) return;
  const [,source,navigation,durationMs,sampleId]=match;
  return {source,navigation,durationMs:Number(durationMs),sampleId};
}
