'use client';

import { StaffRefreshNotice } from '@/components/staff/staff-refresh-notice';
import { DeliveryPhoto } from '@/components/delivery/delivery-photo';

import * as React from 'react';
import {
  FileText,
  Download,
  Search,
  Filter,
  Calendar,
  User,
  MapPin,
  TrendingUp,
  Package,
  DollarSign,
  Clock,
  CheckCircle,
  XCircle,
  AlertCircle,
  Eye,
  BarChart3,
  Sunrise,
  Sunset,
  Sparkles,
  Loader2,
  SlidersHorizontal,
  Pencil,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import type { Timestamp } from 'firebase/firestore';
import { useOptionalStaff } from '@/components/staff/staff-session';
import { nativeStaffEnabled } from '@/lib/staff/mode';
import { aiPaymentMethods } from '@/lib/staff/reports-contract';
import { staffRouteDates } from '@/lib/staff/route-dates';
import { csvCell, reportDayBounds, reportErrorMessage, useReportPagination, useReportPageReset, useStaffReportCommandIds, useStaffReportData } from '@/components/reports/use-staff-report-data';
import { Pagination } from '@/components/ui/pagination';
import { useToast } from '@/hooks/use-toast';
import { Checkbox } from '@/components/ui/checkbox';
import type { PlaceValue, RouteInfo } from '@/lib/types';
import { format, subDays } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DatePickerWithPresets } from '@/components/ui/date-picker-with-presets';
import { Progress } from '@/components/ui/progress';
import {
  DeliveryReportEditDialog,
  type DeliveryReportEditValues,
} from '@/components/reports/delivery-report-edit-dialog';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import type { ActivityChange, Payment } from '@/lib/types';

// Tipos para conciliação com IA
type AIReconciliationResult = {
  routeId: string;
  stopIndex: number;
  customerName?: string;
  expectedValue: number;
  extractedValue: number;
  success: boolean;
  reconciled: boolean;
  difference: number;
  error?: string;
};

type AIReconciliationSummary = {
  total: number;
  reconciled: number;
  failed: number;
  aiErrors: number;
  valueMismatch: number;
};

type RouteDocument = RouteInfo & {
  id: string;
  name: string;
  status: 'dispatched' | 'in_progress' | 'completed' | 'completed_auto';
  driverInfo: {
    name: string;
    vehicle: { type: string; plate: string };
  } | null;
  driverId?: string;
  plannedDate: Date | Timestamp;
  revision?: string;
  sortDate?: string;
};

type DeliveryReport = {
  routeId: string;
  routeCode?: string; // Código da rota (ex: LNS-0038-6)
  routeName: string;
  driverName: string;
  stopIndex: number;
  stopId: string; // ID único da parada para identificação
  revision?: string;
  customerName: string;
  address: string;
  street?: string;
  city?: string;
  orderNumber?: string;
  deliveryStatus?: 'completed' | 'failed';
  completedAt?: Date;
  arrivedAt?: Date;
  failureReason?: string;
  wentToLocation?: boolean;
  attemptPhotoUrl?: string;
  phone?: string;
  notes?: string;
  driverNotes?: string | null;
  plannedDate: Date;
  payments?: Payment[];
  photoUrl?: string;
  signatureUrl?: string;
  reconciled?: boolean;
  reconciledAt?: Date | Timestamp;
  reconciledBy?: string;
  reconciledMethod?: 'manual' | 'ai';
  aiExtractedValue?: number;
  // Campo Lunna
  expectedValue?: number; // Valor esperado do pedido Lunna
};

const formatCurrency = (value: number) => {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
};

const formatPaymentSummary = (payments?: Payment[]) => {
  if (!payments || payments.length === 0) return 'Nenhum pagamento';

  return payments
    .map(payment => `${payment.method || 'sem método'} ${formatCurrency(payment.value || 0)}`)
    .join(', ');
};

// Função para determinar o período (Matutino, Vespertino ou Noturno)
// Usa a mesma lógica da página de Rotas Ativas - baseado no horário planejado da rota
const getPeriodInfo = (date: Date | Timestamp) => {
  const hour = date instanceof Date ? date.getHours() : date.toDate().getHours();

  // Matutino: 8h - 11h59 (Azul)
  if (hour >= 8 && hour < 12) {
    return {
      period: 'Matutino',
      icon: Sunrise,
      color: '#3B82F6', // Azul (bg-blue-500)
      bgColor: 'bg-blue-100',
      textColor: 'text-blue-800',
      borderColor: 'border-blue-300',
    };
  }
  // Vespertino: 12h - 18h59 (Laranja)
  else if (hour >= 12 && hour < 19) {
    return {
      period: 'Vespertino',
      icon: Sunset,
      color: '#F97316', // Laranja (bg-orange-500)
      bgColor: 'bg-orange-100',
      textColor: 'text-orange-800',
      borderColor: 'border-orange-300',
    };
  }
  // Noturno: 19h+ ou antes das 8h (Roxo)
  else {
    return {
      period: 'Noturno',
      icon: Sunset,
      color: '#A855F7', // Roxo (bg-purple-500)
      bgColor: 'bg-purple-100',
      textColor: 'text-purple-800',
      borderColor: 'border-purple-300',
    };
  }
};

// Funções para extrair rua e cidade do campo address quando campos estruturados não existem
// Formatos comuns:
// Google: "Rua X, 123 - Bairro, Cidade - UF, 12345-678, Brasil"
// Lunna:  "Rua X, 123, Bairro, Cidade, CEP 12345-678"
const extractStreetFromAddress = (address?: string): string => {
  if (!address) return '';
  // Pegar tudo antes do primeiro " - " (formato Google) ou até a 2a vírgula (formato Lunna)
  const dashParts = address.split(' - ');
  if (dashParts.length >= 2) return dashParts[0].trim();
  // Fallback: pegar "Rua X, 123" (duas primeiras partes separadas por vírgula)
  const commaParts = address.split(',');
  if (commaParts.length >= 2) return `${commaParts[0].trim()}, ${commaParts[1].trim()}`;
  return address.trim();
};

const extractCityFromAddress = (address?: string): string => {
  if (!address) return '';
  // Formato Google: "Rua X, 123 - Bairro, Cidade - UF, CEP, Brasil"
  const dashParts = address.split(' - ');
  if (dashParts.length >= 3) {
    // Parte do meio contém "Bairro, Cidade" — pegar último item antes do " - UF"
    const middleParts = dashParts.slice(1, -1).join(' - ');
    const commaItems = middleParts.split(',');
    return commaItems[commaItems.length - 1]?.trim() || '';
  }
  if (dashParts.length === 2) {
    // "Rua X, 123 - Cidade, UF" → pegar primeira parte após o dash
    return dashParts[1].split(',')[0]?.trim() || '';
  }
  // Formato Lunna: "Rua X, 123, Bairro, Cidade, CEP 12345-678"
  const commaParts = address.split(',').map(p => p.trim());
  if (commaParts.length >= 4) {
    // Cidade geralmente é a penúltima parte (antes do CEP)
    const candidate = commaParts[commaParts.length - 2];
    if (candidate && !candidate.match(/^\d/) && !candidate.startsWith('CEP')) return candidate;
    return commaParts[commaParts.length - 3] || '';
  }
  return '';
};

function reportDate(value:Date|Timestamp|string|undefined|null) {
  const date=value instanceof Date ? value : typeof value==='string' ? new Date(value) : value?.toDate?.();
  return date && Number.isFinite(date.getTime()) ? date:undefined;
}

function sortReportRoutes(rows:RouteDocument[]) {
  return [...rows].sort((a,b)=>(b.sortDate ?? '').localeCompare(a.sortDate ?? '') || a.id.localeCompare(b.id));
}

const deliveryKey=(delivery:DeliveryReport)=>JSON.stringify([delivery.routeId,delivery.stopIndex,delivery.stopId]);
const stopReference=(delivery:DeliveryReport)=>({index:delivery.stopIndex,id:delivery.stopId || undefined});

function groupSelectedDeliveries(deliveries:DeliveryReport[]) {
  const groups=new Map<string,{routeId:string;revision:string;stops:ReturnType<typeof stopReference>[]}>();
  for (const delivery of deliveries) {
    if (!delivery.revision) throw new Error('Revisão da rota indisponível.');
    const group=groups.get(delivery.routeId) ?? {routeId:delivery.routeId,revision:delivery.revision,stops:[]};
    group.stops.push(stopReference(delivery));
    groups.set(delivery.routeId,group);
  }
  return [...groups.values()];
}

