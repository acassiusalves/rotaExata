export const staffBoardOpeningHeader='X-Rota-Board-Opening';
export type StaffBoardOpeningSource='supabase'|'firestore';

const openingMark='rota-board-first-services';
const openingPattern=/^(supabase|firestore),(navigate|reload),([1-9]\d{0,7}),([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;

export function isStaffBoardChrome(agent:string,brands?:string|null) {
  return /\b(?:Chrome|CriOS)\/\d+/.test(agent) &&
    !/\b(?:Edg(?:A|iOS)?|OPR|SamsungBrowser|Vivaldi|Electron|YaBrowser|DuckDuckGo|HeadlessChrome)\//.test(agent) &&
    (!brands || /"Google Chrome";/.test(brands));
}

export function measureStaffBoardOpening(source:StaffBoardOpeningSource) {
  if (document.visibilityState!=='visible' || !isStaffBoardChrome(navigator.userAgent) ||
      !globalThis.crypto?.randomUUID || performance.getEntriesByName(openingMark,'mark').length) return;
  const navigation=performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming|undefined;
  if (!navigation || (navigation.type!=='navigate' && navigation.type!=='reload') ||
      new URL(navigation.name).pathname!=='/routes') return;
  const durationMs=Math.max(1,Math.round(performance.mark(openingMark).startTime));
  return `${source},${navigation.type},${durationMs},${crypto.randomUUID()}`;
}

export function parseStaffBoardOpening(value:string) {
  const match=openingPattern.exec(value);
  if (!match) return;
  const [,source,navigation,durationMs,sampleId]=match;
  return {source,navigation,durationMs:Number(durationMs),sampleId};
}
