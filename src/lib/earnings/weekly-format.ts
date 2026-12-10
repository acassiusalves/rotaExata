// Formatos de texto sem React, para o node --test importar (o weekly-statement-view.tsx reexporta).
export function km(meters: number | null) {
  return meters === null ? '–' : (meters / 1000).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' km';
}
export function percent(basisPoints: number | null) {
  return basisPoints === null ? '–' : (basisPoints / 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '%';
}
// Nomes de cidades em lista corrida: "A, B e C".
export function cityList(names: string[]) {
  return names.length > 1 ? names.slice(0, -1).join(', ') + ' e ' + names[names.length - 1] : names[0] ?? '';
}