export default function ReportsPage() {
  const [legacyRoutes,setRoutes]=React.useState<RouteDocument[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);

  // Filtros
  const [searchTerm, setSearchTerm] = React.useState('');
  const [selectedDriver, setSelectedDriver] = React.useState<string>('all');
  const [selectedStatus, setSelectedStatus] = React.useState<string>('all');
  const [selectedReconciliation, setSelectedReconciliation] = React.useState<string>('all');
  const [selectedPaymentMethod, setSelectedPaymentMethod] = React.useState<string>('all');
  const [selectedPeriod, setSelectedPeriod] = React.useState<string>('all');
  const [selectedRouteStatus, setSelectedRouteStatus] = React.useState<string>('all');
  const [startDate, setStartDate] = React.useState<Date>(subDays(new Date(), 7));
  const [endDate, setEndDate] = React.useState<Date>(new Date());
  const [dateFilterType, setDateFilterType] = React.useState<'completed' | 'planned'>('planned');

  // Dialog
  const [selectedDelivery, setSelectedDelivery] = React.useState<DeliveryReport | null>(null);
  const [isDetailsOpen, setIsDetailsOpen] = React.useState(false);
  const [editingDelivery, setEditingDelivery] = React.useState<DeliveryReport | null>(null);
  const [isEditOpen, setIsEditOpen] = React.useState(false);
  const [isSavingDeliveryEdit, setIsSavingDeliveryEdit] = React.useState(false);

  // Seleção para conciliação
  const [selectedDeliveryIds, setSelectedDeliveryIds] = React.useState<Set<string>>(new Set());
  const [isReconciling, setIsReconciling] = React.useState(false);
  const { toast } = useToast();

  // Estados para conciliação com IA
  const [isAIReconciling, setIsAIReconciling] = React.useState(false);
  const [aiProgress, setAiProgress] = React.useState(0);
  const [aiResultsDialogOpen, setAiResultsDialogOpen] = React.useState(false);
  const [aiResults, setAiResults] = React.useState<AIReconciliationResult[]>([]);
  const [aiSummary, setAiSummary] = React.useState<AIReconciliationSummary | null>(null);

  // Visibilidade de colunas
  const [columnVisibility, setColumnVisibility] = React.useState<Record<string, boolean>>({
    select: true,
    routeCode: true,
    routeStatus: true,
    date: true,
    routeName: true,
    driverName: true,
    stopIndex: true,
    customerName: true,
    orderNumber: true,
    status: true,
    period: true,
    street: true,
    city: true,
    value: true,
    actions: true,
  });

  const columnLabels: Record<string, string> = {
    routeCode: 'Nº Rota',
    routeStatus: 'Status Rota',
    date: 'Data',
    routeName: 'Rota',
    driverName: 'Motorista',
    stopIndex: 'Parada',
    customerName: 'Cliente',
    orderNumber: 'Pedido',
    status: 'Status',
    period: 'Período de Execução',
    street: 'Rua',
    city: 'Cidade',
    value: 'Valor',
  };

  const toggleColumnVisibility = (key: string) => {
    setColumnVisibility(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const visibleColumnCount = Object.values(columnVisibility).filter(Boolean).length;

  const handleDateRangeChange = (start: Date, end: Date) => {
    setStartDate(start);
    setEndDate(end);
  };

  const staff=useOptionalStaff();
  const commandId=useStaffReportCommandIds();
  const bounds=reportDayBounds(startDate,endDate);
  const reportPath='/api/staff/reports?'+new URLSearchParams({
    view:'general',clock:dateFilterType,start:bounds.start.toISOString(),end:bounds.end.toISOString(),
  });
  const nativeReport=useStaffReportData<RouteDocument,'routes'>(reportPath,'routes');

  React.useEffect(() => {
    if (nativeStaffEnabled) return;
    let cancelled=false;
    let unsubscribe:(()=>void)|undefined;
    const bounds=reportDayBounds(startDate,endDate);
    const start=bounds.start.getTime();
    const end=bounds.end.getTime();
    setIsLoading(true);
    void Promise.all([import('@/lib/firebase/client'),import('firebase/firestore')])
      .then(([{db},{collection,query,where,onSnapshot}])=>{
        if (cancelled) return;
        unsubscribe=onSnapshot(query(collection(db,'routes'),where('status','in',['dispatched','in_progress','completed','completed_auto'])),
          snapshot=>{
            const rows=snapshot.docs.flatMap(doc=>{
              const route={...doc.data(),id:doc.id} as RouteDocument;
              const latest=Math.max(...(route.stops??[]).map(stop=>reportDate(stop.completedAt)?.getTime() ?? 0));
              const instant=dateFilterType==='planned' ? reportDate(route.plannedDate)?.getTime() : latest;
              return instant!==undefined && instant>=start && instant<end ? [{...route,sortDate:new Date(instant).toISOString()}]:[];
            });
            setRoutes(sortReportRoutes(rows));
            setIsLoading(false);
          },error=>{console.error('Error fetching routes:',error);setIsLoading(false);});
      }).catch(error=>{if (!cancelled) {console.error(error);setIsLoading(false);}});
    return ()=>{cancelled=true;unsubscribe?.();};
  }, [startDate,endDate,dateFilterType]);

  const routes=React.useMemo(()=>nativeStaffEnabled ?
    sortReportRoutes(staffRouteDates<RouteDocument[]>(nativeReport.data ?? [])):legacyRoutes,[nativeReport.data,legacyRoutes]);

  const derivedDeliveries=React.useMemo(()=>routes.flatMap(route=>{
      const plannedDate=reportDate(route.plannedDate);
      if (!plannedDate) return [];
      return (route.stops??[]).flatMap((stop,index)=>!stop ? [] : [{
        routeId:route.id,routeCode:route.code,routeName:route.name,
        driverName:route.driverInfo?.name || 'Sem motorista',
        stopIndex:index,stopId:stop.id,revision:route.revision,
        customerName:stop.customerName || 'Cliente não informado',
        address:stop.address || stop.addressString || '',
        street:stop.rua || stop.street || extractStreetFromAddress(stop.address),
        city:stop.cidade || stop.city || extractCityFromAddress(stop.address),
        orderNumber:typeof stop.orderNumber==='string' ? stop.orderNumber:undefined,
        deliveryStatus:stop.deliveryStatus==='completed' || stop.deliveryStatus==='failed' ? stop.deliveryStatus:undefined,
        completedAt:reportDate(stop.completedAt),arrivedAt:reportDate(stop.arrivedAt),
        failureReason:stop.failureReason,wentToLocation:stop.wentToLocation,attemptPhotoUrl:stop.attemptPhotoUrl,
        phone:stop.phone,notes:stop.notes,driverNotes:stop.driverNotes,plannedDate,payments:stop.payments,
        photoUrl:stop.photoUrl,signatureUrl:stop.signatureUrl,
        reconciled:stop.reconciled || false,reconciledAt:reportDate(stop.reconciledAt),
        reconciledBy:stop.reconciledBy,reconciledMethod:stop.reconciledMethod,aiExtractedValue:stop.aiExtractedValue,
        expectedValue:stop.expectedValue,
      } satisfies DeliveryReport]);
    }),[routes]);
  const [localDeliveries,setLocalDeliveries]=React.useState<DeliveryReport[]>([]);
  const deliveries=nativeStaffEnabled ? derivedDeliveries:localDeliveries;
  React.useEffect(()=>{
    if (!nativeStaffEnabled) {
      setLocalDeliveries(derivedDeliveries);
      return;
    }
    setSelectedDelivery(previous=>previous ? derivedDeliveries.find(row=>deliveryKey(row)===deliveryKey(previous)) ?? null:null);
  },[derivedDeliveries]);

  // Lista de motoristas únicos
  const drivers = React.useMemo(() => {
    const uniqueDrivers = new Set(deliveries.map(d => d.driverName));
    return Array.from(uniqueDrivers).sort();
  }, [deliveries]);

  const filteredDeliveries=React.useMemo(() => {
    let filtered = [...deliveries];

    // Filtro por busca
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      filtered = filtered.filter(
        d =>
          d.customerName?.toLowerCase().includes(search) ||
          d.address?.toLowerCase().includes(search) ||
          d.street?.toLowerCase().includes(search) ||
          d.city?.toLowerCase().includes(search) ||
          d.orderNumber?.toLowerCase().includes(search) ||
          d.routeName?.toLowerCase().includes(search) ||
          d.driverName?.toLowerCase().includes(search)
      );
    }

    // Filtro por motorista
    if (selectedDriver !== 'all') {
      filtered = filtered.filter(d => d.driverName === selectedDriver);
    }

    // Filtro por status
    if (selectedStatus !== 'all') {
      if (selectedStatus === 'pending') {
        filtered = filtered.filter(d => !d.deliveryStatus);
      } else {
        filtered = filtered.filter(d => d.deliveryStatus === selectedStatus);
      }
    }

    // Filtro por conciliação
    if (selectedReconciliation !== 'all') {
      if (selectedReconciliation === 'reconciled') {
        filtered = filtered.filter(d => d.reconciled);
      } else if (selectedReconciliation === 'not_reconciled') {
        filtered = filtered.filter(d => !d.reconciled);
      }
    }

    // Filtro por forma de pagamento
    if (selectedPaymentMethod !== 'all') {
      filtered = filtered.filter(d => {
        // Verifica se a entrega tem pagamentos e se algum deles corresponde ao método selecionado
        return d.payments && d.payments.some(payment => payment.method === selectedPaymentMethod);
      });
    }

    // Filtro por período do dia (Matutino/Vespertino/Noturno)
    // Baseado no horário planejado da rota, não no horário de conclusão
    if (selectedPeriod !== 'all') {
      filtered = filtered.filter(d => {
        const periodInfo = getPeriodInfo(d.plannedDate);
        return periodInfo.period.toLowerCase() === selectedPeriod.toLowerCase();
      });
    }

    // Filtro por status da rota (Em Andamento vs Finalizadas)
    if (selectedRouteStatus === 'active') {
      filtered = filtered.filter(d => {
        const route = routes.find(r => r.id === d.routeId);
        return route && ['dispatched', 'in_progress'].includes(route.status);
      });
    } else if (selectedRouteStatus === 'completed') {
      filtered = filtered.filter(d => {
        const route = routes.find(r => r.id === d.routeId);
        return route && ['completed', 'completed_auto'].includes(route.status);
      });
    }

    return filtered;
  }, [deliveries, searchTerm, selectedDriver, selectedStatus, selectedReconciliation, selectedPaymentMethod, selectedPeriod, selectedRouteStatus, routes]);

  // Estatísticas
  const stats = React.useMemo(() => {
    const total = filteredDeliveries.length;
    const completed = filteredDeliveries.filter(d => d.deliveryStatus === 'completed').length;
    const failed = filteredDeliveries.filter(d => d.deliveryStatus === 'failed').length;
    const pending = total - completed - failed;

    const completionRate = total > 0 ? (completed / total) * 100 : 0;

    const totalRevenue = filteredDeliveries
      .filter(d => d.deliveryStatus === 'completed' && d.payments)
      .reduce((sum, d) => {
        const deliveryTotal = selectedPaymentMethod !== 'all'
          ? d.payments?.filter(p => p.method === selectedPaymentMethod).reduce((s, p) => s + (p.value || 0), 0) || 0
          : d.payments?.reduce((s, p) => s + (p.value || 0), 0) || 0;
        return sum + deliveryTotal;
      }, 0);

    return {
      total,
      completed,
      failed,
      pending,
      completionRate: completionRate.toFixed(1),
      totalRevenue,
    };
  }, [filteredDeliveries, selectedPaymentMethod]);

  // Contador de paradas conciliáveis
  const reconcilableStops = React.useMemo(() => {
    return filteredDeliveries.filter(d =>
      d.deliveryStatus === 'completed' && !d.reconciled
    ).length;
  }, [filteredDeliveries]);

  const pagination=useReportPagination(filteredDeliveries);
  const resetFilters=[searchTerm,selectedDriver,selectedStatus,selectedReconciliation,selectedPaymentMethod,
    selectedPeriod,selectedRouteStatus,startDate,endDate,dateFilterType];
  useReportPageReset(pagination.setPage,...resetFilters);
  const filterKey=JSON.stringify(resetFilters);
  React.useEffect(()=>setSelectedDeliveryIds(new Set()),[filterKey]);

  // Funções de seleção para conciliação
  const handleToggleSelection = (delivery: DeliveryReport) => {
    const stopId=deliveryKey(delivery);

    // Validar se a parada pode ser conciliada
    if (delivery && delivery.deliveryStatus !== 'completed') {
      toast({
        variant: 'destructive',
        title: 'Parada não concluída',
        description: 'Apenas paradas entregues podem ser conciliadas.',
      });
      return;
    }

    setSelectedDeliveryIds(prev => {
      const newSet = new Set(prev);
      if (newSet.has(stopId)) {
        newSet.delete(stopId);
      } else {
        newSet.add(stopId);
      }
      return newSet;
    });
  };

  const handleToggleSelectAll = () => {
    const keys=filteredDeliveries.filter(delivery=>delivery.deliveryStatus==='completed').map(deliveryKey);
    setSelectedDeliveryIds(keys.every(key=>selectedDeliveryIds.has(key)) ? new Set() : new Set(keys));
  };

  const handleReconcileSelected = async () => {
    if (selectedDeliveryIds.size === 0) {
      toast({
        variant: 'destructive',
        title: 'Nenhuma entrega selecionada',
        description: 'Selecione pelo menos uma entrega para conciliar.',
      });
      return;
    }

    // Verificar se todas as entregas selecionadas foram concluídas
    const selectedDeliveries = deliveries.filter(d => selectedDeliveryIds.has(deliveryKey(d)));
    const pendingDeliveries = selectedDeliveries.filter(d => d.deliveryStatus !== 'completed');

    if (pendingDeliveries.length > 0) {
      toast({
        variant: 'destructive',
        title: 'Entregas pendentes selecionadas',
        description: `${pendingDeliveries.length} ${pendingDeliveries.length === 1 ? 'entrega não foi concluída' : 'entregas não foram concluídas'} e não podem ser conciliadas.`,
      });
      return;
    }

    setIsReconciling(true);
    let confirmed=0;

    try {
      if (nativeStaffEnabled) {
        if (!staff) throw new Error('Sessão indisponível.');
        for (const group of groupSelectedDeliveries(selectedDeliveries)) {
          const command={...group,kind:'reconcile',reconciled:true};
          const result=await staff.request<{updated:number}>('/api/staff/reports',{
            method:'PATCH',body:JSON.stringify({...command,commandId:commandId(command)}),
          });
          confirmed+=result.updated;
        }
        setSelectedDeliveryIds(new Set());
        toast({title:'Entregas conciliadas',description:`${confirmed} entrega(s) atualizada(s).`});
        return;
      }
      const [{auth,db},{doc,getDocs,query,collection,where,updateDoc,Timestamp}]=await Promise.all([
        import('@/lib/firebase/client'),import('firebase/firestore'),
      ]);
      const currentUser = auth.currentUser;
      if (!currentUser) {
        throw new Error('Usuário não autenticado');
      }

      // Agrupar por routeId para otimizar as atualizações
      const deliveriesByRoute = new Map<string, DeliveryReport[]>();
      selectedDeliveries.forEach(delivery => {
        if (delivery) {
          if (!deliveriesByRoute.has(delivery.routeId)) {
            deliveriesByRoute.set(delivery.routeId, []);
          }
          deliveriesByRoute.get(delivery.routeId)!.push(delivery);
        }
      });

      // Atualizar cada rota
      const updatePromises: Promise<void>[] = [];
      deliveriesByRoute.forEach((deliveriesToUpdate, routeId) => {
        const routeRef = doc(db, 'routes', routeId);

        // Buscar a rota atual para atualizar apenas os stops específicos
        const updatePromise = (async () => {
          const snapshot = await getDocs(query(collection(db, 'routes'), where('__name__', '==', routeId)));
          if (!snapshot.empty) {
            const routeData = snapshot.docs[0].data();
            const now = Timestamp.now(); // Usar Timestamp.now() em vez de serverTimestamp() para arrays
            const updatedStops = routeData.stops.map((stop: PlaceValue) => {
              const shouldReconcile = deliveriesToUpdate.some(d => d.stopId === stop.id);
              if (shouldReconcile) {
                return {
                  ...stop,
                  reconciled: true,
                  reconciledAt: now,
                  reconciledBy: currentUser.uid,
                };
              }
              return stop;
            });

            await updateDoc(routeRef, {
              stops: updatedStops,
            });
          }
        })();

        updatePromises.push(updatePromise);
      });

      await Promise.all(updatePromises);

      toast({
        title: 'Entregas conciliadas!',
        description: `${selectedDeliveryIds.size} ${selectedDeliveryIds.size === 1 ? 'entrega foi conciliada' : 'entregas foram conciliadas'} com sucesso.`,
      });

      setSelectedDeliveryIds(new Set());
    } catch (error) {
      console.error('Erro ao conciliar entregas:', error);
      toast({
        variant: 'destructive',
        title: 'Erro ao conciliar',
        description: nativeStaffEnabled ? `${confirmed ? `${confirmed} entrega(s) já atualizada(s). `:''}${reportErrorMessage(error)}`:
          'Não foi possível conciliar as entregas. Tente novamente.',
      });
    } finally {
      if (nativeStaffEnabled) nativeReport.refresh();
      setIsReconciling(false);
    }
  };

  // Função para conciliação com IA
  const handleAIReconciliation = async () => {
    // Filtrar entregas com pagamentos elegíveis (cartão de crédito, débito ou PIX)
    const eligibleDeliveries = filteredDeliveries.filter(d => {
      const isSelected = selectedDeliveryIds.has(deliveryKey(d));
      const hasEligiblePayment = d.payments?.some(p => aiPaymentMethods.includes(p.method));
      const hasPhoto = !!d.photoUrl;
      const notReconciled = !d.reconciled;
      const isCompleted = d.deliveryStatus === 'completed';
      return isSelected && hasEligiblePayment && hasPhoto && notReconciled && isCompleted;
    });

    if (eligibleDeliveries.length === 0) {
      toast({
        variant: 'destructive',
        title: 'Nenhuma entrega elegível',
        description: 'Selecione entregas com pagamento em Cartão de Crédito, Cartão de Débito ou PIX, com foto e que não estejam conciliadas.',
      });
      return;
    }

    if (eligibleDeliveries.length > 10) {
      toast({
        variant: 'destructive',
        title: 'Limite excedido',
        description: 'Selecione no máximo 10 entregas por vez para conciliação com IA.',
      });
      return;
    }

    setIsAIReconciling(true);
    setAiProgress(10);

    try {
      // Preparar itens para a API
      const items = eligibleDeliveries.map(d => {
        // Para pedidos Lunna, usar expectedValue se disponível
        // Caso contrário, usar o valor do pagamento informado pelo motorista
        const eligiblePayment = d.payments?.find(p => aiPaymentMethods.includes(p.method));
        const expectedValue = d.expectedValue !== undefined
          ? d.expectedValue
          : (eligiblePayment?.value || 0);
        return {
          routeId: d.routeId,
          stopIndex: d.stopIndex,
          expectedValue,
          photoUrl: d.photoUrl!,
          customerName: d.customerName,
        };
      });

      setAiProgress(30);

      let data:{results:AIReconciliationResult[];summary:AIReconciliationSummary};
      if (nativeStaffEnabled) {
        if (!staff) throw new Error('Sessão indisponível.');
        const routes=groupSelectedDeliveries(eligibleDeliveries).map(route=>({...route,commandId:commandId(['ai',route])}));
        data=await staff.request('/api/staff/reports/ai',{method:'POST',body:JSON.stringify({routes})});
      } else {
        const {auth}=await import('@/lib/firebase/client');
        const response=await fetch('/api/reconcile-with-ai',{
          method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+await auth.currentUser?.getIdToken()},
          body:JSON.stringify({items}),
        });
        const result=await response.json();
        if (!response.ok) throw new Error(result.detail || 'Erro ao processar conciliação');
        data=result;
      }

      setAiProgress(100);

      // Armazenar resultados
      setAiResults(data.results);
      setAiSummary(data.summary);

      // Mostrar dialog com resultados
      setAiResultsDialogOpen(true);

      // Limpar seleção
      setSelectedDeliveryIds(new Set());

      // Toast de sucesso
      if (data.summary.reconciled > 0) {
        toast({
          title: 'Conciliação com IA concluída!',
          description: `${data.summary.reconciled} de ${data.summary.total} entregas foram conciliadas automaticamente.`,
        });
      }

    } catch (error: any) {
      console.error('Erro na conciliação com IA:', error);
      toast({
        variant: 'destructive',
        title: 'Erro na conciliação',
        description: nativeStaffEnabled ? reportErrorMessage(error):(error.message || 'Não foi possível processar a conciliação com IA.'),
      });
    } finally {
      if (nativeStaffEnabled) nativeReport.refresh();
      setIsAIReconciling(false);
      setAiProgress(0);
    }
  };

  // Verificar se há entregas elegíveis para IA selecionadas
  const eligibleForAI = React.useMemo(() => {
    return filteredDeliveries.filter(d => {
      const isSelected = selectedDeliveryIds.has(deliveryKey(d));
      const hasEligiblePayment = d.payments?.some(p => aiPaymentMethods.includes(p.method));
      const hasPhoto = !!d.photoUrl;
      const notReconciled = !d.reconciled;
      const isCompleted = d.deliveryStatus === 'completed';
      return isSelected && hasEligiblePayment && hasPhoto && notReconciled && isCompleted;
    }).length;
  }, [filteredDeliveries, selectedDeliveryIds]);

  const handleToggleReconciliation = async (delivery: DeliveryReport) => {
    setIsReconciling(true);

    try {
      if (nativeStaffEnabled) {
        if (!staff) throw new Error('Sessão indisponível.');
        const command={...groupSelectedDeliveries([delivery])[0],kind:'reconcile',reconciled:!delivery.reconciled};
        await staff.request('/api/staff/reports',{method:'PATCH',body:JSON.stringify({...command,commandId:commandId(command)})});
        toast({title:delivery.reconciled ? 'Conciliação removida':'Entrega conciliada'});
        return;
      }
      const [{auth,db},{doc,getDocs,query,collection,where,updateDoc,Timestamp}]=await Promise.all([
        import('@/lib/firebase/client'),import('firebase/firestore'),
      ]);
      const currentUser = auth.currentUser;
      if (!currentUser) {
        throw new Error('Usuário não autenticado');
      }

      const routeRef = doc(db, 'routes', delivery.routeId);

      // Buscar a rota atual
      const snapshot = await getDocs(query(collection(db, 'routes'), where('__name__', '==', delivery.routeId)));

      if (!snapshot.empty) {
        const routeData = snapshot.docs[0].data();
        const updatedStops = routeData.stops.map((stop: PlaceValue) => {
          if (stop.id === delivery.stopId) {
            // Alternar o status de conciliação
            if (delivery.reconciled) {
              // Remover conciliação
              const { reconciled, reconciledAt, reconciledBy, ...rest } = stop;
              return rest;
            } else {
              // Adicionar conciliação
              return {
                ...stop,
                reconciled: true,
                reconciledAt: Timestamp.now(),
                reconciledBy: currentUser.uid,
              };
            }
          }
          return stop;
        });

        await updateDoc(routeRef, {
          stops: updatedStops,
        });

        // Atualizar o estado local
        setLocalDeliveries(prev => prev.map(d => {
          if (d.stopId === delivery.stopId) {
            if (delivery.reconciled) {
              // Remover conciliação
              const { reconciled, reconciledAt, reconciledBy, ...rest } = d;
              return rest as DeliveryReport;
            } else {
              // Adicionar conciliação
              return {
                ...d,
                reconciled: true,
                reconciledAt: new Date(),
                reconciledBy: currentUser.uid,
              };
            }
          }
          return d;
        }));

        // Atualizar selectedDelivery se ainda estiver aberto
        if (selectedDelivery?.stopId === delivery.stopId) {
          if (delivery.reconciled) {
            const { reconciled, reconciledAt, reconciledBy, ...rest } = selectedDelivery;
            setSelectedDelivery(rest as DeliveryReport);
          } else {
            setSelectedDelivery({
              ...selectedDelivery,
              reconciled: true,
              reconciledAt: new Date(),
              reconciledBy: currentUser.uid,
            });
          }
        }

        toast({
          title: delivery.reconciled ? 'Conciliação removida!' : 'Entrega conciliada!',
          description: delivery.reconciled
            ? 'O status de conciliação foi removido com sucesso.'
            : 'A entrega foi marcada como conciliada.',
        });
      }
    } catch (error) {
      console.error('Erro ao alterar status de conciliação:', error);
      toast({
        variant: 'destructive',
        title: 'Erro ao alterar status',
        description: 'Não foi possível alterar o status de conciliação. Tente novamente.',
      });
    } finally {
      if (nativeStaffEnabled) nativeReport.refresh();
      setIsReconciling(false);
    }
  };

  const handleExportCSV = () => {
    const headers = [
      'Data',
      'Nº Rota',
      'Status Rota',
      'Rota',
      'Motorista',
      'Parada',
      'Cliente',
      'Endereço',
      'Rua',
      'Cidade',
      'Pedido',
      'Status',
      'Horário Chegada',
      'Horário Conclusão',
      'Período',
      'Horário Execução',
      'Telefone',
      'Valor Total',
      'Motivo Falha',
    ];

    const rows = filteredDeliveries.map(d => {
      const periodoExecucao = d.arrivedAt && d.completedAt
        ? `${format(d.arrivedAt, 'HH:mm', { locale: ptBR })} → ${format(d.completedAt, 'HH:mm', { locale: ptBR })}`
        : d.completedAt
        ? format(d.completedAt, 'HH:mm', { locale: ptBR })
        : '';

      // Determinar período (Matutino/Vespertino/Noturno) baseado no horário planejado
      const periodo = getPeriodInfo(d.plannedDate).period;

      // Determinar status da rota
      const route = routes.find(r => r.id === d.routeId);
      const routeStatus = route?.status === 'in_progress' ? 'Em Andamento'
                        : route?.status === 'dispatched' ? 'Despachada'
                        : 'Finalizada';

      return [
        format(d.plannedDate, 'dd/MM/yyyy', { locale: ptBR }),
        d.routeCode || '',
        routeStatus,
        d.routeName,
        d.driverName,
        d.stopIndex + 1,
        d.customerName,
        d.address,
        d.street || '',
        d.city || '',
        d.orderNumber || '',
        d.deliveryStatus === 'completed' ? 'Entregue' : d.deliveryStatus === 'failed' ? 'Falhou' : 'Pendente',
        d.arrivedAt ? format(d.arrivedAt, 'dd/MM/yyyy HH:mm', { locale: ptBR }) : '',
        d.completedAt ? format(d.completedAt, 'dd/MM/yyyy HH:mm', { locale: ptBR }) : '',
        periodo, // Matutino ou Vespertino
        periodoExecucao, // Horário completo
        d.phone || '',
        d.payments
          ? formatCurrency(
              selectedPaymentMethod !== 'all'
                ? d.payments.filter(p => p.method === selectedPaymentMethod).reduce((s, p) => s + (p.value || 0), 0)
                : d.payments.reduce((s, p) => s + (p.value || 0), 0)
            )
          : '',
        d.failureReason || '',
      ];
    });

    const csv = [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `relatorio-entregas-${format(new Date(), 'yyyy-MM-dd')}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const getStatusBadge = (delivery: DeliveryReport) => {
    // Se conciliado, mostra badge com indicação do método
    if (delivery.reconciled) {
      if (delivery.reconciledMethod === 'ai') {
        return (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge className="bg-purple-600 hover:bg-purple-700 cursor-help">
                  <Sparkles className="mr-1 h-3 w-3" />
                  Conciliado
                </Badge>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">
                <p className="text-sm">
                  Este pedido foi conciliado usando IA para analisar o valor do comprovante e comparar com o valor do pedido.
                </p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        );
      }
      return (
        <Badge className="bg-blue-600 hover:bg-blue-700">
          <CheckCircle className="mr-1 h-3 w-3" />
          Conciliado
        </Badge>
      );
    }

    // Senão, mostra o status normal
    if (delivery.deliveryStatus === 'completed') {
      return (
        <Badge className="bg-green-600 hover:bg-green-700">
          <CheckCircle className="mr-1 h-3 w-3" />
          Entregue
        </Badge>
      );
    }
    if (delivery.deliveryStatus === 'failed') {
      return (
        <Badge variant="destructive">
          <XCircle className="mr-1 h-3 w-3" />
          Falhou
        </Badge>
      );
    }
    return (
      <Badge variant="secondary">
        <AlertCircle className="mr-1 h-3 w-3" />
        Pendente
      </Badge>
    );
  };

  const handleViewDetails = (delivery: DeliveryReport) => {
    setSelectedDelivery(delivery);
    setIsDetailsOpen(true);
  };

  const handleEditDelivery = (delivery: DeliveryReport) => {
    setEditingDelivery(delivery);
    setIsEditOpen(true);
  };

  const handleSaveDeliveryEdit = async (values: DeliveryReportEditValues) => {
    if (!editingDelivery) return;

    setIsSavingDeliveryEdit(true);

    try {
      if (nativeStaffEnabled) {
        if (!staff) throw new Error('Sessão indisponível.');
        const {routeId,revision}=groupSelectedDeliveries([editingDelivery])[0];
        const clean=values.status==='completed' ?
          {status:values.status,payments:values.payments,adminEditReason:values.adminEditReason} :
          {status:values.status,failureReason:values.failureReason,adminEditReason:values.adminEditReason};
        const command={kind:'edit',routeId,revision,stop:stopReference(editingDelivery),values:clean};
        const result=await staff.request<{orderSyncWarning:boolean}>('/api/staff/reports',{
          method:'PATCH',body:JSON.stringify({...command,commandId:commandId(command)}),
        });
        toast(result.orderSyncWarning ? {variant:'destructive',title:'Entrega salva com aviso',
          description:'Não foi possível localizar um pedido Lunna com vínculo único à rota.'}:{title:'Entrega atualizada'});
        setIsEditOpen(false);
        setEditingDelivery(null);
        return;
      }
      const [{auth,db},{doc,getDoc,updateDoc,Timestamp},{logPointDataUpdated},{syncLunnaOrderStatus}]=await Promise.all([
        import('@/lib/firebase/client'),import('firebase/firestore'),import('@/lib/firebase/activity-log'),import('@/lib/lunna-sync'),
      ]);
      const currentUser = auth.currentUser;
      if (!currentUser) {
        throw new Error('Usuário não autenticado');
      }

      const routeRef = doc(db, 'routes', editingDelivery.routeId);
      const routeSnap = await getDoc(routeRef);

      if (!routeSnap.exists()) {
        throw new Error('Rota não encontrada');
      }

      const routeData = { id: routeSnap.id, ...routeSnap.data() } as RouteDocument;
      const routeStops = routeData.stops || [];
      const now = Timestamp.now();
      const changes: ActivityChange[] = [];

      const targetStopIndex = routeStops.findIndex(
        (stop, index) =>
          stop.id === editingDelivery.stopId ||
          (!stop.id && index === editingDelivery.stopIndex)
      );

      if (targetStopIndex === -1) {
        throw new Error('Parada não encontrada na rota');
      }

      const targetStop = routeStops[targetStopIndex];
      const previousStatus = targetStop.deliveryStatus;
      const previousPayments = targetStop.payments || [];
      const nextPayments = values.status === 'completed' ? values.payments || [] : undefined;
      const paymentsChanged = formatPaymentSummary(previousPayments) !== formatPaymentSummary(nextPayments);
      const statusChanged = previousStatus !== values.status;
      const failureReasonChanged = (targetStop.failureReason || '') !== (values.failureReason || '');

      if (statusChanged) {
        changes.push({
          field: 'deliveryStatus',
          oldValue: previousStatus || 'pending',
          newValue: values.status,
          fieldLabel: 'Status da entrega',
        });
      }

      if (paymentsChanged) {
        changes.push({
          field: 'payments',
          oldValue: formatPaymentSummary(previousPayments),
          newValue: formatPaymentSummary(nextPayments),
          fieldLabel: 'Pagamentos',
        });
      }

      if (values.status === 'failed' && failureReasonChanged) {
        changes.push({
          field: 'failureReason',
          oldValue: targetStop.failureReason || '-',
          newValue: values.failureReason || '-',
          fieldLabel: 'Motivo da falha',
        });
      }

      changes.push({
        field: 'adminEditReason',
        oldValue: '-',
        newValue: values.adminEditReason,
        fieldLabel: 'Motivo da correção',
      });

      const updatedStop: PlaceValue & Record<string, unknown> = {
        ...targetStop,
        deliveryStatus: values.status,
        completedAt: targetStop.completedAt || now,
        editedByAdmin: true,
        adminEditedAt: now,
        adminEditedBy: currentUser.uid,
        adminEditReason: values.adminEditReason,
      };

      if (values.status === 'completed') {
        updatedStop.payments = nextPayments;
        delete updatedStop.failureReason;
        delete updatedStop.wentToLocation;
        delete updatedStop.attemptPhotoUrl;
      } else {
        updatedStop.failureReason = values.failureReason;
        updatedStop.wentToLocation = targetStop.wentToLocation ?? false;
        delete updatedStop.payments;
      }

      if (statusChanged || paymentsChanged) {
        delete updatedStop.reconciled;
        delete updatedStop.reconciledAt;
        delete updatedStop.reconciledBy;
        delete updatedStop.reconciledMethod;
        delete updatedStop.aiExtractedValue;
      }

      const updatedStops = routeStops.map((stop, index) =>
        index === targetStopIndex ? updatedStop : stop
      );

      await updateDoc(routeRef, {
        stops: updatedStops,
        lastModifiedAt: now,
        lastModifiedBy: currentUser.uid,
      });

      await logPointDataUpdated({
        userId: currentUser.uid,
        userName: currentUser.email || 'Administrador',
        pointId: updatedStop.id || updatedStop.placeId || editingDelivery.stopId,
        pointCode: updatedStop.pointCode,
        routeId: editingDelivery.routeId,
        routeCode: routeData.code || editingDelivery.routeCode || routeData.name || editingDelivery.routeId,
        serviceId: routeData.serviceId,
        serviceCode: routeData.serviceCode,
        changes,
        customerName: updatedStop.customerName,
      });

      let hasLunnaSyncWarning = false;

      if (routeData.source === 'lunna') {
        try {
          await syncLunnaOrderStatus(
            routeData,
            updatedStop,
            values.status === 'completed' ? 'entregue' : 'falha'
          );
        } catch (syncError) {
          console.error('Erro ao sincronizar status com Lunna:', syncError);
          hasLunnaSyncWarning = true;
        }
      }

      if (hasLunnaSyncWarning) {
        toast({
          variant: 'destructive',
          title: 'Entrega salva com aviso',
          description: 'A correção foi salva, mas a sincronização com Lunna falhou.',
        });
      } else {
        toast({
          title: 'Entrega atualizada!',
          description: 'Status e pagamento foram corrigidos com sucesso.',
        });
      }

      setIsEditOpen(false);
      setEditingDelivery(null);
    } catch (error) {
      console.error('Erro ao editar entrega:', error);
      toast({
        variant: 'destructive',
        title: 'Erro ao salvar correção',
        description: nativeStaffEnabled ? reportErrorMessage(error):(error instanceof Error ? error.message : 'Não foi possível atualizar a entrega.'),
      });
    } finally {
      if (nativeStaffEnabled) nativeReport.refresh();
      setIsSavingDeliveryEdit(false);
    }
  };

  if (nativeStaffEnabled && nativeReport.error && !nativeReport.data) {
    return <div className="space-y-2" role="alert">
      <p>{reportErrorMessage(nativeReport.error)}</p>
      <Button variant="outline" onClick={nativeReport.refresh}>Tentar novamente</Button>
    </div>;
  }
  if (nativeStaffEnabled ? nativeReport.loading : isLoading) {
    return (
      <div className="flex h-screen items-center justify-center">
      {nativeStaffEnabled && !!nativeReport.error && <StaffRefreshNotice retry={nativeReport.refresh} />}
        <div className="text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent mx-auto mb-4"></div>
          <p className="text-muted-foreground">Carregando relatórios...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-3xl font-bold tracking-tight flex items-center gap-2">
            <FileText className="h-8 w-8" />
            Relatórios
          </h2>
          <p className="text-muted-foreground">
            Análise detalhada de entregas e rotas
            {reconcilableStops > 0 && (
              <span className="ml-2 text-sm text-blue-600 font-medium">
                • {reconcilableStops} paradas disponíveis para conciliação
              </span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {selectedDeliveryIds.size > 0 && (
            <>
              {eligibleForAI > 0 && (
                <Button
                  onClick={handleAIReconciliation}
                  className="gap-2 bg-purple-600 hover:bg-purple-700"
                  disabled={isAIReconciling || isReconciling}
                >
                  {isAIReconciling ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Analisando com IA...
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      Conciliar com IA ({eligibleForAI})
                    </>
                  )}
                </Button>
              )}
              <Button
                onClick={handleReconcileSelected}
                className="gap-2 bg-blue-600 hover:bg-blue-700"
                disabled={isReconciling || isAIReconciling}
              >
                {isReconciling ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Conciliando...
                  </>
                ) : (
                  <>
                    <CheckCircle className="h-4 w-4" />
                    Conciliar Manual ({selectedDeliveryIds.size})
                  </>
                )}
              </Button>
            </>
          )}
          <Button onClick={handleExportCSV} className="gap-2">
            <Download className="h-4 w-4" />
            Exportar CSV
          </Button>
        </div>
      </div>

      {/* Stats Cards */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total de Entregas</CardTitle>
            <Package className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.total}</div>
            <p className="text-xs text-muted-foreground">entregas no período</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Concluídas</CardTitle>
            <CheckCircle className="h-4 w-4 text-green-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-green-600">{stats.completed}</div>
            <p className="text-xs text-muted-foreground">{stats.completionRate}% de sucesso</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Falhadas</CardTitle>
            <XCircle className="h-4 w-4 text-red-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-red-600">{stats.failed}</div>
            <p className="text-xs text-muted-foreground">não entregues</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Pendentes</CardTitle>
            <AlertCircle className="h-4 w-4 text-orange-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-orange-600">{stats.pending}</div>
            <p className="text-xs text-muted-foreground">aguardando entrega</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Receita Total</CardTitle>
            <DollarSign className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatCurrency(stats.totalRevenue)}</div>
            <p className="text-xs text-muted-foreground">entregas concluídas</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Rotas Ativas</CardTitle>
            <TrendingUp className="h-4 w-4 text-blue-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-blue-600">
              {routes.filter(r => ['dispatched', 'in_progress'].includes(r.status)).length}
            </div>
            <p className="text-xs text-muted-foreground">
              {filteredDeliveries.filter(d => {
                const route = routes.find(r => r.id === d.routeId);
                return route && ['dispatched', 'in_progress'].includes(route.status) &&
                       d.deliveryStatus === 'completed' && !d.reconciled;
              }).length} paradas prontas
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Filter className="h-5 w-5" />
            Filtros
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8">
            <div className="space-y-2">
              <label className="text-sm font-medium">Buscar</label>
              <div className="relative">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Cliente, endereço, pedido..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-8"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Filtrar por</label>
              <Select value={dateFilterType} onValueChange={(value: 'completed' | 'planned') => setDateFilterType(value)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="planned">Data Planejada</SelectItem>
                  <SelectItem value="completed">Data de Conclusão</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Período</label>
              <DatePickerWithPresets
                startDate={startDate}
                endDate={endDate}
                onDateRangeChange={handleDateRangeChange}
                placeholder="Selecione o período"
              />
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Período do Dia</label>
              <Select value={selectedPeriod} onValueChange={setSelectedPeriod}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos</SelectItem>
                  <SelectItem value="matutino">Matutino (8h-11h)</SelectItem>
                  <SelectItem value="vespertino">Vespertino (12h-18h)</SelectItem>
                  <SelectItem value="noturno">Noturno (19h+)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Motorista</label>
              <Select value={selectedDriver} onValueChange={setSelectedDriver}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos</SelectItem>
                  {drivers.map(driver => (
                    <SelectItem key={driver} value={driver}>
                      {driver}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Status</label>
              <Select value={selectedStatus} onValueChange={setSelectedStatus}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos</SelectItem>
                  <SelectItem value="completed">Entregues</SelectItem>
                  <SelectItem value="failed">Falhadas</SelectItem>
                  <SelectItem value="pending">Pendentes</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Conciliação</label>
              <Select value={selectedReconciliation} onValueChange={setSelectedReconciliation}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos</SelectItem>
                  <SelectItem value="reconciled">Conciliados</SelectItem>
                  <SelectItem value="not_reconciled">Não Conciliados</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Forma de Pagamento</label>
              <Select value={selectedPaymentMethod} onValueChange={setSelectedPaymentMethod}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas</SelectItem>
                  <SelectItem value="dinheiro">Dinheiro</SelectItem>
                  <SelectItem value="pix">PIX</SelectItem>
                  <SelectItem value="cartao_credito">Cartão de Crédito</SelectItem>
                  <SelectItem value="cartao_debito">Cartão de Débito</SelectItem>
                  <SelectItem value="boleto">Boleto</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Status da Rota</label>
              <Select value={selectedRouteStatus} onValueChange={setSelectedRouteStatus}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas</SelectItem>
                  <SelectItem value="active">Em Andamento</SelectItem>
                  <SelectItem value="completed">Finalizadas</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>
              Entregas ({filteredDeliveries.length})
            </CardTitle>
            <CardDescription>
              Lista detalhada de todas as entregas no período selecionado
            </CardDescription>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="gap-2">
                <SlidersHorizontal className="h-4 w-4" />
                Colunas
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>Colunas visíveis</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {Object.entries(columnLabels).map(([key, label]) => (
                <DropdownMenuCheckboxItem
                  key={key}
                  checked={columnVisibility[key]}
                  onCheckedChange={() => toggleColumnVisibility(key)}
                >
                  {label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </CardHeader>
        <CardContent>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  {columnVisibility.select && (
                    <TableHead className="w-12">
                      <Checkbox
                        checked={filteredDeliveries.length > 0 && filteredDeliveries.filter(row=>row.deliveryStatus==='completed').every(row=>selectedDeliveryIds.has(deliveryKey(row))) && selectedDeliveryIds.size>0}
                        onCheckedChange={handleToggleSelectAll}
                        aria-label="Selecionar todos"
                      />
                    </TableHead>
                  )}
                  {columnVisibility.routeCode && <TableHead>Nº Rota</TableHead>}
                  {columnVisibility.routeStatus && <TableHead>Status Rota</TableHead>}
                  {columnVisibility.date && <TableHead>Data</TableHead>}
                  {columnVisibility.routeName && <TableHead>Rota</TableHead>}
                  {columnVisibility.driverName && <TableHead>Motorista</TableHead>}
                  {columnVisibility.stopIndex && <TableHead>Parada</TableHead>}
                  {columnVisibility.customerName && <TableHead>Cliente</TableHead>}
                  {columnVisibility.orderNumber && <TableHead>Pedido</TableHead>}
                  {columnVisibility.status && <TableHead>Status</TableHead>}
                  {columnVisibility.period && <TableHead>Período de Execução</TableHead>}
                  {columnVisibility.street && <TableHead>Rua</TableHead>}
                  {columnVisibility.city && <TableHead>Cidade</TableHead>}
                  {columnVisibility.value && <TableHead>Valor</TableHead>}
                  {columnVisibility.actions && <TableHead>Ações</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredDeliveries.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={visibleColumnCount} className="text-center py-8 text-muted-foreground">
                      Nenhuma entrega encontrada com os filtros selecionados
                    </TableCell>
                  </TableRow>
                ) : (
                  pagination.pageRows.map((delivery) => (
                    <TableRow key={deliveryKey(delivery)}>
                      {columnVisibility.select && (
                        <TableCell>
                          {delivery.deliveryStatus !== 'completed' ? (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <div className="inline-block cursor-not-allowed">
                                    <Checkbox
                                      disabled={true}
                                      aria-label="Parada não concluída"
                                    />
                                  </div>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p>Apenas paradas entregues podem ser conciliadas</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          ) : (
                            <Checkbox
                              checked={selectedDeliveryIds.has(deliveryKey(delivery))}
                              onCheckedChange={() => handleToggleSelection(delivery)}
                              aria-label={`Selecionar entrega ${delivery.stopIndex + 1}`}
                              disabled={delivery.reconciled}
                            />
                          )}
                        </TableCell>
                      )}
                      {columnVisibility.routeCode && (
                        <TableCell className="whitespace-nowrap">
                          {delivery.routeCode ? (
                            <button
                              onClick={() => {
                                navigator.clipboard.writeText(delivery.routeCode!);
                                toast({
                                  title: 'Código copiado!',
                                  description: 'O código da rota foi copiado para a área de transferência.',
                                });
                              }}
                              className="font-mono text-blue-600 hover:text-blue-800 hover:underline cursor-pointer"
                              title={`Clique para copiar: ${delivery.routeCode}`}
                            >
                              {delivery.routeCode}
                            </button>
                          ) : (
                            <span className="font-mono text-muted-foreground">-</span>
                          )}
                        </TableCell>
                      )}
                      {columnVisibility.routeStatus && (
                        <TableCell>
                          {(() => {
                            const route = routes.find(r => r.id === delivery.routeId);
                            if (!route) return <Badge variant="secondary">-</Badge>;

                            if (route.status === 'in_progress') {
                              return (
                                <Badge variant="outline" className="text-blue-600 border-blue-600">
                                  Em Andamento
                                </Badge>
                              );
                            } else if (route.status === 'dispatched') {
                              return (
                                <Badge variant="outline" className="text-purple-600 border-purple-600">
                                  Despachada
                                </Badge>
                              );
                            } else {
                              return (
                                <Badge variant="secondary">
                                  Finalizada
                                </Badge>
                              );
                            }
                          })()}
                        </TableCell>
                      )}
                      {columnVisibility.date && (
                        <TableCell className="whitespace-nowrap">
                          {format(delivery.plannedDate, 'dd/MM/yyyy', { locale: ptBR })}
                        </TableCell>
                      )}
                      {columnVisibility.routeName && <TableCell>{delivery.routeName}</TableCell>}
                      {columnVisibility.driverName && <TableCell>{delivery.driverName}</TableCell>}
                      {columnVisibility.stopIndex && <TableCell>#{delivery.stopIndex + 1}</TableCell>}
                      {columnVisibility.customerName && <TableCell>{delivery.customerName}</TableCell>}
                      {columnVisibility.orderNumber && <TableCell>{delivery.orderNumber || '-'}</TableCell>}
                      {columnVisibility.status && <TableCell>{getStatusBadge(delivery)}</TableCell>}
                      {columnVisibility.period && (
                        <TableCell className="whitespace-nowrap">
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <div className={`inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold transition-colors cursor-help ${getPeriodInfo(delivery.plannedDate).bgColor} ${getPeriodInfo(delivery.plannedDate).textColor} ${getPeriodInfo(delivery.plannedDate).borderColor}`}>
                                  {React.createElement(getPeriodInfo(delivery.plannedDate).icon, { className: 'h-3 w-3 mr-1' })}
                                  {getPeriodInfo(delivery.plannedDate).period}
                                </div>
                              </TooltipTrigger>
                              <TooltipContent>
                                <div className="text-sm">
                                  <div className="flex items-center gap-1">
                                    <Clock className="h-3 w-3" />
                                    <span className="font-medium">Período da rota:</span>
                                  </div>
                                  <div className="mt-1 text-muted-foreground">
                                    Planejado para {format(delivery.plannedDate, 'HH:mm', { locale: ptBR })}
                                  </div>
                                  {delivery.arrivedAt && delivery.completedAt && (
                                    <div className="mt-2 pt-2 border-t">
                                      <div className="font-medium">Execução real:</div>
                                      <div className="text-muted-foreground">
                                        {format(delivery.arrivedAt, 'HH:mm', { locale: ptBR })}
                                        {' → '}
                                        {format(delivery.completedAt, 'HH:mm', { locale: ptBR })}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        </TableCell>
                      )}
                      {columnVisibility.street && (
                        <TableCell className="whitespace-nowrap">{delivery.street || '-'}</TableCell>
                      )}
                      {columnVisibility.city && (
                        <TableCell className="whitespace-nowrap">{delivery.city || '-'}</TableCell>
                      )}
                      {columnVisibility.value && (
                        <TableCell>
                          {delivery.payments ? (
                            <div className="flex items-center gap-1">
                              <span>
                                {formatCurrency(
                                  selectedPaymentMethod !== 'all'
                                    ? delivery.payments
                                        .filter(p => p.method === selectedPaymentMethod)
                                        .reduce((s, p) => s + (p.value || 0), 0)
                                    : delivery.payments.reduce((s, p) => s + (p.value || 0), 0)
                                )}
                              </span>
                              {delivery.expectedValue !== undefined && (() => {
                                const totalPaid = delivery.payments.reduce((s, p) => s + (p.value || 0), 0);
                                const diff = Math.abs(delivery.expectedValue - totalPaid);
                                if (diff <= 0.50) {
                                  return (
                                    <TooltipProvider>
                                      <Tooltip>
                                        <TooltipTrigger>
                                          <CheckCircle className="h-4 w-4 text-green-600" />
                                        </TooltipTrigger>
                                        <TooltipContent>
                                          <p>Valor esperado: {formatCurrency(delivery.expectedValue)}</p>
                                          <p className="text-green-600">Dentro da tolerância</p>
                                        </TooltipContent>
                                      </Tooltip>
                                    </TooltipProvider>
                                  );
                                } else {
                                  return (
                                    <TooltipProvider>
                                      <Tooltip>
                                        <TooltipTrigger>
                                          <AlertCircle className="h-4 w-4 text-orange-500" />
                                        </TooltipTrigger>
                                        <TooltipContent>
                                          <p>Valor esperado: {formatCurrency(delivery.expectedValue)}</p>
                                          <p className="text-orange-600">Diferença: {formatCurrency(diff)}</p>
                                        </TooltipContent>
                                      </Tooltip>
                                    </TooltipProvider>
                                  );
                                }
                              })()}
                            </div>
                          ) : '-'}
                        </TableCell>
                      )}
                      {columnVisibility.actions && (
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleViewDetails(delivery)}
                              aria-label="Ver detalhes"
                            >
                              <Eye className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleEditDelivery(delivery)}
                              aria-label="Editar entrega"
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
          <Pagination currentPage={pagination.page} totalPages={pagination.pageCount} itemsPerPage={50} totalItems={filteredDeliveries.length} onPageChange={pagination.setPage} showItemsPerPage={false} />
        </CardContent>
      </Card>

      {/* Details Dialog */}
      {selectedDelivery && (
        <Dialog open={isDetailsOpen} onOpenChange={setIsDetailsOpen}>
          <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Detalhes da Entrega</DialogTitle>
              <DialogDescription>
                Informações completas sobre a entrega #{selectedDelivery.stopIndex + 1}
              </DialogDescription>
            </DialogHeader>

            <Tabs defaultValue="info" className="w-full">
              <TabsList className="grid w-full grid-cols-3">
                <TabsTrigger value="info">Informações</TabsTrigger>
                <TabsTrigger value="payment">Pagamento</TabsTrigger>
                <TabsTrigger value="proof">Comprovantes</TabsTrigger>
              </TabsList>

              <TabsContent value="info" className="space-y-4 mt-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium text-muted-foreground">Cliente</label>
                    <p className="text-sm font-semibold">{selectedDelivery.customerName}</p>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-muted-foreground">Status</label>
                    <div className="mt-1">{getStatusBadge(selectedDelivery)}</div>
                  </div>
                  <div className="col-span-2">
                    <label className="text-sm font-medium text-muted-foreground">Endereço</label>
                    <p className="text-sm">{selectedDelivery.address}</p>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-muted-foreground">Telefone</label>
                    <p className="text-sm">{selectedDelivery.phone || '-'}</p>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-muted-foreground">Pedido</label>
                    <p className="text-sm">{selectedDelivery.orderNumber || '-'}</p>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-muted-foreground">Rota</label>
                    <p className="text-sm">{selectedDelivery.routeName}</p>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-muted-foreground">Motorista</label>
                    <p className="text-sm">{selectedDelivery.driverName}</p>
                  </div>
                  {selectedDelivery.completedAt && (
                    <div className="col-span-2">
                      <label className="text-sm font-medium text-muted-foreground">Entregue em</label>
                      <p className="text-sm">
                        {format(selectedDelivery.completedAt, "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
                      </p>
                    </div>
                  )}
                  {selectedDelivery.failureReason && (
                    <>
                      <div className="col-span-2">
                        <label className="text-sm font-medium text-muted-foreground">Motivo da Falha</label>
                        <p className="text-sm text-red-600">{selectedDelivery.failureReason}</p>
                      </div>
                      {selectedDelivery.wentToLocation !== undefined && (
                        <div className="col-span-2">
                          <label className="text-sm font-medium text-muted-foreground">Foi até o local?</label>
                          <p className="text-sm">
                            {selectedDelivery.wentToLocation ? (
                              <span className="text-green-600 font-medium">✓ Sim, foi até o local</span>
                            ) : (
                              <span className="text-red-600 font-medium">✗ Não foi até o local</span>
                            )}
                          </p>
                        </div>
                      )}
                      {selectedDelivery.attemptPhotoUrl && (
                        <div className="col-span-2">
                          <label className="text-sm font-medium text-muted-foreground">Foto do Local (Comprovante de Tentativa)</label>
                          <div className="mt-2">
                            <DeliveryPhoto
                              src={selectedDelivery.attemptPhotoUrl}
                              alt="Foto da tentativa de entrega"
                              className="rounded-lg border max-w-md cursor-pointer hover:opacity-90 transition-opacity"
                              expand
                            />
                            <p className="text-xs text-muted-foreground mt-1">Clique para ampliar</p>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  {selectedDelivery.notes && (
                    <div className="col-span-2">
                      <label className="text-sm font-medium text-muted-foreground">Observações</label>
                      <p className="text-sm">{selectedDelivery.notes}</p>
                    </div>
                  )}
                  {selectedDelivery.driverNotes && (
                    <div className="col-span-2">
                      <label className="text-sm font-medium text-muted-foreground">Observação do entregador</label>
                      <p className="text-sm whitespace-pre-wrap">{selectedDelivery.driverNotes}</p>
                    </div>
                  )}

                  {/* Seção de Conciliação */}
                  <div className="col-span-2 mt-4 pt-4 border-t">
                    <div className="flex items-center justify-between">
                      <div>
                        <label className="text-sm font-medium text-muted-foreground">Status de Conciliação</label>
                        {selectedDelivery.reconciled ? (
                          <div className="mt-2 space-y-1">
                            <div className="flex items-center gap-2">
                              {selectedDelivery.reconciledMethod === 'ai' ? (
                                <Badge className="bg-purple-600 hover:bg-purple-700">
                                  <Sparkles className="mr-1 h-3 w-3" />
                                  Conciliado por IA
                                </Badge>
                              ) : (
                                <Badge className="bg-blue-600 hover:bg-blue-700">
                                  <CheckCircle className="mr-1 h-3 w-3" />
                                  Conciliado
                                </Badge>
                              )}
                            </div>
                            {selectedDelivery.reconciledAt && (
                              <p className="text-xs text-muted-foreground">
                                Conciliado em {format(
                                  selectedDelivery.reconciledAt instanceof Date
                                    ? selectedDelivery.reconciledAt
                                    : selectedDelivery.reconciledAt.toDate(),
                                  "dd/MM/yyyy 'às' HH:mm",
                                  { locale: ptBR }
                                )}
                              </p>
                            )}
                            {selectedDelivery.reconciledMethod === 'ai' && selectedDelivery.aiExtractedValue !== undefined && (
                              <p className="text-xs text-muted-foreground">
                                Valor extraído pela IA: {formatCurrency(selectedDelivery.aiExtractedValue)}
                              </p>
                            )}
                          </div>
                        ) : (
                          <div className="mt-2">
                            <Badge variant="secondary">
                              <AlertCircle className="mr-1 h-3 w-3" />
                              Não Conciliado
                            </Badge>
                          </div>
                        )}
                      </div>
                      <Button
                        variant={selectedDelivery.reconciled ? "outline" : "default"}
                        size="sm"
                        onClick={() => handleToggleReconciliation(selectedDelivery)}
                        disabled={isReconciling}
                        className={selectedDelivery.reconciled ? "" : "bg-blue-600 hover:bg-blue-700"}
                      >
                        {isReconciling ? (
                          <>
                            <div className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent mr-2"></div>
                            Processando...
                          </>
                        ) : selectedDelivery.reconciled ? (
                          <>
                            <XCircle className="mr-2 h-4 w-4" />
                            Remover Conciliação
                          </>
                        ) : (
                          <>
                            <CheckCircle className="mr-2 h-4 w-4" />
                            Marcar como Conciliado
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                </div>
              </TabsContent>

              <TabsContent value="payment" className="space-y-4 mt-4">
                {selectedDelivery.payments && selectedDelivery.payments.length > 0 ? (
                  <div className="space-y-3">
                    {selectedDelivery.payments.map((payment, idx) => (
                      <Card key={idx}>
                        <CardContent className="pt-6">
                          <div className="grid grid-cols-2 gap-4">
                            <div>
                              <label className="text-sm font-medium text-muted-foreground">Método</label>
                              <p className="text-sm font-semibold capitalize">
                                {payment.method}
                                {payment.method === 'pix' && payment.pixType && (
                                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                                    ({payment.pixType === 'qrcode' ? 'QR Code' : 'CNPJ'})
                                  </span>
                                )}
                              </p>
                            </div>
                            <div>
                              <label className="text-sm font-medium text-muted-foreground">Valor</label>
                              <p className="text-sm font-semibold text-green-600">
                                {formatCurrency(payment.value || 0)}
                              </p>
                            </div>
                            {payment.installments && (
                              <div className="col-span-2">
                                <label className="text-sm font-medium text-muted-foreground">Parcelas</label>
                                <p className="text-sm">{payment.installments}x</p>
                              </div>
                            )}
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                    <div className="pt-4 border-t">
                      <div className="flex justify-between items-center">
                        <span className="font-semibold">Total:</span>
                        <span className="text-xl font-bold text-green-600">
                          {formatCurrency(
                            selectedDelivery.payments.reduce((s, p) => s + (p.value || 0), 0)
                          )}
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-center text-muted-foreground py-8">
                    Nenhuma informação de pagamento registrada
                  </p>
                )}
              </TabsContent>

              <TabsContent value="proof" className="space-y-4 mt-4">
                <div className="grid grid-cols-1 gap-4">
                  {selectedDelivery.photoUrl && (
                    <div>
                      <label className="text-sm font-medium text-muted-foreground mb-2 block">
                        Foto da Entrega
                      </label>
                      <DeliveryPhoto
                        src={selectedDelivery.photoUrl}
                        alt="Comprovante"
                        className="w-full rounded-lg border"
                      />
                    </div>
                  )}
                  {selectedDelivery.attemptPhotoUrl && (
                    <div>
                      <label className="text-sm font-medium text-muted-foreground mb-2 block">Comprovante de tentativa</label>
                      <DeliveryPhoto src={selectedDelivery.attemptPhotoUrl} alt="Foto do local da tentativa" className="w-full rounded-lg border" expand />
                    </div>
                  )}
                  {selectedDelivery.signatureUrl && (
                    <div>
                      <label className="text-sm font-medium text-muted-foreground mb-2 block">
                        Assinatura
                      </label>
                      <DeliveryPhoto
                        src={selectedDelivery.signatureUrl}
                        alt="Assinatura"
                        className="w-full rounded-lg border bg-white"
                      />
                    </div>
                  )}
                  {!selectedDelivery.photoUrl && !selectedDelivery.signatureUrl && !selectedDelivery.attemptPhotoUrl && (
                    <p className="text-center text-muted-foreground py-8">
                      Nenhum comprovante registrado
                    </p>
                  )}
                </div>
              </TabsContent>
            </Tabs>
          </DialogContent>
        </Dialog>
      )}

      <DeliveryReportEditDialog
        open={isEditOpen}
        delivery={editingDelivery}
        isSaving={isSavingDeliveryEdit}
        onOpenChange={(open) => {
          setIsEditOpen(open);
          if (!open) {
            setEditingDelivery(null);
          }
        }}
        onSubmit={handleSaveDeliveryEdit}
      />

      {/* Modal de Progresso da IA */}
      <Dialog open={isAIReconciling} onOpenChange={() => {}}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-purple-600" />
              Analisando Comprovantes com IA
            </DialogTitle>
            <DialogDescription>
              A inteligência artificial está analisando as fotos dos comprovantes para extrair os valores.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <Progress value={aiProgress} className="h-2" />
            <p className="text-sm text-center text-muted-foreground">
              {aiProgress < 30 && 'Preparando análise...'}
              {aiProgress >= 30 && aiProgress < 80 && 'Analisando imagens com IA...'}
              {aiProgress >= 80 && 'Finalizando...'}
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {/* Modal de Resultados da IA */}
      <Dialog open={aiResultsDialogOpen} onOpenChange={setAiResultsDialogOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-purple-600" />
              Resultados da Conciliação com IA
            </DialogTitle>
            <DialogDescription>
              Resumo da análise automática dos comprovantes de pagamento.
            </DialogDescription>
          </DialogHeader>

          {aiSummary && (
            <div className="space-y-6 py-4">
              {/* Resumo */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <Card>
                  <CardContent className="pt-4">
                    <div className="text-2xl font-bold text-center">{aiSummary.total}</div>
                    <p className="text-xs text-center text-muted-foreground">Total Analisado</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    <div className="text-2xl font-bold text-center text-green-600">{aiSummary.reconciled}</div>
                    <p className="text-xs text-center text-muted-foreground">Conciliados</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    <div className="text-2xl font-bold text-center text-orange-600">{aiSummary.valueMismatch}</div>
                    <p className="text-xs text-center text-muted-foreground">Valor Diferente</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    <div className="text-2xl font-bold text-center text-red-600">{aiSummary.aiErrors}</div>
                    <p className="text-xs text-center text-muted-foreground">Erros de Leitura</p>
                  </CardContent>
                </Card>
              </div>

              {/* Lista de Resultados */}
              <div className="space-y-2">
                <h4 className="font-semibold">Detalhes por Entrega</h4>
                <div className="rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Cliente</TableHead>
                        <TableHead>Esperado</TableHead>
                        <TableHead>Extraído</TableHead>
                        <TableHead>Diferença</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {aiResults.map((result, idx) => (
                        <TableRow key={idx}>
                          <TableCell className="font-medium">
                            {result.customerName || `Parada #${result.stopIndex + 1}`}
                          </TableCell>
                          <TableCell>{formatCurrency(result.expectedValue)}</TableCell>
                          <TableCell>
                            {result.success ? formatCurrency(result.extractedValue) : '-'}
                          </TableCell>
                          <TableCell>
                            {result.success ? (
                              <span className={result.difference <= 0.5 ? 'text-green-600' : 'text-orange-600'}>
                                {formatCurrency(result.difference)}
                              </span>
                            ) : '-'}
                          </TableCell>
                          <TableCell>
                            {result.reconciled ? (
                              <Badge className="bg-green-600">
                                <CheckCircle className="mr-1 h-3 w-3" />
                                Conciliado
                              </Badge>
                            ) : result.success ? (
                              <Badge variant="outline" className="text-orange-600 border-orange-600">
                                <AlertCircle className="mr-1 h-3 w-3" />
                                Revisar
                              </Badge>
                            ) : (
                              <Badge variant="destructive">
                                <XCircle className="mr-1 h-3 w-3" />
                                Erro
                              </Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>

                {/* Mensagens de erro detalhadas */}
                {aiResults.some(r => r.error) && (
                  <div className="mt-4 space-y-2">
                    <h4 className="font-semibold text-sm text-muted-foreground">Detalhes dos Erros</h4>
                    {aiResults.filter(r => r.error).map((result, idx) => (
                      <div key={idx} className="text-sm text-red-600 bg-red-50 p-2 rounded">
                        <strong>{result.customerName || `Parada #${result.stopIndex + 1}`}:</strong> {result.error}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <Button onClick={() => setAiResultsDialogOpen(false)}>
                  Fechar
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
