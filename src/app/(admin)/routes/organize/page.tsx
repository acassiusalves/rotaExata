
'use client';

import { isSourceDriverAssignable } from '@/lib/dispatch-driver';
import * as React from 'react';
import { useRouteEditor, activeRoutes as selectActiveRoutes, eligibleDrivers as selectEligibleDrivers, routeRef as editorRoute, editorTime as serverTimestamp, routesOnDay, editorDate, logLegacyEditorActivity } from '@/components/staff/use-route-editor';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
  CardFooter
} from '@/components/ui/card';
import {
  Tabs,
  TabsContent,
} from '@/components/ui/tabs';
import { RoutePlanningTabs } from '@/components/routes/route-planning-tabs';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  List,
  Wand2,
  Check,
  Truck,
  Calendar,
  Clock,
  Milestone,
  Loader2,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  PackagePlus,
  MoreHorizontal,
  Search,
  Trash2,
} from 'lucide-react';
import { RouteMap, RouteMapHandle } from '@/components/maps/RouteMap';
import { GoogleMap, Marker } from '@react-google-maps/api';
import { ResizableDivider } from '@/components/ui/resizable-divider';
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
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import type { PlaceValue, RouteInfo, Driver, DriverLocationWithInfo } from '@/lib/types';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
  DragStartEvent,
  DragOverlay,
  defaultDropAnimationSideEffects,
  useDraggable,
} from '@dnd-kit/core';
import type { DropAnimation } from '@dnd-kit/core';
import {
  arrayMove,
} from '@dnd-kit/sortable';
import { RouteTimeline } from '@/components/routes/route-timeline';
import { useToast } from '@/hooks/use-toast';
import { commitRoutePoolMove } from '@/components/staff/route-pool-move';
import { availableRouteStops, getStopIdentityKey, isClosedPlanningRoute, upsertStopInCollection } from '@/lib/route-stop-utils';
import { editorPlannedStop } from '@/lib/staff/editor-payload';
import { resolveRoutePlanMetrics } from '@/lib/route-stop-mutations';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AutocompleteInput } from '@/components/maps/AutocompleteInput';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { detectRouteChanges, markModifiedStops, createNotification } from '@/lib/route-change-tracker';


interface RouteData {
  origin: PlaceValue;
  stops: PlaceValue[];
  routeDate: string;
  routeTime: string;
  isExistingRoute?: boolean;
  currentRouteId?: string; // ID da rota atual para filtrar
  serviceId?: string;
  serviceCode?: string;
  existingRouteData?: {
    distanceMeters: number;
    duration: string;
    encodedPolyline: string;
    color: string;
  };
  // Campos para rascunho
  isDraft?: boolean;
  draftRouteId?: string;
}


type DraftArrangement = {
  key: string;
  name: string;
  stops: PlaceValue[];
  info: Pick<RouteInfo, 'distanceMeters' | 'duration' | 'encodedPolyline' | 'color'>;
  dispatched?: boolean;
};

function draftArrangementFingerprint(id: string, routes: DraftArrangement[], pool: PlaceValue[]) {
  const stops = (list: PlaceValue[]) => list.map(stop => {
    const parsed = editorPlannedStop.safeParse({ ...stop, id: String(stop.id) });
    return parsed.success ? parsed.data : stop;
  });
  const active = routes.filter(route => !route.dispatched).map(({ key, name, stops: items, info }) => ({
    key, name, stops: stops(items),
    distanceMeters: info.distanceMeters, duration: info.duration, encodedPolyline: info.encodedPolyline,
  })).sort((a, b) => a.key.localeCompare(b.key));
  return JSON.stringify({ id, active, pool: stops(pool) });
}

const formatDistance = (meters: number) => {
  if (meters === 0) return '0.00';
  return (meters / 1000).toFixed(2);
};

const formatDuration = (durationString: string) => {
  if (!durationString || durationString === '0s') return '0m';
  const seconds = parseInt(durationString.replace('s', ''), 10);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
};

const calculateFreightCost = (distanceMeters: number): string => {
  const BASE_PRICE = 5.00; // R$ 5,00
  const PRICE_PER_KM = 1.20; // R$ 1,20
  
  const distanceKm = distanceMeters / 1000;
  const cost = BASE_PRICE + (distanceKm * PRICE_PER_KM);

  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(cost);
};

// Simple Euclidean distance for clustering (good enough for this purpose)
const getDistance = (p1: {lat: number, lng: number}, p2: {lat: number, lng: number}) => {
    return Math.sqrt(Math.pow(p1.lat - p2.lat, 2) + Math.pow(p1.lng - p2.lng, 2));
};

// Ordenar paradas por proximidade, priorizando pontos com preferência de horário
// Pontos com hasTimePreference=true são colocados no início da rota
const sortByProximityWithPriority = (stops: PlaceValue[], origin: PlaceValue): PlaceValue[] => {
  if (stops.length === 0) return [];

  // Separar paradas com e sem preferência de horário
  const stopsWithTimePreference = stops.filter(s => s.hasTimePreference === true);
  const stopsWithoutTimePreference = stops.filter(s => s.hasTimePreference !== true);

  // Função auxiliar para ordenar por nearest neighbor
  const sortNearest = (stopsToSort: PlaceValue[], startPoint: PlaceValue): PlaceValue[] => {
    if (stopsToSort.length === 0) return [];

    const sorted: PlaceValue[] = [];
    const remaining = [...stopsToSort];
    let current = startPoint;

    while (remaining.length > 0) {
      let nearestIndex = 0;
      let minDistance = getDistance(current, remaining[0]);

      for (let i = 1; i < remaining.length; i++) {
        const distance = getDistance(current, remaining[i]);
        if (distance < minDistance) {
          minDistance = distance;
          nearestIndex = i;
        }
      }

      const nearest = remaining.splice(nearestIndex, 1)[0];
      sorted.push(nearest);
      current = nearest;
    }

    return sorted;
  };

  // Primeiro: ordenar pontos com preferência de horário por proximidade da origem
  const sortedWithTimePreference = sortNearest(stopsWithTimePreference, origin);

  // Depois: ordenar os demais pontos, começando do último ponto com preferência de horário
  // (ou da origem se não houver pontos com preferência)
  const lastPoint = sortedWithTimePreference.length > 0
    ? sortedWithTimePreference[sortedWithTimePreference.length - 1]
    : origin;
  const sortedWithoutTimePreference = sortNearest(stopsWithoutTimePreference, lastPoint);

  // Combinar: primeiro os com preferência de horário, depois os demais
  return [...sortedWithTimePreference, ...sortedWithoutTimePreference];
};

const kMeansCluster = (stops: PlaceValue[], k: number, maxIterations = 20) => {
  if (stops.length <= k) {
    return stops.map(stop => [stop]);
  }

  // 1. Initialize centroids by picking k stops that are far from each other
  let centroids: {lat: number, lng: number}[] = [];
  centroids.push(stops[0]);
  while (centroids.length < k) {
    let maxDist = 0;
    let farthestStop: PlaceValue | null = null;
    stops.forEach(stop => {
      let minDistToCentroid = Infinity;
      centroids.forEach(centroid => {
        const dist = getDistance(stop, centroid);
        if (dist < minDistToCentroid) {
          minDistToCentroid = dist;
        }
      });
      if (minDistToCentroid > maxDist) {
        maxDist = minDistToCentroid;
        farthestStop = stop;
      }
    });
    if (farthestStop) {
      centroids.push(farthestStop);
    }
  }


  let clusters: PlaceValue[][] = [];
  let iterations = 0;

  while (iterations < maxIterations) {
    // 2. Assign stops to the closest centroid
    clusters = Array.from({ length: k }, () => []);
    stops.forEach(stop => {
      let minDistance = Infinity;
      let closestCentroidIndex = -1;
      centroids.forEach((centroid, index) => {
        const distance = getDistance(stop, centroid);
        if (distance < minDistance) {
          minDistance = distance;
          closestCentroidIndex = index;
        }
      });
      if (closestCentroidIndex !== -1) {
        clusters[closestCentroidIndex].push(stop);
      }
    });

    // 3. Recalculate centroids
    const newCentroids = clusters.map(cluster => {
      if (cluster.length === 0) {
        // Find a random stop to be the new centroid if a cluster is empty
        return stops[Math.floor(Math.random() * stops.length)];
      }
      const sum = cluster.reduce((acc, stop) => ({ lat: acc.lat + stop.lat, lng: acc.lng + stop.lng }), { lat: 0, lng: 0 });
      return { lat: sum.lat / cluster.length, lng: sum.lng / cluster.length };
    });

    // 4. Check for convergence
    const hasConverged = newCentroids.every((centroid, index) => {
      return centroid.lat === centroids[index].lat && centroid.lng === centroids[index].lng;
    });

    if (hasConverged) {
      break;
    }

    centroids = newCentroids;
    iterations++;
  }

  return clusters.filter(c => c.length > 0);
};

const UnassignedStopItem: React.FC<{
  stop: PlaceValue;
  index: number;
  onOpenInfo: (stopId: string) => void;
  onDelete: (stopId: string) => void;
}> = ({ stop, index, onOpenInfo, onDelete }) => {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `unassigned-${stop.id ?? stop.placeId ?? index}`,
    data: { routeKey: 'unassigned', index, stop },
  });

  const style = {
    transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
    opacity: isDragging ? 0.5 : 1,
  };

  const stopId = String(stop.id ?? stop.placeId);

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="text-left text-sm p-2 rounded-md hover:bg-muted border border-dashed border-gray-300 group"
    >
      <div className="flex items-center gap-2">
        {/* Área arrastável */}
        <div
          {...listeners}
          {...attributes}
          className="flex items-center gap-2 flex-1 cursor-grab active:cursor-grabbing"
          onClick={(e) => {
            if (!isDragging) {
              onOpenInfo(stopId);
            }
          }}
        >
          <div className="h-2 w-2 rounded-full bg-black flex-shrink-0" />
          <span className="flex-1 truncate">{stop.customerName || stop.address}</span>
        </div>
        {/* Botão de excluir */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDelete(stopId);
          }}
          className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-destructive/10 text-destructive transition-opacity"
          title="Excluir serviço"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

const EditableRouteName: React.FC<{
  name: string;
  onChange: (newName: string) => void;
}> = ({ name, onChange }) => {
  const [isEditing, setIsEditing] = React.useState(false);
  const [currentName, setCurrentName] = React.useState(name);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (isEditing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [isEditing]);

  const handleSave = () => {
    setIsEditing(false);
    onChange(currentName);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      handleSave();
    }
    if (e.key === 'Escape') {
      setCurrentName(name);
      setIsEditing(false);
    }
  };

  return (
    <div className="flex items-center gap-2 font-medium">
      {isEditing ? (
        <Input
          ref={inputRef}
          value={currentName}
          onChange={(e) => setCurrentName(e.target.value)}
          onBlur={handleSave}
          onKeyDown={handleKeyDown}
          className="h-8"
        />
      ) : (
        <>
          <span>{name}</span>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={() => setIsEditing(true)}
          >
            <Pencil className="h-3 w-3" />
          </Button>
        </>
      )}
    </div>
  );
};

export default function OrganizeRoutePage() {
  const { readDocument:getDoc, readList:getDocs, watch:onSnapshot, update:updateDoc, remove:deleteDoc, createRoute:createEditorRoute, addManualStop, requestLocation:requestDriverLocation, call:callEditor, sequence:optimizeDeliveryRoutes, computeRoute, code:generateRouteCode, user, draftKey, movePoolStop, sendNotice, native } = useRouteEditor();
  const router = useRouter();
  const { toast } = useToast();
  const [routeData, setRouteData] = React.useState<RouteData | null>(null);
  const [draftMoveState, setDraftMoveState] = React.useState<'pending' | 'error' | null>(null);
  const draftMoveVersion = React.useRef(0);
  const draftWrites = React.useRef<Promise<void>>(Promise.resolve());
  const savedDraftPlan = React.useRef<string>();
  const dispatchedDraftKeys = React.useRef(new Set<string>());
  const draftSourceKeys = React.useRef(new Set<string | null>());
  const markDraftMove = () => {
    if (!routeData?.isDraft) return;
    draftMoveVersion.current++;
    setDraftMoveState('pending');
  };

  // Check if Google Maps is loaded (RouteMap component loads it)
  const [isMapLoaded, setIsMapLoaded] = React.useState(false);

  React.useEffect(() => {
    // Poll for Google Maps availability
    const checkGoogleMaps = () => {
      if (window.google && window.google.maps) {
        setIsMapLoaded(true);
        return true;
      }
      return false;
    };

    if (!checkGoogleMaps()) {
      const interval = setInterval(() => {
        if (checkGoogleMaps()) {
          clearInterval(interval);
        }
      }, 100);

      return () => clearInterval(interval);
    }
  }, []);
  const [isOptimizing, setIsOptimizing] = React.useState({ A: false, B: false });
  const [isLoading, setIsLoading] = React.useState(true);
  const [isSaving, setIsSaving] = React.useState<{ [key: string]: boolean }>({});

  const [searchQuery, setSearchQuery] = React.useState('');

  const [routeA, setRouteA] = React.useState<RouteInfo | null>(null);
  const [routeB, setRouteB] = React.useState<RouteInfo | null>(null);
  const [unassignedStops, setUnassignedStops] = React.useState<PlaceValue[]>([]);
  const [routeNames, setRouteNames] = React.useState<Record<string,string>>({ A: 'Rota 1', B: 'Rota 2' });
  const [assignedDrivers, setAssignedDrivers] = React.useState<Record<string,string | null>>({ A: null, B: null });
  const [availableDrivers, setAvailableDrivers] = React.useState<Driver[]>([]);
  const [highlightedStops, setHighlightedStops] = React.useState<string[]>([]);
  const [driverLocation, setDriverLocation] = React.useState<{lat: number; lng: number; heading?: number} | null>(null);
  const [driverLocations, setDriverLocations] = React.useState<DriverLocationWithInfo[]>([]);

  // State for additional routes from same period
  const [additionalRoutes, setAdditionalRoutes] = React.useState<RouteInfo[]>([]);
  const [routeVisibility, setRouteVisibility] = React.useState<Record<string, boolean>>({});

  // State for dynamic routes (C, D, E, etc.)
  const [dynamicRoutes, setDynamicRoutes] = React.useState<Array<{
    key: string;
    name: string;
    data: RouteInfo;
    color: string;
  }>>([]);

  // State for pending edits (reordering within same route)
  const [pendingEdits, setPendingEdits] = React.useState<Record<string, PlaceValue[] | null>>({ A: null, B: null });


  // State for Add Service Dialog
  const [isAddServiceDialogOpen, setIsAddServiceDialogOpen] = React.useState(false);
  const [selectedRouteForNewService, setSelectedRouteForNewService] = React.useState<'A' | 'B' | 'unassigned'>('unassigned');
  const [manualService, setManualService] = React.useState({
    customerName: '',
    phone: '',
    locationLink: '',
    cep: '',
    rua: '',
    numero: '',
    complemento: '',
    bairro: '',
    cidade: '',
    notes: '',
  });

  // State for Stop Info Dialog
  const [isStopInfoDialogOpen, setIsStopInfoDialogOpen] = React.useState(false);
  const [selectedStopInfo, setSelectedStopInfo] = React.useState<PlaceValue | null>(null);

  // State for Edit Stop Dialog
  const [isEditStopDialogOpen, setIsEditStopDialogOpen] = React.useState(false);
  const [stopToEdit, setStopToEdit] = React.useState<{ stop: PlaceValue; routeKey: 'A' | 'B' | 'unassigned'; index: number } | null>(null);
  const [editService, setEditService] = React.useState({
    customerName: '',
    phone: '',
    orderNumber: '',
    timeWindowStart: '',
    timeWindowEnd: '',
    locationLink: '',
    cep: '',
    rua: '',
    numero: '',
    complemento: '',
    bairro: '',
    cidade: '',
    notes: '',
    lat: null as number | null,
    lng: null as number | null,
  });
  const [showEditMap, setShowEditMap] = React.useState(false);
  const [editMapType, setEditMapType] = React.useState<'hybrid' | 'roadmap'>('hybrid');
  const [pendingCoordinates, setPendingCoordinates] = React.useState<{lat: number; lng: number} | null>(null);
  const [showCoordinateUpdateDialog, setShowCoordinateUpdateDialog] = React.useState(false);


  const mapApiRef = React.useRef<RouteMapHandle>(null);
  const DRAG_DELAY = 200;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { delay: DRAG_DELAY, tolerance: 5 } }),
    useSensor(KeyboardSensor)
  );

  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [activeStop, setActiveStop] = React.useState<PlaceValue | null>(null);
  const [activeRouteKey, setActiveRouteKey] = React.useState<'A' | 'B' | null>(null);
  const [activeIndex, setActiveIndex] = React.useState<number | null>(null);

  // Timeline column resize state
  const [timelineWidth, setTimelineWidth] = React.useState(35); // percentage
  const [isResizingTimeline, setIsResizingTimeline] = React.useState(false);
  const startXTimelineRef = React.useRef<number>(0);
  const startWidthTimelineRef = React.useRef<number>(35);

  const handleTimelineResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizingTimeline(true);
    startXTimelineRef.current = e.clientX;
    startWidthTimelineRef.current = timelineWidth;
  };

  React.useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizingTimeline) return;

      const deltaX = e.clientX - startXTimelineRef.current;
      // Assuming a rough table width for calculation
      // Inverted: dragging right should increase width
      const deltaPercentage = (deltaX / window.innerWidth) * 100;
      const newWidth = startWidthTimelineRef.current - deltaPercentage;

      // Limit between 20% and 60%
      if (newWidth >= 20 && newWidth <= 60) {
        setTimelineWidth(newWidth);
      } else if (newWidth < 20) {
        setTimelineWidth(20);
      } else if (newWidth > 60) {
        setTimelineWidth(60);
      }
    };

    const handleMouseUp = () => {
      setIsResizingTimeline(false);
    };

    if (isResizingTimeline) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = 'ew-resize';
      document.body.style.userSelect = 'none';
    }

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizingTimeline, timelineWidth]);

  React.useEffect(() => {
    // Fetch available drivers from Firestore
    const q = selectEligibleDrivers;
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const driversData: Driver[] = [];
      snapshot.forEach(doc => {
        const data = doc.data();
        if (!isSourceDriverAssignable(data)) return;
        driversData.push({
          id: doc.id,
          name: data.displayName || data.name || 'Motorista sem nome',
          email: data.email,
          phone: data.phone || 'N/A',
          status: data.status || 'offline',
          vehicle: data.vehicle || { type: 'N/A', plate: 'N/A' },
          lastSeenAt: editorDate(data.lastSeenAt) || new Date(0),
          totalDeliveries: data.totalDeliveries || 0,
          rating: data.rating || 0,
          avatarUrl: data.photoURL,
        })
      });
      setAvailableDrivers(driversData);
    });

    return () => unsubscribe();
  }, []);

  // Buscar localizações dos motoristas em tempo real a partir das rotas ativas
  React.useEffect(() => {
    if (availableDrivers.length === 0) {
      console.warn('⚠️ Listener de localizações NÃO iniciado - nenhum motorista disponível');
      return;
    }

    // Buscar rotas que estão em progresso ou despachadas
    const routesQuery = selectActiveRoutes;

    const unsubscribe = onSnapshot(routesQuery, (snapshot) => {
      const locationsMap = new Map<string, DriverLocationWithInfo>();
      const now = new Date();

      snapshot.forEach((routeDoc) => {
        const routeData = routeDoc.data();

        // Verificar se há localização atual, informações do motorista e driverId
        if (routeData.currentLocation && routeData.driverInfo && routeData.driverId) {
          const currentLoc = routeData.currentLocation;

          const timestamp = currentLoc.timestamp?.toDate?.() || new Date(0);
          const minutesAgo = Math.floor((Date.now() - timestamp.getTime()) / 1000 / 60);

          // Filtrar localizações muito antigas (mais de 4 horas para rotas em progresso, 30 min para despachadas)
          const maxMinutes = routeData.status === 'in_progress' ? 240 : 30; // 4 horas ou 30 min
          if (minutesAgo > maxMinutes) {
            console.warn(`⚠️ Localização muito antiga ignorada: ${routeData.driverInfo.name} (${minutesAgo} minutos atrás, limite: ${maxMinutes}min)`);
            return;
          }

          // Log de alerta se a localização estiver desatualizada (> 30 min), mas ainda dentro do limite
          if (minutesAgo > 30) {
            console.warn(`⚠️ Localização desatualizada: ${routeData.driverInfo.name} (${minutesAgo} minutos atrás)`);
          }

          const location: DriverLocationWithInfo = {
            driverId: routeData.driverId, // Usar driverId real, não o ID da rota
            driverName: routeData.driverInfo.name,
            lat: currentLoc.lat,
            lng: currentLoc.lng,
            accuracy: currentLoc.accuracy || 0,
            heading: currentLoc.heading,
            speed: currentLoc.speed,
            timestamp: timestamp,
          };

          // Manter apenas a localização mais recente de cada motorista
          const existing = locationsMap.get(routeData.driverId);
          if (!existing) {
            locationsMap.set(routeData.driverId, location);
          } else {
            const existingTime = existing.timestamp instanceof Date
              ? existing.timestamp
              : existing.timestamp.toDate();
            if (timestamp > existingTime) {
              locationsMap.set(routeData.driverId, location);
            }
          }
        }
      });

      const locations = Array.from(locationsMap.values());
      setDriverLocations(locations);
    });

    return () => unsubscribe();
  }, [availableDrivers]);

  // Load additional routes from same period (only for existing routes, not new ones)
  React.useEffect(() => {
    if (!routeData?.routeDate) return;
    // Only load additional routes if this is an existing route being edited/monitored
    if (!routeData?.isExistingRoute) return;

    const loadAdditionalRoutes = async () => {
      try {
        const routeDate = new Date(routeData.routeDate);

        const q = routesOnDay(routeDate);

        const querySnapshot = await getDocs(q);
        const routes: RouteInfo[] = [];
        const visibility: Record<string, boolean> = {};

        // Array of distinct colors for routes (sistema sequencial de cores)
        const routeColors = [
          '#e60000', // Vermelho - Icone address 1.svg
          '#1fd634', // Verde - Icone address 2.svg
          '#fa9200', // Laranja - Icone address 3.svg
          '#bf07e4', // Roxo - Icone address 4.svg
          '#000000', // Preto - Icone address 5.svg
        ];

        // Get colors already used by main routes (A and B)
        const usedColors = new Set<string>();
        if (routeA?.color) usedColors.add(routeA.color.toLowerCase());
        if (routeB?.color) usedColors.add(routeB.color.toLowerCase());

        let colorIndex = 0;
        querySnapshot.forEach((doc) => {
          // Skip the current route (the one being viewed)
          if (routeData.currentRouteId && doc.id === routeData.currentRouteId) {
            return;
          }

          const routeDoc = doc.data();

          // Skip completed or finished routes
          if (routeDoc.status === 'completed' || routeDoc.status === 'completed_auto' || routeDoc.status === 'finished') {
            return;
          }

          // Find a color that's not already used by main routes
          let assignedColor = routeDoc.color;
          if (!assignedColor || usedColors.has(assignedColor.toLowerCase())) {
            // Find next available color that's not used
            while (usedColors.has(routeColors[colorIndex % routeColors.length].toLowerCase())) {
              colorIndex++;
            }
            assignedColor = routeColors[colorIndex % routeColors.length];
            usedColors.add(assignedColor.toLowerCase());
            colorIndex++;
          }

          const routeInfo: RouteInfo = {
            stops: routeDoc.stops || [],
            encodedPolyline: routeDoc.encodedPolyline || '',
            distanceMeters: routeDoc.distanceMeters || 0,
            duration: routeDoc.duration || '0s',
            color: assignedColor,
            visible: false, // All hidden by default
          };

          routes.push(routeInfo);
          visibility[doc.id] = false; // Hidden by default
        });

        setAdditionalRoutes(routes);
        setRouteVisibility(visibility);
      } catch (error) {
        console.error('Error loading additional routes:', error);
      }
    };

    loadAdditionalRoutes();
  }, [routeData?.routeDate]);

  // Subscribe to real-time location updates for existing route
  React.useEffect(() => {
    if (!routeData?.isExistingRoute || !routeData?.currentRouteId) {
      setDriverLocation(null);
      // Also remove from driverLocations array
      setDriverLocations(prev => prev.filter(loc => loc.driverId !== 'current-route'));
      return;
    }

    const routeRef = editorRoute(routeData.currentRouteId);
    const unsubscribe = onSnapshot(routeRef, (doc) => {
      if (doc.exists()) {
        const data = doc.data();
        if (data.currentLocation && data.driverInfo && data.driverId) {
          const location = data.currentLocation;
          const timestamp = location.timestamp?.toDate?.() || new Date();

          // Update singular driverLocation (for backward compatibility)
          setDriverLocation({
            lat: location.lat,
            lng: location.lng,
            heading: location.heading,
          });

          // Also add to driverLocations array so it has InfoWindow with refresh button
          const driverLocationWithInfo: DriverLocationWithInfo = {
            driverId: data.driverId,
            driverName: data.driverInfo.name,
            lat: location.lat,
            lng: location.lng,
            accuracy: location.accuracy || 0,
            heading: location.heading,
            speed: location.speed,
            timestamp,
          };

          // Update or add current route's driver to array
          setDriverLocations(prev => {
            const filtered = prev.filter(loc => loc.driverId !== data.driverId);
            return [...filtered, driverLocationWithInfo];
          });
        }
      }
    }, (error) => {
      console.error('Erro ao escutar localização:', error);
    });

    return () => unsubscribe();
  }, [routeData?.isExistingRoute, routeData?.currentRouteId]);

  React.useEffect(() => {
    const draftId=native ? new URLSearchParams(window.location.search).get('draft'):null;
    const storedData = draftId ? JSON.stringify({isDraft:true,draftRouteId:draftId}):sessionStorage.getItem(draftKey);

    if (storedData) {
      const parsedData: RouteData = JSON.parse(storedData);
      setRouteData(parsedData);

      // Se for uma rota existente, buscar dados atualizados do Firestore
      if (parsedData.isExistingRoute && parsedData.currentRouteId) {
        const loadRouteFromFirestore = async () => {
          setIsLoading(true);
          try {
            const routeRef = editorRoute(parsedData.currentRouteId!);
            const routeSnap = await getDoc(routeRef);

            if (routeSnap.exists()) {
              const routeData = routeSnap.data();

              // Usar dados do Firestore ao invés do sessionStorage
              const allStops = routeData.stops.filter((s: PlaceValue) => s.id && s.lat && s.lng);
              setRouteA({
                stops: allStops,
                distanceMeters: routeData.distanceMeters,
                duration: routeData.duration,
                encodedPolyline: routeData.encodedPolyline,
                color: routeData.color || parsedData.existingRouteData?.color || '#e60000',
                visible: true,
                status: routeData.status,
              });
              setRouteB(null); // Não tem segunda rota

              // Carregar unassignedStops do Firestore (pontos adicionados via Lunna)
              if (routeData.unassignedStops && routeData.unassignedStops.length > 0) {
                const validUnassigned = routeData.unassignedStops.filter((s: PlaceValue) => s.id && s.lat && s.lng);
                setUnassignedStops(validUnassigned);
                console.log('📥 Carregados unassignedStops do Firestore:', validUnassigned.length);
              }
            } else {
              console.error('❌ Rota não encontrada no Firestore');
              // Fallback para dados do sessionStorage
              const allStops = parsedData.stops.filter((s) => s.id && s.lat && s.lng);
              setRouteA({
                stops: allStops,
                distanceMeters: parsedData.existingRouteData!.distanceMeters,
                duration: parsedData.existingRouteData!.duration,
                encodedPolyline: parsedData.existingRouteData!.encodedPolyline,
                color: parsedData.existingRouteData!.color,
                visible: true,
              });
              setRouteB(null);
            }
          } catch (error) {
            console.error('❌ Erro ao carregar rota do Firestore:', error);
            // Fallback para dados do sessionStorage
            const allStops = parsedData.stops.filter((s) => s.id && s.lat && s.lng);
            setRouteA({
              stops: allStops,
              distanceMeters: parsedData.existingRouteData!.distanceMeters,
              duration: parsedData.existingRouteData!.duration,
              encodedPolyline: parsedData.existingRouteData!.encodedPolyline,
              color: parsedData.existingRouteData!.color,
              visible: true,
            });
            setRouteB(null);
          } finally {
            setIsLoading(false);
          }
        };

        loadRouteFromFirestore();
      } else if (parsedData.isDraft && parsedData.draftRouteId) {
        // Rota rascunho - CARREGAR DADOS DO FIRESTORE (não do sessionStorage)
        // Isso garante que os dados sejam consistentes entre diferentes computadores
        const loadDraftFromFirestore = async () => {
          setIsLoading(true);
          try {
            const draftRef = editorRoute(parsedData.draftRouteId!);
            const draftSnap = await getDoc(draftRef);

            if (!draftSnap.exists()) {
              console.error('❌ Rascunho não encontrado no Firestore');
              toast({
                variant: 'destructive',
                title: 'Rascunho não encontrado',
                description: 'O rascunho pode ter sido deletado ou despachado.',
              });
              router.push('/routes');
              return;
            }

            const draftData = draftSnap.data();
            draftSourceKeys.current = new Set((draftData.stops ?? []).map(getStopIdentityKey));
            console.log('📄 Rascunho carregado do Firestore:', draftData);

            // Atualizar routeData com dados do Firestore
            const updatedRouteData: RouteData = {
              origin: draftData.origin,
              stops: draftData.stops,
              routeDate: draftData.routeDate || parsedData.routeDate,
              routeTime: draftData.routeTime || parsedData.routeTime,
              isDraft: true,
              draftRouteId: parsedData.draftRouteId,
            };
            setRouteData(updatedRouteData);

            // Verificar se já tem rotas organizadas salvas
            if (Array.isArray(draftData.organizedRoutes)) {
              console.log('📊 Restaurando rotas organizadas:', draftData.organizedRoutes.length);
              dispatchedDraftKeys.current = new Set(draftData.organizedRoutes
                .filter((entry: DraftArrangement) => entry.dispatched).map((entry: DraftArrangement) => entry.key));
              const assigned = draftData.organizedRoutes.map((entry: DraftArrangement) => entry.stops);
              const available = availableRouteStops(draftData.unassignedStops ?? draftData.stops ?? [], assigned);
              savedDraftPlan.current = draftArrangementFingerprint(draftRef.id, draftData.organizedRoutes, available);
              setUnassignedStops(available);

              // Restaurar rotas salvas
              for (const savedRoute of draftData.organizedRoutes) {
                if (savedRoute.dispatched) continue; // Pular rotas já despachadas

                if (savedRoute.key === 'A') {
                  setRouteA({
                    stops: savedRoute.stops,
                    distanceMeters: savedRoute.info.distanceMeters,
                    duration: savedRoute.info.duration,
                    encodedPolyline: savedRoute.info.encodedPolyline,
                    color: savedRoute.info.color || '#e60000',
                    visible: true,
                  });
                } else if (savedRoute.key === 'B') {
                  setRouteB({
                    stops: savedRoute.stops,
                    distanceMeters: savedRoute.info.distanceMeters,
                    duration: savedRoute.info.duration,
                    encodedPolyline: savedRoute.info.encodedPolyline,
                    color: savedRoute.info.color || '#0066cc',
                    visible: true,
                  });
                } else {
                  // Rotas dinâmicas (C, D, E, etc.)
                  setDynamicRoutes(prev => [...prev, {
                    key: savedRoute.key,
                    name: savedRoute.name || `Rota ${savedRoute.key}`,
                    data: {
                      stops: savedRoute.stops,
                      distanceMeters: savedRoute.info.distanceMeters,
                      duration: savedRoute.info.duration,
                      encodedPolyline: savedRoute.info.encodedPolyline,
                      color: savedRoute.info.color,
                      visible: true,
                    },
                    color: savedRoute.info.color,
                  }]);
                }
              }

              // Restaurar nomes das rotas se existirem
              const storedNames = Object.fromEntries(draftData.organizedRoutes.map((item: DraftArrangement) => [item.key, item.name]));
              setRouteNames(previous => ({ ...previous, ...storedNames, ...draftData.routeNames }));

              setIsLoading(false);
            } else {
              // Primeira vez organizando - dividir geograficamente
              console.log('🗺️ Primeira organização - dividindo rotas geograficamente');
              const allStops = draftData.stops.filter((s: PlaceValue) => s.id && s.lat && s.lng);
              const MAX_STOPS_PER_ROUTE = 25;

              // Dividir paradas em Norte e Sul usando a latitude da origem como linha divisória
              const stopsNorte = allStops.filter((stop: PlaceValue) => stop.lat >= draftData.origin.lat);
              const stopsSul = allStops.filter((stop: PlaceValue) => stop.lat < draftData.origin.lat);

              // Ordenar cada grupo por proximidade, priorizando pontos com preferência de horário
              const sortedNorte = sortByProximityWithPriority(stopsNorte, draftData.origin);
              const sortedSul = sortByProximityWithPriority(stopsSul, draftData.origin);

              // Determinar qual grupo vai para qual rota baseado no tamanho
              let routeAStops: PlaceValue[];
              let routeBStops: PlaceValue[];

              if (sortedNorte.length >= sortedSul.length) {
                routeAStops = sortedNorte.slice(0, MAX_STOPS_PER_ROUTE);
                routeBStops = sortedSul.slice(0, MAX_STOPS_PER_ROUTE);
              } else {
                routeAStops = sortedSul.slice(0, MAX_STOPS_PER_ROUTE);
                routeBStops = sortedNorte.slice(0, MAX_STOPS_PER_ROUTE);
              }

              // Calcular rotas
              if (routeAStops.length > 0) {
                const routeAInfo = await computeRoute(draftData.origin, routeAStops);
                if (routeAInfo) {
                  setRouteA({ ...routeAInfo, color: '#e60000', visible: true });
                }
              }

              if (routeBStops.length > 0) {
                const routeBInfo = await computeRoute(draftData.origin, routeBStops);
                if (routeBInfo) {
                  setRouteB({ ...routeBInfo, color: '#0066cc', visible: true });
                }
              } else {
                setRouteB(null);
              }

              // Paradas que não couberam em nenhuma rota
              const extraNorte = sortedNorte.slice(MAX_STOPS_PER_ROUTE);
              const extraSul = sortedSul.slice(MAX_STOPS_PER_ROUTE);
              if (extraNorte.length > 0 || extraSul.length > 0) {
                setUnassignedStops([...extraNorte, ...extraSul]);
              }

              setIsLoading(false);
            }
          } catch (error) {
            console.error('❌ Erro ao carregar rascunho do Firestore:', error);
            toast({
              variant: 'destructive',
              title: 'Erro ao carregar rascunho',
              description: 'Não foi possível carregar os dados do rascunho.',
            });
            setIsLoading(false);
          }
        };

        loadDraftFromFirestore();
      } else {
        // Rota nova - dividir geograficamente usando origem como referência
        const allStops = parsedData.stops.filter((s) => s.id && s.lat && s.lng);
        const MAX_STOPS_PER_ROUTE = 25;

        // Dividir paradas em Norte e Sul usando a latitude da origem como linha divisória
        const stopsNorte = allStops.filter(stop => stop.lat >= parsedData.origin.lat);
        const stopsSul = allStops.filter(stop => stop.lat < parsedData.origin.lat);

        // Ordenar cada região por proximidade, priorizando pontos com preferência de horário
        const stopsNorteOrdenadas = sortByProximityWithPriority(stopsNorte, parsedData.origin);
        const stopsSulOrdenadas = sortByProximityWithPriority(stopsSul, parsedData.origin);

        // Verificar se alguma região excede o limite
        let stopsA: PlaceValue[] = [];
        let stopsB: PlaceValue[] = [];

        if (stopsNorteOrdenadas.length <= MAX_STOPS_PER_ROUTE && stopsSulOrdenadas.length <= MAX_STOPS_PER_ROUTE) {
          // Divisão perfeita - Norte na Rota A, Sul na Rota B
          stopsA = stopsNorteOrdenadas;
          stopsB = stopsSulOrdenadas;
        } else {
          // Alguma região excede o limite - precisamos redistribuir
          console.warn(`⚠️ Região excede limite: Norte=${stopsNorteOrdenadas.length}, Sul=${stopsSulOrdenadas.length}`);

          if (stopsNorteOrdenadas.length > MAX_STOPS_PER_ROUTE) {
            // Norte tem muitas paradas - dividir
            const excess = stopsNorteOrdenadas.length - MAX_STOPS_PER_ROUTE;
            stopsA = stopsNorteOrdenadas.slice(0, MAX_STOPS_PER_ROUTE);

            // Mover excesso para Rota B se houver espaço
            const excessStops = stopsNorteOrdenadas.slice(MAX_STOPS_PER_ROUTE);
            const availableInB = MAX_STOPS_PER_ROUTE - stopsSulOrdenadas.length;

            if (availableInB > 0) {
              stopsB = [...stopsSulOrdenadas, ...excessStops.slice(0, availableInB)];
              const remaining = excessStops.slice(availableInB);
              if (remaining.length > 0) {
                console.error(`❌ ${remaining.length} paradas do Norte não puderam ser atribuídas`);
              }
            } else {
              stopsB = stopsSulOrdenadas;
              console.error(`❌ ${excess} paradas do Norte não puderam ser atribuídas`);
            }
          } else if (stopsSulOrdenadas.length > MAX_STOPS_PER_ROUTE) {
            // Sul tem muitas paradas - dividir
            const excess = stopsSulOrdenadas.length - MAX_STOPS_PER_ROUTE;
            stopsB = stopsSulOrdenadas.slice(0, MAX_STOPS_PER_ROUTE);

            // Mover excesso para Rota A se houver espaço
            const excessStops = stopsSulOrdenadas.slice(MAX_STOPS_PER_ROUTE);
            const availableInA = MAX_STOPS_PER_ROUTE - stopsNorteOrdenadas.length;

            if (availableInA > 0) {
              stopsA = [...stopsNorteOrdenadas, ...excessStops.slice(0, availableInA)];
              const remaining = excessStops.slice(availableInA);
              if (remaining.length > 0) {
                console.error(`❌ ${remaining.length} paradas do Sul não puderam ser atribuídas`);
              }
            } else {
              stopsA = stopsNorteOrdenadas;
            }
          }
        }

        // Avisar se alguma parada não foi atribuída
        const totalAssigned = stopsA.length + stopsB.length;
        if (totalAssigned < allStops.length) {
          const unassigned = allStops.length - totalAssigned;
          toast({
            title: "Limite excedido",
            description: `${unassigned} paradas não puderam ser atribuídas. Máximo: ${MAX_STOPS_PER_ROUTE * 2} paradas totais.`,
            variant: "destructive",
          });
        }

        const calculateRoutes = async () => {
          setIsLoading(true);
          const [computedRouteA, computedRouteB] = await Promise.all([
            stopsA.length > 0
              ? computeRoute(parsedData.origin, stopsA)
              : Promise.resolve(null),
            stopsB.length > 0
              ? computeRoute(parsedData.origin, stopsB)
              : Promise.resolve(null),
          ]);
          if (computedRouteA) {
            setRouteA({ ...computedRouteA, color: '#e60000', visible: true });
          }
          if (computedRouteB) {
            setRouteB({ ...computedRouteB, color: '#1fd634', visible: true });
          }
          setIsLoading(false);
        };

        calculateRoutes();
      }
    } else {
      router.push('/routes/new');
    }
  }, [router]);

  // Listener em tempo real para detectar novos stops adicionados via Lunna
  React.useEffect(() => {
    // Funciona tanto para rotas draft quanto para rotas existentes (Lunna)
    const routeId = routeData?.draftRouteId || routeData?.currentRouteId;
    if (isLoading || !routeId) return;

    const routeRef = editorRoute(routeId);

    const unsubscribe = onSnapshot(routeRef, (snapshot) => {
      if (!snapshot.exists()) return;

      const data = snapshot.data();
      const persistedPool: PlaceValue[] = data.unassignedStops ?? [];
      const original: PlaceValue[] = routeData?.isDraft ? data.stops ?? [] : [];
      const newlyImported = original.filter(stop => !draftSourceKeys.current.has(getStopIdentityKey(stop)));
      if (routeData?.isDraft) draftSourceKeys.current = new Set(original.map(getStopIdentityKey));
      const arranged: PlaceValue[][] = Array.isArray(data.organizedRoutes)
        ? data.organizedRoutes.map((entry: DraftArrangement) => entry.stops) : [];
      const newStops = availableRouteStops([...newlyImported, ...persistedPool], [
        ...arranged, routeA?.stops ?? [], routeB?.stops ?? [], unassignedStops,
        ...dynamicRoutes.map(route => route.data.stops),
      ]);

      if (newStops.length > 0) {
        console.log('📥 Novos stops detectados via Lunna:', newStops.length);
        setUnassignedStops(prev => [...prev, ...availableRouteStops(newStops, [prev])]);
        toast({
          title: 'Novos pontos adicionados',
          description: `${newStops.length} ponto(s) foram adicionados via Lunna e estão em "Não Alocados"`,
        });
      }
    }, (error) => {
      console.error('Erro ao escutar mudanças no draft:', error);
    });

    return () => unsubscribe();
  }, [isLoading, routeData?.draftRouteId, routeData?.currentRouteId, routeData?.isDraft, routeA, routeB, dynamicRoutes, unassignedStops]);

  const geocodeAddress = React.useCallback(
    (address: string): Promise<PlaceValue | null> => {
      return new Promise((resolve) => {
        try {
          const geocoder = new google.maps.Geocoder();
          geocoder.geocode({ address, region: 'BR' }, (results, status) => {
            if (status === 'OK' && results && results[0]) {
              const place = results[0];
              const location = place.geometry.location;
              const component = (type: string) => place.address_components?.find(part => part.types.includes(type));
              resolve({
                id: `geocoded-${place.place_id}-${Date.now()}`,
                city: component('administrative_area_level_2')?.long_name ?? component('locality')?.long_name,
                state: component('administrative_area_level_1')?.short_name,
                address: place.formatted_address,
                placeId: place.place_id,
                lat: location.lat(),
                lng: location.lng(),
              });
            } else {
              console.warn(`Geocoding failed for "${address}": ${status}`);
              resolve(null);
            }
          });
        } catch (e) {
          console.error('Geocoding error:', e);
          resolve(null);
        }
      });
    },
    []
  );

  const reverseGeocode = React.useCallback(
    (lat: number, lng: number): Promise<(Partial<typeof manualService> & { uf?: string }) | null> => {
      return new Promise((resolve) => {
        const geocoder = new google.maps.Geocoder();
        geocoder.geocode({ location: { lat, lng } }, (results, status) => {
          if (status === 'OK' && results && results[0]) {
            const place = results[0];
            const address: Partial<typeof manualService> & { uf?: string } = {};

            const get = (type: string) => place.address_components.find(c => c.types.includes(type))?.long_name;

            address.rua = get('route');
            address.numero = get('street_number');
            address.bairro = get('sublocality_level_1') || get('political');
            address.cidade = get('administrative_area_level_2') || get('locality');
            address.uf = place.address_components.find(c => c.types.includes('administrative_area_level_1'))?.short_name;
            address.cep = get('postal_code');

            resolve(address);
          } else {
            resolve(null);
          }
        });
      });
    },
    []
  );

  // Search functionality - highlight matching stops
  React.useEffect(() => {
    if (!searchQuery.trim()) {
      setHighlightedStops([]);
      return;
    }

    const normalizedQuery = searchQuery.toLowerCase().trim();
    const matchingStopIds: string[] = [];

    const checkStop = (stop: PlaceValue) => {
      const fields = [
        stop.customerName,
        stop.address,
        stop.phone,
        stop.orderNumber,
        stop.notes,
        stop.complemento,
      ];

      return fields.some(field => field && field.toLowerCase().includes(normalizedQuery));
    };

    // Check Route A
    if (routeA?.stops) {
      routeA.stops.forEach(stop => {
        if (checkStop(stop)) {
          matchingStopIds.push(stop.id);
        }
      });
    }

    // Check Route B
    if (routeB?.stops) {
      routeB.stops.forEach(stop => {
        if (checkStop(stop)) {
          matchingStopIds.push(stop.id);
        }
      });
    }

    // Check unassigned stops
    unassignedStops.forEach(stop => {
      if (checkStop(stop)) {
        matchingStopIds.push(stop.id);
      }
    });

    setHighlightedStops(matchingStopIds);
  }, [searchQuery, routeA, routeB, unassignedStops]);

  const handleManualServiceChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { id, value } = e.target;
    setManualService(prev => ({...prev, [id]: value}));

    if (id === 'locationLink') {
      handleLocationLinkPaste(value);
    }
  };

  const handleEditServiceChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { id, value } = e.target;
    setEditService(prev => ({...prev, [id]: value}));

    if (id === 'locationLink') {
      handleEditLocationLinkPaste(value);
    }
  };

  const handleEditLocationLinkPaste = async (url: string) => {
    const match = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (!match) return;

    const lat = parseFloat(match[1]);
    const lng = parseFloat(match[2]);

    // Armazenar coordenadas e mostrar diálogo de escolha
    setPendingCoordinates({ lat, lng });
    setShowCoordinateUpdateDialog(true);
  };

  const handleUpdateCoordinatesOnly = () => {
    if (!pendingCoordinates) return;

    setEditService(prev => ({
      ...prev,
      lat: pendingCoordinates.lat,
      lng: pendingCoordinates.lng,
    }));
    setShowEditMap(true);
    setShowCoordinateUpdateDialog(false);
    setPendingCoordinates(null);
    toast({
      title: "Coordenadas atualizadas!",
      description: "Apenas a posição do alfinete foi atualizada. O endereço permanece o mesmo."
    });
  };

  const handleUpdateFullAddress = async () => {
    if (!pendingCoordinates) return;

    const { lat, lng } = pendingCoordinates;

    toast({ title: "Analisando link...", description: "Buscando endereço a partir das coordenadas." });

    const addressDetails = await reverseGeocode(lat, lng);
    if (addressDetails) {
      setEditService(prev => ({
        ...prev,
        ...addressDetails,
        lat,
        lng,
      }));
      setShowEditMap(true);
      setShowCoordinateUpdateDialog(false);
      setPendingCoordinates(null);
      toast({
        title: "Endereço atualizado!",
        description: "Os campos foram preenchidos automaticamente. Você pode ajustar a posição do alfinete no mapa."
      });
    } else {
      toast({
        variant: 'destructive',
        title: "Falha na busca",
        description: "Não foi possível encontrar o endereço para este link."
      });
      setShowCoordinateUpdateDialog(false);
      setPendingCoordinates(null);
    }
  };

  const handleLocationLinkPaste = async (url: string) => {
    const match = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (!match) return;

    const lat = parseFloat(match[1]);
    const lng = parseFloat(match[2]);

    toast({ title: "Analisando link...", description: "Buscando endereço a partir das coordenadas." });

    const addressDetails = await reverseGeocode(lat, lng);
    if (addressDetails) {
      setManualService(prev => ({
        ...prev,
        ...addressDetails,
      }));
      toast({ title: "Endereço preenchido!", description: "Os campos foram preenchidos automaticamente." });
    } else {
      toast({ variant: 'destructive', title: "Falha na busca", description: "Não foi possível encontrar o endereço para este link." });
    }
  };

  const handleSearchCepForEdit = async () => {
    const cep = editService.cep.replace(/\D/g, '');
    if (cep.length !== 8) {
      toast({ variant: 'destructive', title: "CEP inválido", description: "Digite um CEP válido com 8 dígitos." });
      return;
    }

    toast({ title: "Buscando CEP...", description: "Procurando informações do endereço." });

    try {
      const response = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
      const data = await response.json();

      if (data.erro) {
        toast({ variant: 'destructive', title: "CEP não encontrado", description: "Não foi possível encontrar o endereço para este CEP." });
        return;
      }

      // Atualiza os campos com os dados do CEP
      const newRua = data.logradouro || editService.rua;
      const newBairro = data.bairro || editService.bairro;
      const newCidade = data.localidade || editService.cidade;
      const newCep = data.cep || editService.cep;

      setEditService(prev => ({
        ...prev,
        rua: newRua,
        bairro: newBairro,
        cidade: newCidade,
        cep: newCep,
      }));

      toast({ title: "Endereço encontrado!", description: "Os campos foram preenchidos. Clique em 'Salvar Alterações' para atualizar o mapa." });
    } catch (error) {
      console.error('Error fetching CEP:', error);
      toast({ variant: 'destructive', title: "Erro na busca", description: "Ocorreu um erro ao buscar o CEP." });
    }
  };

  const handleSearchCepForManual = async () => {
    const cep = manualService.cep.replace(/\D/g, '');
    if (cep.length !== 8) {
      toast({ variant: 'destructive', title: "CEP inválido", description: "Digite um CEP válido com 8 dígitos." });
      return;
    }

    toast({ title: "Buscando CEP...", description: "Procurando informações do endereço." });

    try {
      const response = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
      const data = await response.json();

      if (data.erro) {
        toast({ variant: 'destructive', title: "CEP não encontrado", description: "Não foi possível encontrar o endereço para este CEP." });
        return;
      }

      setManualService(prev => ({
        ...prev,
        rua: data.logradouro || prev.rua,
        bairro: data.bairro || prev.bairro,
        cidade: data.localidade || prev.cidade,
        cep: data.cep || prev.cep,
      }));

      toast({ title: "Endereço encontrado!", description: "Os campos foram preenchidos automaticamente." });
    } catch (error) {
      console.error('Error fetching CEP:', error);
      toast({ variant: 'destructive', title: "Erro na busca", description: "Ocorreu um erro ao buscar o CEP." });
    }
  };

  const handleSaveEditedService = async () => {
    if (!stopToEdit) return;

    const { rua, numero, bairro, cidade, cep, lat, lng } = editService;
    if (!rua || !bairro || !cidade) {
      toast({
        variant: 'destructive',
        title: 'Campos Obrigatórios',
        description: 'Rua, bairro e cidade são obrigatórios para geocodificar o endereço.',
      });
      return;
    }

    let geocoded;

    // Se temos lat/lng do mapa ajustado, usar essas coordenadas
    if (lat && lng) {
      const addressString = numero
        ? `${rua}, ${numero}, ${bairro}, ${cidade}, ${cep}, Brasil`
        : `${rua}, ${bairro}, ${cidade}, ${cep}, Brasil`;
      const address = await reverseGeocode(lat, lng);
      geocoded = {
        lat,
        lng,
        address: addressString,
        placeId: stopToEdit.stop.placeId || `manual-${Date.now()}`,
        city: address?.cidade,
        state: address?.uf,
      };
    } else {
      // Caso contrário, geocodificar o endereço
      const addressString = numero
        ? `${rua}, ${numero}, ${bairro}, ${cidade}, ${cep}, Brasil`
        : `${rua}, ${bairro}, ${cidade}, ${cep}, Brasil`;
      geocoded = await geocodeAddress(addressString);
    }

    if (geocoded) {
      const updatedStop: PlaceValue = {
        ...geocoded,
        id: stopToEdit.stop.id,
        address: geocoded.address,
        customerName: editService.customerName,
        phone: editService.phone,
        orderNumber: editService.orderNumber,
        timeWindowStart: editService.timeWindowStart,
        timeWindowEnd: editService.timeWindowEnd,
        complemento: editService.complemento,
        notes: editService.notes,
      };

      // Update the stop in the appropriate route or unassigned list
      if (stopToEdit.routeKey === 'unassigned') {
        const updatedStops = [...unassignedStops];
        updatedStops[stopToEdit.index] = updatedStop;
        setUnassignedStops(updatedStops);
        toast({ title: 'Serviço Atualizado!', description: 'As informações do serviço foram atualizadas.' });
      } else {
        // Para stops em uma rota, precisa do routeData
        if (!routeData) {
          toast({ variant: 'destructive', title: 'Erro', description: 'Dados da rota não encontrados.' });
          return;
        }

        const targetRoute = stopToEdit.routeKey === 'A' ? routeA : routeB;
        const setter = stopToEdit.routeKey === 'A' ? setRouteA : setRouteB;

        if (!targetRoute) return;

        const updatedStops = [...targetRoute.stops];
        updatedStops[stopToEdit.index] = updatedStop;

        // Recalculate route
        const newRouteInfo = await computeRoute(routeData.origin, updatedStops);
        if (newRouteInfo) {
          setter(prev => prev ? {
            ...prev,
            ...newRouteInfo,
            stops: updatedStops,
            color: targetRoute.color,
            visible: targetRoute.visible
          } : null);
        }

        toast({ title: 'Serviço Atualizado!', description: 'A rota foi recalculada com as novas informações.' });
      }

      setIsEditStopDialogOpen(false);
      setStopToEdit(null);
      setShowEditMap(false);
      setEditService({
        customerName: '',
        phone: '',
        orderNumber: '',
        timeWindowStart: '',
        timeWindowEnd: '',
        locationLink: '',
        cep: '',
        rua: '',
        numero: '',
        complemento: '',
        bairro: '',
        cidade: '',
        notes: '',
        lat: null,
        lng: null,
      });
    } else {
      toast({
        variant: 'destructive',
        title: 'Falha na Geocodificação',
        description: 'Não foi possível encontrar o endereço. Verifique os dados e tente novamente.',
      });
    }
  };

  const handleAddService = async () => {
    const { rua, numero, bairro, cidade, cep } = manualService;
    if (!rua || !bairro || !cidade) {
      toast({
        variant: 'destructive',
        title: 'Campos Obrigatórios',
        description: 'Rua, bairro e cidade são obrigatórios para geocodificar o endereço.',
      });
      return;
    }

    const addressString = numero
      ? `${rua}, ${numero}, ${bairro}, ${cidade}, ${cep}, Brasil`
      : `${rua}, ${bairro}, ${cidade}, ${cep}, Brasil`;

    const geocoded = await geocodeAddress(addressString);

    if (geocoded) {
      let registeredStop: PlaceValue = {
        ...geocoded,
        id: `manual-${Date.now()}`,
        customerName: manualService.customerName,
        phone: manualService.phone,
        notes: manualService.notes,
      };
      if (native && routeData?.isDraft && routeData.draftRouteId) {
        try {
          registeredStop = await addManualStop(routeData.draftRouteId, registeredStop);
        } catch {
          toast({
            variant: 'destructive',
            title: 'Serviço não adicionado',
            description: 'Recarregue o rascunho e tente novamente.',
          });
          return;
        }
      }
      const newStop = { ...registeredStop, isNewlyAdded: true };

      // Add to selected route or unassigned
      if (selectedRouteForNewService === 'unassigned') {
        setUnassignedStops(prev => [...prev, newStop]);
        toast({
          title: 'Serviço Adicionado!',
          description: 'O novo serviço está na lista de não alocados.',
        });

        // Remover a marcação de "recém-adicionado" após 10 segundos
        setTimeout(() => {
          setUnassignedStops(prev => prev.map(stop =>
            stop.id === newStop.id ? { ...stop, isNewlyAdded: false } : stop
          ));
        }, 10000);
      } else {
        // Add to route A or B and recalculate
        const targetRoute = selectedRouteForNewService === 'A' ? routeA : routeB;
        const setter = selectedRouteForNewService === 'A' ? setRouteA : setRouteB;

        if (!targetRoute || !routeData) {
          toast({
            variant: 'destructive',
            title: 'Erro',
            description: 'Rota não encontrada.',
          });
          return;
        }

        const newStops = [...targetRoute.stops, newStop];
        setter(prev => prev ? { ...prev, stops: newStops, encodedPolyline: '' } : null);

        // Recalculate route
        const newRouteInfo = await computeRoute(routeData.origin, newStops);
        if (newRouteInfo) {
          setter(prev => prev ? { ...prev, ...newRouteInfo, stops: newStops, color: targetRoute.color, visible: targetRoute.visible } : null);

          // If this is an existing route, update Firestore so driver app receives the update
          if (routeData.isExistingRoute && routeData.currentRouteId) {
            try {
              const routeRef = editorRoute(routeData.currentRouteId);
              await updateDoc(routeRef, {
                stops: newStops,
                encodedPolyline: newRouteInfo.encodedPolyline,
                distanceMeters: newRouteInfo.distanceMeters,
                duration: newRouteInfo.duration,
              });
            } catch (error) {
              console.error('Erro ao atualizar rota no Firestore:', error);
              toast({
                variant: 'destructive',
                title: 'Aviso',
                description: 'O ponto foi adicionado localmente, mas pode não sincronizar com o app do motorista.',
              });
            }
          }
        }

        toast({
          title: 'Serviço Adicionado!',
          description: `O serviço foi adicionado à ${routeNames[selectedRouteForNewService]}.${routeData.isExistingRoute ? ' O motorista receberá a atualização.' : ''}`,
        });

        // Remover a marcação de "recém-adicionado" após 10 segundos
        setTimeout(() => {
          setter(prev => {
            if (!prev) return prev;
            return {
              ...prev,
              stops: prev.stops.map(stop =>
                stop.id === newStop.id ? { ...stop, isNewlyAdded: false } : stop
              )
            };
          });
        }, 10000);
      }

      setManualService({
        customerName: '',
        phone: '',
        locationLink: '',
        cep: '',
        rua: '',
        numero: '',
        complemento: '',
        bairro: '',
        cidade: '',
        notes: '',
      });
      setSelectedRouteForNewService('unassigned');
      setIsAddServiceDialogOpen(false);
    } else {
      toast({
        variant: 'destructive',
        title: 'Falha na Geocodificação',
        description: 'Não foi possível encontrar o endereço. Verifique os dados e tente novamente.',
      });
    }
  };


  const handleDragStart = (event: DragStartEvent) => {
    const { active } = event;
    setActiveId(active.id as string);

    // Find the stop being dragged
    const routeKey = active.data.current?.routeKey as 'A' | 'B';
    const index = active.data.current?.index as number;

    setActiveRouteKey(routeKey);
    setActiveIndex(index);

    if (routeKey && index !== undefined) {
      const route = routeKey === 'A' ? routeA : routeB;
      if (route) {
        // Get from pendingEdits if exists, otherwise from route
        const stops = pendingEdits[routeKey] || route.stops;
        setActiveStop(stops[index]);
      }
    }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;

    setActiveId(null);
    setActiveStop(null);
    setActiveRouteKey(null);
    setActiveIndex(null);

    if (!over || active.id === over.id) {
      return;
    }

    const activeRouteKey = active.data.current?.routeKey as string | 'unassigned';
    const overRouteKey = over.data.current?.routeKey as string;
    if (isClosedPlanningRoute(getRoute(activeRouteKey)?.status) ||
        isClosedPlanningRoute(getRoute(overRouteKey)?.status)) return;

    // Case: Moving from unassigned to a route
    if (activeRouteKey === 'unassigned' && overRouteKey && overRouteKey !== 'unassigned') {
      if (!routeData) return;

      const targetRoute = getRoute(overRouteKey);
      const stopToMove = active.data.current?.stop as PlaceValue;

      if (!stopToMove) return;

      if (!stopToMove.lat || !stopToMove.lng) {
        toast({ variant: 'destructive', title: 'Endereço sem coordenadas',
          description: 'Edite o endereço do ponto antes de incluí-lo na rota.' });
        return;
      }

      if (native && overRouteKey === 'A' && routeData.isExistingRoute && routeData.currentRouteId && targetRoute) {
        await persistPoolMove('allocate', overRouteKey, routeData.currentRouteId, targetRoute, stopToMove,
          [...(pendingEdits[overRouteKey] ?? targetRoute.stops), stopToMove], routeData.origin);
        return;
      }

      markDraftMove();
      // Remove from unassigned by matching the stop ID
      const stopId = String(stopToMove.id ?? stopToMove.placeId);
      setUnassignedStops(prev => prev.filter(s => String(s.id ?? s.placeId) !== stopId));

      // Mark as recently inserted and add to target route
      // The highlight will remain until the route is assigned to a driver
      const markedStop = { ...stopToMove, _recentlyInserted: true };
      const newTargetStops = targetRoute ? [...targetRoute.stops, markedStop] : [markedStop];

      setRoute(overRouteKey, prev => prev ? { ...prev, stops: newTargetStops, encodedPolyline: '' } : null);

      // Recalculate route
      const newRouteInfo = await computeRoute(routeData.origin, newTargetStops);
      if (newRouteInfo) {
        setRoute(overRouteKey, prev => prev ? {
          ...prev,
          ...newRouteInfo,
          stops: newTargetStops,
          color: targetRoute?.color || (overRouteKey === 'A' ? '#e60000' : overRouteKey === 'B' ? '#1fd634' : dynamicRoutes.find(r => r.key === overRouteKey)?.color || '#fa9200'),
          visible: targetRoute?.visible ?? true
        } : {
          ...newRouteInfo,
          stops: newTargetStops,
          color: overRouteKey === 'A' ? '#e60000' : overRouteKey === 'B' ? '#1fd634' : dynamicRoutes.find(r => r.key === overRouteKey)?.color || '#fa9200',
          visible: true
        });

        // Se for uma rota existente, persistir no Firestore
        if (routeData.isExistingRoute && routeData.currentRouteId) {
          try {
            const routeRef = editorRoute(routeData.currentRouteId);
            await updateDoc(routeRef, {
              stops: newTargetStops,
              encodedPolyline: newRouteInfo.encodedPolyline,
              distanceMeters: newRouteInfo.distanceMeters,
              duration: newRouteInfo.duration,
            });
            console.log('✅ [handleDragEnd] Firestore atualizado com sucesso!');

            // Registrar no activity log
            if (user && targetRoute) {
              logLegacyEditorActivity("logPointAddedToRoute",{
                userId: user.uid,
                userName: user.email || 'Usuário',
                pointId: stopToMove.id || stopToMove.placeId,
                pointCode: stopToMove.pointCode || '',
                routeId: routeData.currentRouteId!,
                routeCode: targetRoute.code || '',
                address: stopToMove.address,
              }).catch(err => console.error('[ActivityLog] Erro ao registrar adição:', err));
            }
          } catch (error) {
            console.error('❌ [handleDragEnd] Erro ao atualizar Firestore:', error);
            toast({
              variant: 'destructive',
              title: 'Aviso',
              description: 'O ponto foi adicionado localmente, mas pode não sincronizar com o app do motorista.',
            });
          }
        }
      }

      const routeName = overRouteKey === 'A' ? routeNames.A : overRouteKey === 'B' ? routeNames.B : dynamicRoutes.find(r => r.key === overRouteKey)?.name || `Rota ${overRouteKey}`;
      toast({
        title: routeData.isDraft ? 'Ponto pendente no rascunho' : 'Serviço adicionado',
        description: `O serviço foi incluído no planejamento de ${routeName}.`
      });

      return;
    }

    if (!activeRouteKey || !overRouteKey || activeRouteKey === 'unassigned') {
        return;
    }

    // Case 1: Moving within the same route - save as pending edit
    if (activeRouteKey === overRouteKey) {
      const currentRoute = getRoute(activeRouteKey);
      if (!currentRoute || !routeData) return;

      const oldIndex = active.data.current?.index as number;
      const newIndex = over.data.current?.index as number;

      // Check if there's already a pending edit, if so use that, otherwise use current route
      const currentPending = pendingEdits[activeRouteKey];
      const stopsToReorder = currentPending || currentRoute.stops.map((stop, idx) => ({
        ...stop,
        _originalIndex: idx // Store original index
      }));

      const newStops = arrayMove(stopsToReorder, oldIndex, newIndex);

      // Mark the moved stop with _wasMoved flag
      const stopId = String(newStops[newIndex].id ?? newStops[newIndex].placeId);
      const updatedStops = newStops.map(stop => {
        const currentStopId = String(stop.id ?? stop.placeId);
        if (currentStopId === stopId) {
          return { ...stop, _wasMoved: true };
        }
        return stop;
      });

      // Save as pending edit (don't recalculate route yet)
      setPendingEdits(prev => ({
        ...prev,
        [activeRouteKey]: updatedStops
      }));
    }
    // Case 2: Moving between different routes - save as pending edit
    else {
      const sourceRoute = getRoute(activeRouteKey);
      const targetRoute = getRoute(overRouteKey);

      // Permitir targetRoute null (rota vazia recém-criada)
      if (!sourceRoute || !routeData) return;

      const activeIndex = active.data.current?.index as number;
      const overIndex = over.data.current?.index as number;

      // Check if there's already a pending edit for source route
      const currentSourcePending = pendingEdits[activeRouteKey];
      const sourceStopsToEdit = currentSourcePending || sourceRoute.stops.map((stop, idx) => ({
        ...stop,
        _originalIndex: (stop as any)._originalIndex ?? idx
      }));

      // Check if there's already a pending edit for target route
      const currentTargetPending = pendingEdits[overRouteKey];
      const targetStopsToEdit = currentTargetPending || (targetRoute?.stops || []).map((stop, idx) => ({
        ...stop,
        _originalIndex: (stop as any)._originalIndex ?? idx
      }));

      // Get stop to move from the correct source (pending edits or original route)
      const stopToMove = sourceStopsToEdit[activeIndex];

      // Get the original index if it exists, otherwise use current index
      const originalIndexOfMovedStop = (stopToMove as any)._originalIndex ?? activeIndex;

      // Remove from source
      const newSourceStops = sourceStopsToEdit.filter((_, i) => i !== activeIndex);

      // Add to target at the position of the over item with marker for cross-route movement
      const movedStopId = String(stopToMove.id ?? stopToMove.placeId);

      // Check if stop already exists in target (to prevent duplicates)
      const existsInTarget = targetStopsToEdit.some(s =>
        String(s.id ?? s.placeId) === movedStopId
      );

      let newTargetStops;
      if (existsInTarget) {
        // If already exists, just reorder within target
        const existingIndex = targetStopsToEdit.findIndex(s =>
          String(s.id ?? s.placeId) === movedStopId
        );
        newTargetStops = [...targetStopsToEdit];
        const [removed] = newTargetStops.splice(existingIndex, 1);
        newTargetStops.splice(overIndex, 0, removed);
      } else {
        // Normal case: add to target
        newTargetStops = [...targetStopsToEdit];
        const movedStop = {
          ...stopToMove,
          _originalIndex: originalIndexOfMovedStop, // Preserve the original index from source route
          _wasMoved: true,
          _movedFromRoute: activeRouteKey, // Track which route it came from
          _originalRouteColor: sourceRoute.color, // Preserve original route color
          // Rastreamento de movimentação entre rotas
          previousRouteId: activeRouteKey === 'A' ? routeData.currentRouteId : undefined,
          previousRouteCode: sourceRoute.code,
          movedFromPointCode: stopToMove.pointCode,
          movedAt: new Date(),
          movedBy: user?.uid,
          movedByName: user?.email || 'Usuário',
        };
        newTargetStops.splice(overIndex, 0, movedStop);
      }

      // Save as pending edits for both routes
      setPendingEdits(prev => ({
        ...prev,
        [activeRouteKey]: newSourceStops,
        [overRouteKey]: newTargetStops
      }));
    }
  };

  // Helper functions to manage routes dynamically
  const getRoute = (routeKey: string) => {
    if (routeKey === 'A') return routeA;
    if (routeKey === 'B') return routeB;
    const dynamicRoute = dynamicRoutes.find(r => r.key === routeKey);
    return dynamicRoute?.data || null;
  };

  const setRoute = (routeKey: string, updater: (prev: RouteInfo | null) => RouteInfo | null) => {
    if (routeKey === 'A') {
      setRouteA(updater);
    } else if (routeKey === 'B') {
      setRouteB(updater);
    } else {
      setDynamicRoutes(prev => prev.map(r =>
        r.key === routeKey
          ? { ...r, data: updater(r.data) || r.data }
          : r
      ));
    }
  };

  // Function to add a new dynamic route
  const handleAddNewRoute = () => {
    const routeColors = [
      '#e60000', // Vermelho - Icone address 1.svg
      '#1fd634', // Verde - Icone address 2.svg
      '#fa9200', // Laranja - Icone address 3.svg
      '#bf07e4', // Roxo - Icone address 4.svg
      '#000000', // Preto - Icone address 5.svg
    ];
    const used = new Set([...dispatchedDraftKeys.current, ...dynamicRoutes.map(route => route.key)]);
    const keys = [
      ...Array.from({ length: 24 }, (_, index) => String.fromCharCode(67 + index)),
      ...Array.from({ length: 26 }, (_, index) => 'A' + String.fromCharCode(65 + index)),
    ];
    const nextRouteIndex = keys.findIndex(key => !used.has(key));
    if (nextRouteIndex === -1) return;
    const nextRouteLetter = keys[nextRouteIndex];
    const color = routeColors[nextRouteIndex % routeColors.length];

    const newRoute = {
      key: nextRouteLetter,
      name: `Rota ${nextRouteIndex + 3}`, // Rota 3, Rota 4, etc. (A=1, B=2)
      data: {
        stops: [],
        distanceMeters: 0,
        duration: '0s',
        encodedPolyline: '',
        color: color,
        visible: true,
      },
      color: color,
    };

    setDynamicRoutes(prev => [...prev, newRoute]);
    toast({
      title: 'Nova rota criada!',
      description: `${newRoute.name} foi adicionada. Arraste serviços para ela.`
    });
  };

  // Função para persistir todas as rotas organizadas no Firestore
  // Isso garante que a divisão de rotas seja salva e possa ser recuperada em outro computador
  const persistOrganizedRoutes = React.useCallback(async () => {
    if (!routeData?.isDraft || !routeData?.draftRouteId) {
      return; // Não persiste se não for rascunho
    }

    // Verificar se temos pelo menos uma rota para persistir
    if (!routeA && !routeB && !dynamicRoutes.length && !unassignedStops.length) return;

    const version=draftMoveVersion.current;
    try {
      const organizedRoutes: Array<{
        key: string;
        name: string;
        stops: PlaceValue[];
        info: {
          distanceMeters: number;
          duration: string;
          encodedPolyline: string;
          color: string;
        };
        dispatched: boolean;
      }> = [];

      // Adicionar Rota A (somente se tiver stops)
      if (routeA && routeA.stops.length > 0) {
        organizedRoutes.push({
          key: 'A',
          name: routeNames.A,
          stops: routeA.stops,
          info: {
            distanceMeters: routeA.distanceMeters,
            duration: routeA.duration,
            encodedPolyline: routeA.encodedPolyline,
            color: routeA.color || '#e60000',
          },
          dispatched: false,
        });
      }

      // Adicionar Rota B (somente se tiver stops)
      if (routeB && routeB.stops.length > 0) {
        organizedRoutes.push({
          key: 'B',
          name: routeNames.B,
          stops: routeB.stops,
          info: {
            distanceMeters: routeB.distanceMeters,
            duration: routeB.duration,
            encodedPolyline: routeB.encodedPolyline,
            color: routeB.color || '#0066cc',
          },
          dispatched: false,
        });
      }

      // Adicionar rotas dinâmicas (C, D, E, etc.)
      for (const dynRoute of dynamicRoutes) {
        if (dynRoute.data && dynRoute.data.stops.length > 0) {
          organizedRoutes.push({
            key: dynRoute.key,
            name: dynRoute.name,
            stops: dynRoute.data.stops,
            info: {
              distanceMeters: dynRoute.data.distanceMeters,
              duration: dynRoute.data.duration,
              encodedPolyline: dynRoute.data.encodedPolyline,
              color: dynRoute.color,
            },
            dispatched: false,
          });
        }
      }

      const draftRef = editorRoute(routeData.draftRouteId);
      const available = availableRouteStops(unassignedStops, organizedRoutes.map(route => route.stops));
      const arrangement = { organizedRoutes, routeNames, unassignedStops: available };
      const fingerprint = draftArrangementFingerprint(draftRef.id, organizedRoutes, available);
      if (fingerprint === savedDraftPlan.current) return;
      const save = draftWrites.current.catch(() => {}).then(async () => {
        if (fingerprint === savedDraftPlan.current) return;
        await updateDoc(draftRef, { ...arrangement, updatedAt: serverTimestamp() });
        savedDraftPlan.current = fingerprint;
      });
      draftWrites.current = save;
      await save;
      if (version === draftMoveVersion.current) setDraftMoveState(null);
    } catch (error) {
      if (version && version===draftMoveVersion.current) setDraftMoveState('error');
      throw error;
    }
  }, [routeData, routeA, routeB, dynamicRoutes, routeNames, unassignedStops, updateDoc]);

  // useEffect para persistir automaticamente quando as rotas mudam (com debounce)
  React.useEffect(() => {
    if (!routeData?.isDraft || !routeData?.draftRouteId || isLoading || Object.values(isSaving).some(Boolean)) {
      return;
    }

    // Debounce de 2 segundos para evitar múltiplas escritas
    const timeoutId = setTimeout(() => {
      void persistOrganizedRoutes().catch(error => console.error('Erro ao persistir o rascunho:', error));
    }, 2000);

    return () => clearTimeout(timeoutId);
  }, [routeA, routeB, dynamicRoutes, routeNames, persistOrganizedRoutes, routeData, isLoading, isSaving]);

  const handleOptimizeSingleRoute = async (routeKey: 'A' | 'B') => {
    const routeToOptimize = routeKey === 'A' ? routeA : routeB;
    const setter = routeKey === 'A' ? setRouteA : setRouteB;

    if (!routeToOptimize || !routeData) {
        toast({ variant: 'destructive', title: "Erro", description: "Dados da rota não encontrados." });
        return;
    }

    setIsOptimizing(prev => ({...prev, [routeKey]: true}));
    
    try {
        const result = await optimizeDeliveryRoutes({
            origin: routeData.origin,
            deliveryLocations: routeToOptimize.stops.map(s => ({
              id: s.id,
              lat: s.lat,
              lng: s.lng,
              hasTimePreference: s.hasTimePreference,
            })),
        });
        
        const reorderedStops = [...routeToOptimize.stops].sort((a, b) => {
            const indexA = result.optimizedStops.findIndex(s => s.id === a.id);
            const indexB = result.optimizedStops.findIndex(s => s.id === b.id);
            return indexA - indexB;
        });

        setter((prev) => (prev ? { ...prev, stops: reorderedStops, encodedPolyline: '' } : null));
        
        const newRouteInfo = await computeRoute(routeData.origin, reorderedStops);
        if (newRouteInfo) {
            setter((prev) => (prev ? { ...prev, ...newRouteInfo, stops: reorderedStops } : null));
        }

        toast({ title: "Rota Otimizada!", description: `A Rota ${routeKey === 'A' ? '1' : '2'} foi otimizada com sucesso.` });

    } catch (error) {
        console.error("Error optimizing route:", error);
        toast({ variant: 'destructive', title: "Falha na Otimização", description: "Não foi possível otimizar a rota." });
    } finally {
        setIsOptimizing(prev => ({...prev, [routeKey]: false}));
    }
  };

  const toggleRouteVisibility = (routeKey: 'A' | 'B') => {
    const setter = routeKey === 'A' ? setRouteA : setRouteB;
    setter(prev => prev ? { ...prev, visible: !prev.visible } : null);
  };
  
  const handleAssignDriver = (routeKey: string, driverId: string) => {
    setAssignedDrivers(prev => ({...prev, [routeKey]: driverId}));

    // Remove _recentlyInserted flag from all stops in the route when a driver is assigned
    if (routeKey === 'A' || routeKey === 'B') {
      setRoute(routeKey, prev => {
        if (!prev) return prev;
        return {
          ...prev,
          stops: prev.stops.map(stop => ({
            ...stop,
            _recentlyInserted: false
          }))
        };
      });
    } else {
      // Handle dynamic routes (C, D, E, etc.)
      setDynamicRoutes(prev => prev.map(route => {
        if (route.key === routeKey) {
          return {
            ...route,
            data: {
              ...route.data,
              stops: route.data.stops.map(stop => ({
                ...stop,
                _recentlyInserted: false
              }))
            }
          };
        }
        return route;
      }));
    }
  };
  
  const handleDispatchRoute = async (routeKey: string) => {
    if (!routeData) return;

    const routeToSave = getRoute(routeKey);
    const routeName = routeNames[routeKey] ?? dynamicRoutes.find(route => route.key === routeKey)?.name ?? `Rota ${routeKey}`;
    const driverId = assignedDrivers[routeKey];

    if (!routeToSave?.stops.length) {
        toast({ variant: 'destructive', title: 'Erro', description: 'Rota não encontrada para despacho.' });
        return;
    }
    if (!driverId) {
        toast({ variant: 'destructive', title: 'Motorista não atribuído', description: `Por favor, atribua um motorista para a ${routeName}.` });
        return;
    }

    setIsSaving(prev => ({ ...prev, [routeKey]: true }));

    try {
        const driver = availableDrivers.find(d => d.id === driverId);
        if (native && routeData.draftRouteId) await persistOrganizedRoutes();
        const routeCode = await generateRouteCode();
        const isDraft = routeData.isDraft && routeData.draftRouteId;

        // Gerar códigos sequenciais para os pontos
        const stopsWithCodes = native ? routeToSave.stops : routeToSave.stops.map((stop, index) => ({
            ...stop,
            pointCode: `${routeCode}-${String(index + 1).padStart(3, '0')}`
        }));

        // Criar um novo documento para a rota despachada
        const routeDoc = {
            code: routeCode,
            name: routeName,
            status: 'dispatched',
            createdAt: serverTimestamp(),
            plannedDate: new Date(`${routeData.routeDate.split('T')[0]}T${routeData.routeTime}`),
            origin: routeData.origin,
            stops: stopsWithCodes,
            distanceMeters: routeToSave.distanceMeters,
            duration: routeToSave.duration,
            encodedPolyline: routeToSave.encodedPolyline,
            color: routeToSave.color,
            driverId: driverId,
            driverInfo: driver ? { name: driver.name, vehicle: driver.vehicle } : null,
        };

        const docRef = await createEditorRoute(routeDoc, isDraft && native ? {draftId:routeData.draftRouteId!,key:routeKey}:undefined);

        // Registrar no activity log
        if (user) {
            await logLegacyEditorActivity("logRouteDispatched", {
                userId: user.uid,
                userName: user.email || 'Usuário',
                routeId: docRef.id,
                routeCode: routeCode,
                serviceId: routeData.serviceId,
                serviceCode: routeData.serviceCode,
                driverName: driver?.name || 'Motorista',
                driverId: driverId,
                totalPoints: stopsWithCodes.length,
            });

            // Registrar criação dos pontos
            const pointCodes = stopsWithCodes.map(s => s.pointCode).filter((c): c is string => !!c);
            if (pointCodes.length > 0) {
                await logLegacyEditorActivity("logPointsCreated", {
                    userId: user.uid,
                    userName: user.email || 'Usuário',
                    routeId: docRef.id,
                    routeCode: routeCode,
                    serviceId: routeData.serviceId,
                    serviceCode: routeData.serviceCode,
                    pointCodes: pointCodes,
                    totalPoints: pointCodes.length,
                });
            }
        }

        toast({
            title: 'Rota Despachada!',
            description: `A ${routeName} foi enviada para ${driver?.name}.`,
        });

        // Se era um draft, marcar a rota como despachada no array
        // Só deletar o draft quando TODAS as rotas forem despachadas
        if (isDraft && !native) {
            try {
                const draftRef = editorRoute(routeData.draftRouteId!);
                const draftSnap = await getDoc(draftRef);

                if (draftSnap.exists()) {
                    const draftData = draftSnap.data();
                    const organizedRoutes = draftData.organizedRoutes || [];

                    // Marcar a rota específica como despachada
                    const updatedRoutes = organizedRoutes.map((r: any) =>
                        r.key === routeKey ? { ...r, dispatched: true } : r
                    );

                    // Verificar se TODAS as rotas foram despachadas
                    const allDispatched = updatedRoutes.every((r: any) => r.dispatched);

                    if (allDispatched && !unassignedStops.length) {
                        // Todas as rotas despachadas - deletar o rascunho
                        await deleteDoc(draftRef);
                        console.log('✅ [handleDispatchRoute] Todas rotas despachadas - Draft deletado:', routeData.draftRouteId);
                        sessionStorage.removeItem(draftKey);
                    } else {
                        // Ainda tem rotas pendentes - apenas atualizar o array
                        await updateDoc(draftRef, {
                            organizedRoutes: updatedRoutes,
                            updatedAt: serverTimestamp(),
                        });
                        console.log('✅ [handleDispatchRoute] Rota', routeKey, 'marcada como despachada. Rotas restantes:',
                            updatedRoutes.filter((r: any) => !r.dispatched).length);
                    }
                }
            } catch (updateError) {
                console.error('❌ [handleDispatchRoute] Erro ao atualizar draft:', updateError);
            }
        }

        dispatchedDraftKeys.current.add(routeKey);
        if (routeKey === 'A') setRouteA(null);
        else if (routeKey === 'B') setRouteB(null);
        else setDynamicRoutes(previous => previous.filter(route => route.key !== routeKey));

    } catch (error) {
        console.error('Erro ao salvar rota:', error);
        toast({
            variant: 'destructive',
            title: 'Falha ao Salvar Rota',
            description: 'Ocorreu um erro ao tentar despachar a rota.',
        });
    } finally {
        setIsSaving(prev => ({ ...prev, [routeKey]: false }));
    }
  };

  const handleUpdateExistingRoute = async (routeKey: 'A' | 'B') => {
    if (!routeData) return;

    const routeToUpdate = routeKey === 'A' ? routeA : routeB;
    const routeName = routeNames[routeKey];

    if (!routeToUpdate) {
        toast({ variant: 'destructive', title: 'Erro', description: 'Rota não encontrada para atualização.' });
        return;
    }

    // Verificar se é uma rota existente
    if (!routeData.isExistingRoute || !routeData.existingRouteData) {
        toast({ variant: 'destructive', title: 'Erro', description: 'Esta rota ainda não foi despachada.' });
        return;
    }

    // Obter o ID da rota do Firebase
    const currentRouteId = routeData.currentRouteId;
    if (!currentRouteId) {
        toast({ variant: 'destructive', title: 'Erro', description: 'ID da rota não encontrado.' });
        return;
    }

    setIsSaving(prev => ({ ...prev, [routeKey]: true }));

    try {
        const routeRef = editorRoute(currentRouteId);

        // Buscar a rota atual do Firestore para comparar
        const currentRouteDoc = await getDoc(routeRef);
        if (!currentRouteDoc.exists()) {
          throw new Error('Rota não encontrada no Firebase');
        }

        const currentRouteData = currentRouteDoc.data();
        const oldStops = currentRouteData.stops || [];
        const newStops = routeToUpdate.stops;

        // Detectar mudanças
        const changes = detectRouteChanges(oldStops, newStops);

        // Marcar paradas modificadas
        const stopsWithFlags = markModifiedStops(newStops, changes);

        // Regenerar códigos dos pontos baseado na ordem atual
        const stopsWithUpdatedCodes = stopsWithFlags.map((stop, index) => ({
            ...stop,
            pointCode: `${currentRouteData.code}-${String(index + 1).padStart(3, '0')}`
        }));

        // Verificar se foi atribuído um motorista na aba Atribuir
        const driverId = assignedDrivers[routeKey];
        const driver = driverId ? availableDrivers.find(d => d.id === driverId) : null;

        // Preparar dados para atualização
        const updateData: Record<string, any> = {
            stops: stopsWithUpdatedCodes,
            distanceMeters: routeToUpdate.distanceMeters,
            duration: routeToUpdate.duration,
            encodedPolyline: routeToUpdate.encodedPolyline,
        };

        // Incluir motorista se foi selecionado um novo
        if (driverId && driver) {
            updateData.driverId = driverId;
            updateData.driverInfo = { name: driver.name, vehicle: driver.vehicle };
        }

        await updateDoc(routeRef, updateData);

        // Registrar mudanças de sequência no activity log
        if (user && changes.length > 0) {
            for (const change of changes) {
                if (change.changeType === 'sequence') {
                    const stopIndex = change.stopIndex;
                    const stop = stopsWithUpdatedCodes[stopIndex];
                    const oldStop = oldStops.find((s: PlaceValue) => String(s.id ?? s.placeId) === change.stopId);

                    if (stop && oldStop) {
                        await logLegacyEditorActivity("logPointReordered", {
                            userId: user.uid,
                            userName: user.email || 'Usuário',
                            pointId: stop.id || stop.placeId,
                            routeId: currentRouteId,
                            routeCode: currentRouteData.code,
                            serviceId: currentRouteData.serviceId,
                            serviceCode: currentRouteData.serviceCode,
                            oldPointCode: oldStop.pointCode,
                            newPointCode: stop.pointCode!,
                            oldPosition: change.oldValue,
                            newPosition: change.newValue,
                            address: stop.address,
                        });
                    }
                }
            }
        }

        // Registrar troca de motorista no activity log
        if (user && driverId && driver) {
            const oldDriverId = currentRouteData.driverId;
            const oldDriverName = currentRouteData.driverInfo?.name;
            if (oldDriverId !== driverId) {
                logLegacyEditorActivity("logDriverChanged",{
                    userId: user.uid,
                    userName: user.email || 'Usuário',
                    routeId: currentRouteId,
                    routeCode: currentRouteData.code,
                    serviceId: currentRouteData.serviceId,
                    serviceCode: currentRouteData.serviceCode,
                    oldDriverName,
                    oldDriverId,
                    newDriverName: driver.name,
                    newDriverId: driverId,
                }).catch(err => console.error('[ActivityLog] Erro ao registrar troca de motorista:', err));
            }
        }

        // Se houver mudanças e a rota estiver em progresso, notificar o motorista
        if (changes.length > 0 && currentRouteData.status === 'in_progress' && currentRouteData.driverId) {
          try {
            const notifyFn = callEditor.bind(null, 'notifyRouteChanges');
            await notifyFn({
              routeId: currentRouteId,
              driverId: currentRouteData.driverId,
              changes,
            });

            toast({
                title: 'Rota Atualizada!',
                description: `A ${routeName} foi atualizada. O motorista será notificado das ${changes.length} alterações.`,
            });
          } catch (notifyError) {
            console.error('Error notifying driver:', notifyError);
            toast({
                title: 'Rota Atualizada!',
                description: `A ${routeName} foi atualizada, mas houve erro ao notificar o motorista.`,
            });
          }
        } else {
          // Mensagem diferenciada se motorista foi atribuído
          const driverMessage = driverId && driver
            ? ` Motorista ${driver.name} atribuído.`
            : '';
          toast({
              title: 'Rota Atualizada!',
              description: `A ${routeName} foi atualizada com sucesso.${driverMessage}`,
          });
        }

    } catch (error) {
        console.error("Error updating route:", error);
        toast({
            variant: 'destructive',
            title: 'Falha ao Atualizar Rota',
            description: 'Ocorreu um erro ao tentar atualizar a rota.',
        });
    } finally {
        setIsSaving(prev => ({ ...prev, [routeKey]: false }));
    }
  };

  const handleRemoveStop = async (stopId: string) => {
    if (!routeData) return;

    // Find which route contains this stop
    let targetRoute: RouteInfo | null = null;
    let routeKey: 'A' | 'B' | null = null;
    let setter: React.Dispatch<React.SetStateAction<RouteInfo | null>> | null = null;

    if (routeA?.stops.some(s => String(s.id ?? s.placeId) === stopId)) {
      targetRoute = routeA;
      routeKey = 'A';
      setter = setRouteA;
    } else if (routeB?.stops.some(s => String(s.id ?? s.placeId) === stopId)) {
      targetRoute = routeB;
      routeKey = 'B';
      setter = setRouteB;
    } else if (unassignedStops.some(s => String(s.id ?? s.placeId) === stopId)) {
      // Remove from unassigned stops
      setUnassignedStops(prev => prev.filter(s => String(s.id ?? s.placeId) !== stopId));
      toast({ title: 'Parada removida!', description: 'A parada foi removida dos serviços não alocados.' });
      return;
    }

    if (!targetRoute || !setter || !routeKey) return;

    // Capturar dados da parada antes de removê-la
    const removedStop = targetRoute.stops.find(s => String(s.id ?? s.placeId) === stopId);

    // Remove the stop from the route
    const newStops = targetRoute.stops.filter(s => String(s.id ?? s.placeId) !== stopId);

    // Helper para registrar remoção no activity log
    const logRemoval = () => {
      if (user && removedStop && routeData.isExistingRoute && routeData.currentRouteId) {
        logLegacyEditorActivity("logPointRemovedFromRoute",{
          userId: user.uid,
          userName: user.email || 'Usuário',
          pointId: removedStop.id || removedStop.placeId,
          pointCode: removedStop.pointCode || '',
          routeId: routeData.currentRouteId!,
          routeCode: targetRoute!.code || '',
          address: removedStop.address,
          customerName: removedStop.customerName,
          orderNumber: removedStop.orderNumber,
          deliveryStatus: removedStop.deliveryStatus,
        }).catch(err => console.error('[ActivityLog] Erro ao registrar remoção:', err));
      }
    };

    if (newStops.length === 0) {
      // If no stops left, clear the route
      setter({
        ...targetRoute,
        stops: [],
        encodedPolyline: '',
        distanceMeters: 0,
        duration: '0s'
      });

      // Update Firestore if existing route
      if (routeData.isExistingRoute && routeData.currentRouteId) {
        try {
          const routeRef = editorRoute(routeData.currentRouteId);
          await updateDoc(routeRef, {
            stops: [],
            encodedPolyline: '',
            distanceMeters: 0,
            duration: '0s',
          });
          logRemoval();
        } catch (error) {
          console.error('❌ Erro ao atualizar Firestore:', error);
          toast({
            variant: 'destructive',
            title: 'Erro ao salvar',
            description: 'A parada foi removida localmente, mas não foi salva no servidor.',
          });
        }
      }

      toast({ title: 'Parada removida!', description: `A última parada da ${routeNames[routeKey]} foi removida.${routeData.isExistingRoute ? ' Motorista receberá atualização.' : ''}` });
    } else {
      // Recalculate route with remaining stops
      setter(prev => prev ? { ...prev, stops: newStops, encodedPolyline: '' } : null);
      const newRouteInfo = await computeRoute(routeData.origin, newStops);
      if (newRouteInfo) {
        setter(prev => prev ? { ...prev, ...newRouteInfo, stops: newStops } : null);

        // Update Firestore if existing route
        if (routeData.isExistingRoute && routeData.currentRouteId) {
          try {
            const routeRef = editorRoute(routeData.currentRouteId);
            await updateDoc(routeRef, {
              stops: newStops,
              encodedPolyline: newRouteInfo.encodedPolyline,
              distanceMeters: newRouteInfo.distanceMeters,
              duration: newRouteInfo.duration,
            });
            logRemoval();
          } catch (error) {
            console.error('❌ Erro ao atualizar Firestore:', error);
            toast({
              variant: 'destructive',
              title: 'Erro ao salvar',
              description: 'A parada foi removida localmente, mas não foi salva no servidor.',
            });
          }
        }
      }
      toast({ title: 'Parada removida!', description: `A parada foi removida da ${routeNames[routeKey]}.${routeData.isExistingRoute ? ' Motorista receberá atualização.' : ''}` });
    }
  };

  const handleEditStop = async (stopId: string) => {
    // Find which route contains this stop
    let targetStop: PlaceValue | null = null;
    let routeKey: 'A' | 'B' | 'unassigned' = 'unassigned';
    let index = -1;

    if (routeA) {
      const foundIndex = routeA.stops.findIndex(s => String(s.id ?? s.placeId) === stopId);
      if (foundIndex !== -1) {
        targetStop = routeA.stops[foundIndex];
        routeKey = 'A';
        index = foundIndex;
      }
    }

    if (!targetStop && routeB) {
      const foundIndex = routeB.stops.findIndex(s => String(s.id ?? s.placeId) === stopId);
      if (foundIndex !== -1) {
        targetStop = routeB.stops[foundIndex];
        routeKey = 'B';
        index = foundIndex;
      }
    }

    if (!targetStop) {
      const foundIndex = unassignedStops.findIndex(s => String(s.id ?? s.placeId) === stopId);
      if (foundIndex !== -1) {
        targetStop = unassignedStops[foundIndex];
        routeKey = 'unassigned';
        index = foundIndex;
      }
    }

    if (!targetStop) {
      toast({
        variant: 'destructive',
        title: 'Erro',
        description: 'Parada não encontrada.',
      });
      return;
    }

    // Populate edit form with current stop data
    setStopToEdit({ stop: targetStop, routeKey, index });

    // Endereço estruturado vem do cadastro do cliente (Luna). Pontos legados —
    // gravados antes desta mudança, ou importados de planilha — não têm esses
    // campos; só nesse caso cai na geocodificação reversa, a partir das coordenadas.
    const hasStructuredAddress = Boolean(targetStop.rua);

    setEditService({
      customerName: targetStop.customerName || '',
      phone: targetStop.phone || '',
      orderNumber: targetStop.orderNumber || '',
      timeWindowStart: targetStop.timeWindowStart || '',
      timeWindowEnd: targetStop.timeWindowEnd || '',
      locationLink: '',
      cep: targetStop.cep || '',
      rua: targetStop.rua || '',
      numero: targetStop.numero || '',
      complemento: targetStop.complemento || '',
      bairro: targetStop.bairro || '',
      cidade: targetStop.cidade || '',
      notes: targetStop.notes || '',
      lat: null,
      lng: null,
    });

    // Open edit dialog
    setIsEditStopDialogOpen(true);

    // Reverse geocode só quando o ponto não tem endereço estruturado
    if (!hasStructuredAddress && targetStop.lat && targetStop.lng) {
      const addressDetails = await reverseGeocode(targetStop.lat, targetStop.lng);
      if (addressDetails) {
        setEditService(prev => ({
          ...prev,
          rua: addressDetails.rua || prev.rua,
          numero: addressDetails.numero || prev.numero,
          bairro: addressDetails.bairro || prev.bairro,
          cidade: addressDetails.cidade || prev.cidade,
          cep: addressDetails.cep || prev.cep,
        }));
      }
    }
  };

  const persistPoolMove = async (
    kind: 'allocate' | 'return', routeKey: string, routeId: string, target: RouteInfo,
    stop: PlaceValue, plannedStops: PlaceValue[], origin: PlaceValue,
  ) => {
    const draft = pendingEdits[routeKey];
    const metrics = resolveRoutePlanMetrics(plannedStops, await computeRoute(origin, plannedStops));
    await commitRoutePoolMove(movePoolStop, [kind, routeId, stop, {
      expectedStatus: target.status, baseStops: target.stops, plannedStops, metrics,
    }], {
      toast, notify: saved => sendNotice(saved.noticeId),
      apply: (saved, updatePool, savedMetrics) => {
        setRoute(routeKey, previous => previous ? { ...previous, ...savedMetrics, stops: saved.stops } : previous);
        setUnassignedStops(updatePool);
        setPendingEdits(previous => previous[routeKey] === draft ? { ...previous, [routeKey]: null } : previous);
      },
    });
  };

  const handleRemoveFromRouteTimeline = async (stop: PlaceValue, index: number, routeKey: string) => {
    if (!routeData) return;

    const targetRoute = getRoute(routeKey);

    if (!targetRoute) return;

    // Remove the stop from the route and add to unassigned
    const newStops = targetRoute.stops.filter((_, i) => i !== index);
    if (native && routeKey === 'A' && routeData.isExistingRoute && routeData.currentRouteId) {
      await persistPoolMove('return', routeKey, routeData.currentRouteId, targetRoute, stop,
        (pendingEdits[routeKey] ?? targetRoute.stops).filter(item => item.id !== stop.id), routeData.origin);
      return;
    }
    markDraftMove();
    setUnassignedStops(prev => upsertStopInCollection(prev, stop));

    if (newStops.length === 0) {
      // If no stops left, clear the route
      setRoute(routeKey, () => ({
        ...targetRoute,
        stops: [],
        encodedPolyline: '',
        distanceMeters: 0,
        duration: '0s'
      }));
      toast({ title: 'Parada removida!', description: `A parada foi movida para serviços não alocados.` });
    } else {
      // Recalculate route with remaining stops
      setRoute(routeKey, prev => prev ? { ...prev, stops: newStops, encodedPolyline: '' } : null);
      const newRouteInfo = await computeRoute(routeData.origin, newStops);
      if (newRouteInfo) {
        setRoute(routeKey, prev => prev ? { ...prev, ...newRouteInfo, stops: newStops } : null);
      }
      toast({ title: 'Parada removida!', description: `A parada foi movida para serviços não alocados.` });
    }
  };

  const handleDeleteStopFromTimeline = async (stop: PlaceValue, index: number, routeKey: 'A' | 'B') => {
    if (!routeData) return;

    const targetRoute = routeKey === 'A' ? routeA : routeB;
    const setter = routeKey === 'A' ? setRouteA : setRouteB;

    if (!targetRoute) return;

    // Delete the stop completely from the route
    const newStops = targetRoute.stops.filter((_, i) => i !== index);

    if (newStops.length === 0) {
      // If no stops left, clear the route
      setter({
        ...targetRoute,
        stops: [],
        encodedPolyline: '',
        distanceMeters: 0,
        duration: '0s'
      });

      // Update Firestore if existing route
      if (routeData.isExistingRoute && routeData.currentRouteId) {
        try {
          const routeRef = editorRoute(routeData.currentRouteId);
          await updateDoc(routeRef, {
            stops: [],
            encodedPolyline: '',
            distanceMeters: 0,
            duration: '0s',
          });

          // Registrar no activity log
          if (user) {
            logLegacyEditorActivity("logPointRemovedFromRoute",{
              userId: user.uid,
              userName: user.email || 'Usuário',
              pointId: stop.id || stop.placeId,
              pointCode: stop.pointCode,
              routeId: routeData.currentRouteId,
              routeCode: targetRoute.code || routeKey,
              address: stop.address,
              customerName: stop.customerName,
              orderNumber: stop.orderNumber,
              deliveryStatus: stop.deliveryStatus,
            }).catch(err => console.error('[ActivityLog] Erro ao registrar exclusão:', err));
          }
        } catch (error) {
          console.error('Erro ao atualizar Firestore:', error);
        }
      }

      toast({ title: 'Ponto excluído!', description: `O ponto foi excluído permanentemente.${routeData.isExistingRoute ? ' Motorista receberá atualização.' : ''}` });
    } else {
      // Recalculate route with remaining stops
      setter(prev => prev ? { ...prev, stops: newStops, encodedPolyline: '' } : null);
      const newRouteInfo = await computeRoute(routeData.origin, newStops);
      if (newRouteInfo) {
        setter(prev => prev ? { ...prev, ...newRouteInfo, stops: newStops } : null);

        // Update Firestore if existing route
        if (routeData.isExistingRoute && routeData.currentRouteId) {
          try {
            const routeRef = editorRoute(routeData.currentRouteId);
            await updateDoc(routeRef, {
              stops: newStops,
              encodedPolyline: newRouteInfo.encodedPolyline,
              distanceMeters: newRouteInfo.distanceMeters,
              duration: newRouteInfo.duration,
            });

            // Registrar no activity log
            if (user) {
              logLegacyEditorActivity("logPointRemovedFromRoute",{
                userId: user.uid,
                userName: user.email || 'Usuário',
                pointId: stop.id || stop.placeId,
                pointCode: stop.pointCode,
                routeId: routeData.currentRouteId,
                routeCode: targetRoute.code || routeKey,
                address: stop.address,
                customerName: stop.customerName,
                orderNumber: stop.orderNumber,
                deliveryStatus: stop.deliveryStatus,
              }).catch(err => console.error('[ActivityLog] Erro ao registrar exclusão:', err));
            }
          } catch (error) {
            console.error('Erro ao atualizar Firestore:', error);
          }
        }
      }
      toast({ title: 'Ponto excluído!', description: `O ponto foi excluído permanentemente.${routeData.isExistingRoute ? ' Motorista receberá atualização.' : ''}` });
    }
  };

  const handleShowStopInfo = (stop: PlaceValue, index: number) => {
    setSelectedStopInfo(stop);
    setIsStopInfoDialogOpen(true);
  };

  const handleApplyPendingEdits = async (routeKey: 'A' | 'B') => {
    if (!routeData) return;

    const pendingStops = pendingEdits[routeKey];
    if (!pendingStops) return;

    const setter = routeKey === 'A' ? setRouteA : setRouteB;
    const currentRoute = routeKey === 'A' ? routeA : routeB;
    const otherRouteKey: 'A' | 'B' = routeKey === 'A' ? 'B' : 'A';
    const otherPendingStops = pendingEdits[otherRouteKey];

    if (!currentRoute) return;

    // Detectar paradas que foram movidas para logging
    const movedStops = pendingStops.filter((stop: any) => stop._wasMoved && stop._movedFromRoute);

    // Clean stops - remove metadata properties
    const cleanedStops = pendingStops.map(({ _originalIndex, _wasMoved, _movedFromRoute, _originalRouteColor, ...stop }: any) => stop);

    // Update state with pending stops
    setter((prev) => (prev ? { ...prev, stops: cleanedStops, encodedPolyline: '' } : null));

    // Recalculate route
    const newRouteInfo = await computeRoute(routeData.origin, cleanedStops);
    if (newRouteInfo) {
      setter((prev) => (prev ? {
        ...prev,
        ...newRouteInfo,
        stops: cleanedStops,
        color: currentRoute.color,
        visible: currentRoute.visible
      } : null));
    }

    // Check if there's a pending edit in the other route (cross-route movement)
    if (otherPendingStops) {
      const otherSetter = otherRouteKey === 'A' ? setRouteA : setRouteB;
      const otherRoute = otherRouteKey === 'A' ? routeA : routeB;

      if (otherRoute) {
        const cleanedOtherStops = otherPendingStops.map(({ _originalIndex, _wasMoved, _movedFromRoute, _originalRouteColor, ...stop }: any) => stop);

        otherSetter((prev) => (prev ? { ...prev, stops: cleanedOtherStops, encodedPolyline: '' } : null));

        const otherRouteInfo = cleanedOtherStops.length > 0
          ? await computeRoute(routeData.origin, cleanedOtherStops)
          : null;

        if (otherRouteInfo) {
          otherSetter((prev) => (prev ? {
            ...prev,
            ...otherRouteInfo,
            stops: cleanedOtherStops,
            color: otherRoute.color,
            visible: otherRoute.visible
          } : null));
        } else if (cleanedOtherStops.length === 0) {
          otherSetter((prev) => (prev ? {
            ...prev,
            stops: [],
            encodedPolyline: '',
            distanceMeters: 0,
            duration: '0s'
          } : null));
        }
      }
    }

    // If this is an existing route, save changes to Firestore
    if (routeData.isExistingRoute && routeData.currentRouteId && newRouteInfo) {
      try {
        const routeRef = editorRoute(routeData.currentRouteId);
        await updateDoc(routeRef, {
          stops: cleanedStops,
          encodedPolyline: newRouteInfo.encodedPolyline,
          distanceMeters: newRouteInfo.distanceMeters,
          duration: newRouteInfo.duration,
        });

        // Registrar movimentações de paradas no log de atividades
        if (user && movedStops.length > 0) {
          for (const movedStop of movedStops) {
            const fromRouteKey = movedStop._movedFromRoute as 'A' | 'B';
            const fromRoute = fromRouteKey === 'A' ? routeA : routeB;

            if (fromRoute && movedStop.previousRouteCode) {
              await logLegacyEditorActivity("logPointMovedToRoute",{
                userId: user.uid,
                userName: user.email || 'Usuário',
                pointId: movedStop.id || movedStop.placeId,
                oldRouteId: movedStop.previousRouteId || '',
                oldRouteCode: movedStop.previousRouteCode,
                oldPointCode: movedStop.movedFromPointCode || 'N/A',
                newRouteId: routeData.currentRouteId,
                newRouteCode: currentRoute.code || 'N/A',
                newPointCode: movedStop.pointCode || 'N/A',
                address: movedStop.address,
                serviceId: routeData.serviceId,
                serviceCode: routeData.serviceCode,
              }).catch(logError => {
                console.error('[Organize] Erro ao registrar movimentação:', logError);
              });
            }
          }
        }
      } catch (error) {
        console.error('Erro ao salvar edições no Firestore:', error);
        toast({
          variant: 'destructive',
          title: 'Erro ao salvar',
          description: 'As alterações foram aplicadas localmente, mas não foram salvas. Tente novamente.',
        });
        return;
      }
    }

    // Clear pending edits for both routes
    setPendingEdits(prev => ({
      ...prev,
      [routeKey]: null,
      ...(otherPendingStops ? { [otherRouteKey]: null } : {})
    }));

    toast({
      title: 'Edições aplicadas!',
      description: otherPendingStops
        ? `Ambas as rotas foram atualizadas com sucesso.${routeData.isExistingRoute ? ' Motorista receberá atualização.' : ''}`
        : `A ${routeNames[routeKey]} foi atualizada com sucesso.${routeData.isExistingRoute ? ' Motorista receberá atualização.' : ''}`,
    });
  };

  React.useEffect(() => {
    // If all routes have been dispatched, redirect
    if (!isLoading && !routeA && !routeB && !dynamicRoutes.length && !unassignedStops.length) {
        toast({
            title: 'Todas as rotas foram despachadas!',
            description: 'Redirecionando para a página de rotas.',
        });
        sessionStorage.removeItem(draftKey);
        const redirect = window.setTimeout(() => router.push('/routes'), 1500);
        return () => window.clearTimeout(redirect);
    }
  }, [isLoading, routeA, routeB, dynamicRoutes.length, unassignedStops.length, router, toast, draftKey]);

  if (isLoading && !routeData) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin" />
        <span className="ml-4">Carregando dados da rota...</span>
      </div>
    );
  }

  if (!routeData) {
    // Should be redirected by useEffect, but as a fallback:
    return (
      <div className="flex h-screen items-center justify-center">
        <p>
          Nenhum dado de rota encontrado. Por favor,{' '}
          <a href="/routes/new" className="underline">
            crie uma nova rota
          </a>
          .
        </p>
      </div>
    );
  }

  const { origin } = routeData;
  // Combine main routes with additional routes and dynamic routes based on visibility
  const combinedRoutes = [
    routeA,
    routeB,
    ...additionalRoutes
      .map((route, idx) => ({
        ...route,
        visible: routeVisibility[`additional-${idx}`] === true
      }))
      .filter(route => route.visible),
    ...dynamicRoutes.map(r => r.data)
  ].filter((r): r is RouteInfo => !!r);

  const toggleAdditionalRoute = (routeIdx: number) => {
    setRouteVisibility(prev => {
      const newVisibility = {
        ...prev,
        [`additional-${routeIdx}`]: !prev[`additional-${routeIdx}`]
      };
      return newVisibility;
    });
  };

  const routesForTable = [
      { key: 'A' as const, name: routeNames.A, data: routeA },
      { key: 'B' as const, name: routeNames.B, data: routeB },
  ].filter((r): r is { key: 'A' | 'B'; name: string; data: RouteInfo } => !!r.data && r.data.stops.length > 0)
   .concat(
     dynamicRoutes as any[]  // Show dynamic routes even if empty to allow dragging services to them
   );

  const handleRefreshDriverLocation = async (driverId: string) => {
    try {
      // Criar documento de solicitação de atualização
      await requestDriverLocation(driverId);

      toast({
        title: 'Atualização solicitada',
        description: 'A localização do motorista será atualizada em breve.',
      });
    } catch (error) {
      console.error('Erro ao solicitar atualização de localização:', error);
      toast({
        variant: 'destructive',
        title: 'Erro ao atualizar',
        description: 'Não foi possível solicitar a atualização da localização.',
      });
    }
  };

  return (
    <>
    <div className="flex h-[calc(100vh-4rem)] w-full flex-col overflow-hidden">
      <ResizableDivider
        defaultTopHeight={50}
        minTopHeight={20}
        minBottomHeight={20}
      >
        <div className="h-full bg-muted relative">
          <RouteMap
            ref={mapApiRef}
            height={-1}
            routes={combinedRoutes}
            origin={origin}
            unassignedStops={unassignedStops}
            onRemoveStop={handleRemoveStop}
            onEditStop={handleEditStop}
            highlightedStopIds={highlightedStops}
            // Não mostrar motoristas na página de organização (foco exclusivo na organização)
            // driverLocation={driverLocation || undefined}
            // driverLocations={driverLocations}
            // onRefreshDriverLocation={handleRefreshDriverLocation}
          />
        </div>

        <div className="h-full overflow-y-auto bg-slate-50 dark:bg-slate-950">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
        <Tabs defaultValue="organize" className="w-full">
          <div className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-8 py-4">
            <div className="flex items-center justify-between gap-4">
              <div className='flex items-center gap-4'>
                 {/* Search Bar */}
                 <div className="relative w-64">
                   <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
                   <Input
                     type="search"
                     placeholder="Buscar endereços..."
                     className="h-8 pl-8 text-sm"
                     value={searchQuery}
                     onChange={(e) => setSearchQuery(e.target.value)}
                   />
                 </div>
                 {unassignedStops.length > 0 && (
                    <Popover>
                        <PopoverTrigger asChild>
                            <Button variant="outline" aria-label="Serviços não alocados" className="relative h-9 w-9 rounded-full">
                                <PackagePlus className="h-5 w-5" />
                                <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                                    {unassignedStops.length}
                                </span>
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-80" onOpenAutoFocus={(e) => e.preventDefault()}>
                            <div className="grid gap-4">
                                <div className="space-y-2">
                                <h4 className="font-medium leading-none">Serviços não alocados</h4>
                                <p className="text-sm text-muted-foreground">
                                    Arraste estes serviços para uma das rotas abaixo.
                                </p>
                                </div>
                                <div className="grid gap-2" style={{ pointerEvents: 'auto' }}>
                                {unassignedStops.map((stop, index) => (
                                    <UnassignedStopItem
                                        key={`unassigned-${stop.id ?? stop.placeId ?? index}-${index}`}
                                        stop={stop}
                                        index={index}
                                        onOpenInfo={(id) => mapApiRef.current?.openStopInfo(id)}
                                        onDelete={(stopId) => {
                                          setUnassignedStops(prev => prev.filter(s => String(s.id ?? s.placeId) !== stopId));
                                          toast({ title: 'Serviço removido', description: 'O serviço foi excluído da lista de não alocados.' });
                                        }}
                                    />
                                ))}
                                </div>
                            </div>
                        </PopoverContent>
                    </Popover>
                 )}
              </div>
              <div className='flex items-center gap-2'>
                {Object.keys(pendingEdits).some(key => pendingEdits[key as 'A' | 'B']) && (
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setPendingEdits({ A: null, B: null });
                        toast({ title: 'Todas as edições foram canceladas' });
                      }}
                      className="border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700/50"
                    >
                      Cancelar Todas
                    </Button>
                    <Button
                      variant="default"
                      size="sm"
                      onClick={async () => {
                        const keysWithPending = Object.keys(pendingEdits).filter(key => pendingEdits[key as 'A' | 'B']) as ('A' | 'B')[];
                        for (const key of keysWithPending) {
                          await handleApplyPendingEdits(key);
                        }
                        toast({ title: 'Todas as edições foram aplicadas com sucesso!' });
                      }}
                      className="bg-primary hover:bg-primary/90"
                    >
                      <Check className="mr-2 h-4 w-4" />
                      Aplicar Todas as Edições
                    </Button>
                  </div>
                )}
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button aria-label="Adicionar ao planejamento" variant="outline" size="icon" className="border-slate-300 dark:border-slate-600">
                            <Plus className="h-4 w-4" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => { requestAnimationFrame(() => setIsAddServiceDialogOpen(true)) }}>
                            <PackagePlus className="mr-2 h-4 w-4" />
                            Adicionar um serviço
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => { handleAddNewRoute() }}>
                            <Truck className="mr-2 h-4 w-4" />
                            Adicionar uma rota
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
                {draftMoveState && (
                  <div className="flex items-center gap-2 text-sm" role="status">
                    {draftMoveState === 'pending' ? 'Salvando rascunho…' : 'Falha ao salvar o rascunho'}
                    {draftMoveState === 'error' && (
                      <Button variant="outline" size="sm" onClick={() => { setDraftMoveState('pending'); void persistOrganizedRoutes().catch(error => console.error('Erro ao persistir o rascunho:', error)); }}>
                        Tentar novamente
                      </Button>
                    )}
                  </div>
                )}
                <RoutePlanningTabs />
              </div>
            </div>
          </div>

          <div className="p-8">
            <TabsContent value="organize" className="m-0">
              <div className="bg-white dark:bg-slate-900 rounded-lg shadow-sm overflow-hidden">
                   {isLoading ? (
                    <div className="flex h-48 items-center justify-center">
                      <Loader2 className="h-8 w-8 animate-spin text-primary" />
                    </div>
                  ) : (
                    routesForTable.length > 0 ? (
                            <Table>
                            <TableHeader>
                                <TableRow className="border-b border-slate-200 dark:border-slate-800 hover:bg-transparent">
                                    <TableHead className='w-12 py-3 px-4'></TableHead>
                                    <TableHead className="py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400">Rota</TableHead>
                                    <TableHead className="py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400">Paradas</TableHead>
                                    <TableHead className="py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400">Distância</TableHead>
                                    <TableHead className="py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400">Tempo</TableHead>
                                    <TableHead className="py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400">Frete R$</TableHead>
                                    <TableHead style={{ width: `${timelineWidth}%` }} className='py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400 relative'>
                                      <div className="flex items-center justify-between">
                                        <div
                                          className="absolute left-0 top-0 bottom-0 w-1 bg-border hover:bg-primary hover:w-1.5 transition-all cursor-ew-resize flex items-center justify-center group z-10"
                                          onMouseDown={handleTimelineResizeStart}
                                        >
                                          <div className="absolute inset-y-0 -left-2 -right-2" />
                                          <div className="opacity-0 group-hover:opacity-100 transition-opacity">
                                            <svg width="8" height="24" viewBox="0 0 8 24" fill="none" className="text-muted-foreground">
                                              <path d="M2 3v18M6 3v18" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                                            </svg>
                                          </div>
                                        </div>
                                        <span>Linha do Tempo</span>
                                      </div>
                                    </TableHead>
                                    <TableHead className='w-32 py-3 px-4 text-right text-sm font-semibold text-slate-600 dark:text-slate-400'>Ações</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                            {routesForTable.map(routeItem => (
                                <TableRow key={routeItem.key} className="border-b border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50">
                                    <TableCell className="py-4 px-4 align-middle">
                                        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => toggleRouteVisibility(routeItem.key)}>
                                            {routeItem.data.visible ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                                        </Button>
                                    </TableCell>
                                    <TableCell className="py-4 px-4 font-medium text-slate-900 dark:text-slate-100">
                                        <div className="flex items-center gap-2">
                                          <List className="h-4 w-4 text-slate-500 dark:text-slate-400" />
                                          <EditableRouteName
                                            name={routeItem.name}
                                            onChange={(newName) =>
                                                setRouteNames((prev) => ({ ...prev, [routeItem.key]: newName }))
                                            }
                                          />
                                        </div>
                                    </TableCell>
                                    <TableCell className="py-4 px-4 text-slate-700 dark:text-slate-300">{(pendingEdits[routeItem.key] || routeItem.data.stops).length}</TableCell>
                                    <TableCell className="py-4 px-4 text-slate-700 dark:text-slate-300">{formatDistance(routeItem.data.distanceMeters)} km</TableCell>
                                    <TableCell className="py-4 px-4 text-slate-700 dark:text-slate-300">{formatDuration(routeItem.data.duration)}</TableCell>
                                    <TableCell className="py-4 px-4 text-slate-700 dark:text-slate-300">{calculateFreightCost(routeItem.data.distanceMeters)}</TableCell>
                                    <TableCell className="py-4 px-4">
                                        <RouteTimeline
                                        key={`timeline-${routeItem.key}-${(pendingEdits[routeItem.key] || routeItem.data.stops).map((s: PlaceValue) => s.id ?? s.placeId).join('-')}`}
                                        routeKey={routeItem.key}
                                        stops={pendingEdits[routeItem.key] || routeItem.data.stops}
                                        originalStops={pendingEdits[routeItem.key] ? routeItem.data.stops : undefined}
                                        color={routeItem.data.color}
                                        dragDelay={DRAG_DELAY}
                                        onStopClick={(stop) => {
                                            const id = String(stop.id ?? stop.placeId ?? "");
                                            if (id) mapApiRef.current?.openStopInfo(id);
                                        }}
                                        onRemoveFromRoute={(stop, index) => handleRemoveFromRouteTimeline(stop, index, routeItem.key)}
                                        onDeleteStop={(stop, index) => handleDeleteStopFromTimeline(stop, index, routeItem.key)}
                                        onShowInfo={handleShowStopInfo}
                                        />
                                    </TableCell>
                                    <TableCell className="py-4 px-4 text-right">
                                        {pendingEdits[routeItem.key] ? (
                                            <Badge variant="secondary" className="bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100">
                                                {pendingEdits[routeItem.key]!.filter(s => (s as any)._wasMoved).length} alteraç{pendingEdits[routeItem.key]!.filter(s => (s as any)._wasMoved).length === 1 ? 'ão' : 'ões'} pendente{pendingEdits[routeItem.key]!.filter(s => (s as any)._wasMoved).length === 1 ? '' : 's'}
                                            </Badge>
                                        ) : (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => handleOptimizeSingleRoute(routeItem.key)}
                                                disabled={true}
                                                className="bg-primary/10 text-primary hover:bg-primary/20 font-medium opacity-50 cursor-not-allowed"
                                            >
                                                {isOptimizing[routeItem.key] ? (
                                                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                                ) : (
                                                    <Wand2 className="mr-2 h-4 w-4" />
                                                )}
                                                Otimizar
                                            </Button>
                                        )}
                                    </TableCell>
                                </TableRow>
                            ))}

                            </TableBody>
                        </Table>
                     ) : (
                        <div className="flex h-48 items-center justify-center text-muted-foreground">
                            Nenhuma rota pendente para organizar.
                        </div>
                     )
                  )}
                </div>

                {/* Additional Routes Section */}
                {additionalRoutes.length > 0 && (
                  <div className="bg-white dark:bg-slate-900 rounded-lg shadow-sm overflow-hidden mt-6">
                    <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
                      <div className="flex items-center gap-2">
                        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Outras Rotas do Período</h2>
                        <Badge variant="secondary" className="bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold px-2 py-1">
                          {additionalRoutes.length}
                        </Badge>
                      </div>
                    </div>
                    <Table>
                      <TableHeader>
                        <TableRow className="border-b border-slate-200 dark:border-slate-800 hover:bg-transparent">
                          <TableHead className='w-12 py-3 px-4'></TableHead>
                          <TableHead className="py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400">Rota</TableHead>
                          <TableHead className="py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400">Paradas</TableHead>
                          <TableHead className="py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400">Distância</TableHead>
                          <TableHead className="py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400">Tempo</TableHead>
                          <TableHead className="py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400">Frete R$</TableHead>
                          <TableHead style={{ width: `${timelineWidth}%` }} className='py-3 px-4 text-sm font-semibold text-slate-600 dark:text-slate-400 relative'>
                            <div className="flex items-center justify-between">
                              <div
                                className="absolute left-0 top-0 bottom-0 w-1 bg-border hover:bg-primary hover:w-1.5 transition-all cursor-ew-resize flex items-center justify-center group z-10"
                                onMouseDown={handleTimelineResizeStart}
                              >
                                <div className="absolute inset-y-0 -left-2 -right-2" />
                                <div className="opacity-0 group-hover:opacity-100 transition-opacity">
                                  <svg width="8" height="24" viewBox="0 0 8 24" fill="none" className="text-muted-foreground">
                                    <path d="M2 3v18M6 3v18" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                                  </svg>
                                </div>
                              </div>
                              <span>Linha do Tempo</span>
                            </div>
                          </TableHead>
                          <TableHead className='w-32 py-3 px-4 text-right text-sm font-semibold text-slate-600 dark:text-slate-400'>Ações</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {additionalRoutes.map((route, idx) => (
                          <TableRow key={`additional-${idx}`} className="border-b border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <TableCell className="py-4 px-4 align-middle">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                onClick={() => toggleAdditionalRoute(idx)}
                              >
                                {routeVisibility[`additional-${idx}`] ? (
                                  <Eye className="h-4 w-4" />
                                ) : (
                                  <EyeOff className="h-4 w-4" />
                                )}
                              </Button>
                            </TableCell>
                            <TableCell className="py-4 px-4 font-medium text-slate-900 dark:text-slate-100">
                              <div className="flex items-center gap-2">
                                <List className="h-4 w-4 text-slate-500 dark:text-slate-400" />
                                <span>Rota {idx + 2}</span>
                              </div>
                            </TableCell>
                            <TableCell className="py-4 px-4 text-slate-700 dark:text-slate-300">{route.stops.length}</TableCell>
                            <TableCell className="py-4 px-4 text-slate-700 dark:text-slate-300">{formatDistance(route.distanceMeters)} km</TableCell>
                            <TableCell className="py-4 px-4 text-slate-700 dark:text-slate-300">{formatDuration(route.duration)}</TableCell>
                            <TableCell className="py-4 px-4 text-slate-700 dark:text-slate-300">{calculateFreightCost(route.distanceMeters)}</TableCell>
                            <TableCell className="py-4 px-4">
                              <RouteTimeline
                                routeKey={`additional-${idx}` as any}
                                stops={route.stops}
                                color={route.color}
                                dragDelay={DRAG_DELAY}
                                onStopClick={(stop) => {
                                  const id = String(stop.id ?? stop.placeId ?? "");
                                  if (id) mapApiRef.current?.openStopInfo(id);
                                }}
                              />
                            </TableCell>
                            <TableCell className="py-4 px-4 text-right">
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled
                                className="border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/50"
                              >
                                <Wand2 className="mr-2 h-4 w-4" />
                                Otimizar
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
            </TabsContent>

            <TabsContent value="assign" className="m-0">
               <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {routesForTable.length > 0 ? routesForTable.map(routeItem => (
                  <Card key={routeItem.key}>
                    <CardHeader>
                      <CardTitle>{routeItem.name}</CardTitle>
                      <CardDescription>Atribua um motorista para esta rota.</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <Select 
                        value={assignedDrivers[routeItem.key] || ''}
                        onValueChange={(driverId) => handleAssignDriver(routeItem.key, driverId)}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder="Escolha um motorista disponível..." />
                        </SelectTrigger>
                        <SelectContent>
                          {availableDrivers.map((driver) => (
                              <SelectItem key={driver.id} value={driver.id}>
                                <div className="flex items-center gap-3">
                                  <Avatar className='h-6 w-6'>
                                    <AvatarImage src={driver.avatarUrl} alt={driver.name} />
                                    <AvatarFallback>{driver.name.charAt(0)}</AvatarFallback>
                                  </Avatar>
                                  <span>{driver.name}</span>
                                  <span className="ml-auto text-xs text-muted-foreground">
                                    {driver.vehicle.type}
                                  </span>
                                </div>
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                       <p className="mt-2 text-xs text-muted-foreground">
                        Todos os motoristas cadastrados são mostrados.
                      </p>
                    </CardContent>
                  </Card>
                )) : (
                     <div className="lg:col-span-2 flex h-48 items-center justify-center text-muted-foreground">
                        Nenhuma rota pendente para atribuir.
                    </div>
                )}
              </div>
            </TabsContent>

            <TabsContent value="review" className="m-0">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {routesForTable.length > 0 ? routesForTable.map(routeItem => {
                        const driver = availableDrivers.find(d => d.id === assignedDrivers[routeItem.key]);
                        const isSavingRoute = isSaving[routeItem.key];

                        return (
                            <Card key={routeItem.key}>
                                <CardHeader>
                                    <CardTitle>{routeItem.name}</CardTitle>
                                    <CardDescription>
                                        {routeItem.data.stops.length} paradas • {formatDistance(routeItem.data.distanceMeters)} km • {formatDuration(routeItem.data.duration)}
                                    </CardDescription>
                                </CardHeader>
                                <CardContent className="space-y-4">
                                    <div className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-700 p-3 bg-slate-50 dark:bg-slate-800/50">
                                        <span className="text-sm font-medium text-slate-600 dark:text-slate-400">Motorista</span>
                                        {driver ? (
                                            <div className="flex items-center gap-2">
                                                <Avatar className="h-6 w-6">
                                                    <AvatarImage src={driver.avatarUrl} alt={driver.name} />
                                                    <AvatarFallback>{driver.name.charAt(0)}</AvatarFallback>
                                                </Avatar>
                                                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{driver.name}</span>
                                            </div>
                                        ) : (
                                            <span className="text-sm font-medium text-destructive">Não Atribuído</span>
                                        )}
                                    </div>
                                    <div className="text-xs text-slate-600 dark:text-slate-400">
                                        Data do Início: {routeData.routeDate ? format(new Date(routeData.routeDate), 'dd/MM/yyyy', { locale: ptBR }) : '--'} às {routeData.routeTime}
                                    </div>
                                </CardContent>
                                <CardFooter className="flex gap-2">
                                     {routeData?.isExistingRoute ? (
                                        <Button
                                            className="w-full"
                                            onClick={() => handleUpdateExistingRoute(routeItem.key)}
                                            disabled={isSavingRoute}
                                        >
                                            {isSavingRoute ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}
                                            {isSavingRoute ? 'Salvando...' : 'Salvar Alterações'}
                                        </Button>
                                     ) : (
                                        <Button
                                            className="w-full"
                                            onClick={() => handleDispatchRoute(routeItem.key)}
                                            disabled={isSavingRoute || !driver}
                                        >
                                            {isSavingRoute ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Truck className="mr-2 h-4 w-4" />}
                                            {isSavingRoute ? 'Despachando...' : 'Despachar Rota'}
                                        </Button>
                                     )}
                                </CardFooter>
                            </Card>
                        )
                    }) : (
                        <div className="lg:col-span-2 flex h-48 items-center justify-center text-muted-foreground">
                            Nenhuma rota pendente para revisar.
                        </div>
                    )}
                </div>
            </TabsContent>
          </div>
          <DragOverlay
            dropAnimation={{
              sideEffects: defaultDropAnimationSideEffects({
                styles: {
                  active: {
                    opacity: '0.5',
                  },
                },
              }),
            }}
          >
            {activeId && activeStop && activeIndex !== null ? (
              <div
                className={`flex h-6 w-6 cursor-grabbing items-center justify-center rounded-md border text-xs font-semibold shadow-lg ${
                  activeStop.isManuallyAdded
                    ? 'border-green-300 bg-green-100 text-green-700'
                    : (activeStop as any)._wasMoved
                    ? 'border-amber-400 bg-amber-100 text-amber-900'
                    : 'border-gray-300 bg-gray-100 text-gray-700'
                }`}
              >
                {((activeStop as any)._originalIndex ?? activeIndex) + 1}
              </div>
            ) : null}
          </DragOverlay>
        </Tabs>
        </DndContext>
        </div>
      </ResizableDivider>
    </div>
    <Dialog open={isAddServiceDialogOpen} onOpenChange={setIsAddServiceDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Adicionar Novo Serviço</DialogTitle>
            <DialogDescription>
              Preencha os detalhes do serviço. O endereço será validado.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4 max-h-[70vh] overflow-y-auto pr-6">
            <div className="space-y-2">
                <Label htmlFor="route-selection">Adicionar à Rota</Label>
                <Select value={selectedRouteForNewService} onValueChange={(value: 'A' | 'B' | 'unassigned') => setSelectedRouteForNewService(value)}>
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione uma rota..." />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unassigned">Não alocado (adicionar depois)</SelectItem>
                    {routeA && <SelectItem value="A">{routeNames.A}</SelectItem>}
                    {routeB && <SelectItem value="B">{routeNames.B}</SelectItem>}
                  </SelectContent>
                </Select>
            </div>
            <Separator />
            <div className="space-y-2">
                <Label htmlFor="customerName">Nome do Cliente</Label>
                <Input id="customerName" value={manualService.customerName} onChange={handleManualServiceChange} placeholder="Nome do Cliente" />
            </div>
            <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label htmlFor="phone">Telefone</Label>
                    <Input id="phone" value={manualService.phone} onChange={handleManualServiceChange} placeholder="(00) 90000-0000" />
                </div>
                <div className="space-y-2">
                    <Label htmlFor="cep">CEP</Label>
                    <div className="flex gap-2">
                      <Input id="cep" value={manualService.cep} onChange={handleManualServiceChange} placeholder="00000-000" />
                      <Button type="button" variant="outline" size="icon" onClick={handleSearchCepForManual} disabled={!manualService.cep || manualService.cep.replace(/\D/g, '').length !== 8}>
                        <Search className="h-4 w-4" />
                      </Button>
                    </div>
                </div>
            </div>
             <div className="space-y-2">
                <Label htmlFor="locationLink">Link Localização (Google Maps)</Label>
                <Input id="locationLink" value={manualService.locationLink} onChange={handleManualServiceChange} placeholder="Cole o link do Google Maps aqui" />
            </div>
            <Separator className="my-4" />
            <div className="space-y-2">
                <Label htmlFor="rua">Rua</Label>
                <Input id="rua" value={manualService.rua} onChange={handleManualServiceChange} placeholder="Avenida, Rua, etc." />
            </div>
            <div className="grid grid-cols-3 gap-4">
                <div className="col-span-1 space-y-2">
                    <Label htmlFor="numero">Número</Label>
                    <Input id="numero" value={manualService.numero} onChange={handleManualServiceChange} placeholder="123" />
                </div>
                <div className="col-span-2 space-y-2">
                    <Label htmlFor="complemento">Complemento</Label>
                    <Input id="complemento" value={manualService.complemento} onChange={handleManualServiceChange} placeholder="Apto, Bloco, etc." />
                </div>
            </div>
             <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label htmlFor="bairro">Bairro</Label>
                    <Input id="bairro" value={manualService.bairro} onChange={handleManualServiceChange} placeholder="Setor, Bairro" />
                </div>
                <div className="space-y-2">
                    <Label htmlFor="cidade">Cidade</Label>
                    <Input id="cidade" value={manualService.cidade} onChange={handleManualServiceChange} placeholder="Goiânia" />
                </div>
            </div>
            <div className="space-y-2">
                <Label htmlFor="notes">Observações</Label>
                <Textarea id="notes" value={manualService.notes} onChange={handleManualServiceChange} placeholder="Detalhes sobre a entrega, ponto de referência..." />
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancelar</Button>
            </DialogClose>
            <Button onClick={handleAddService}>Salvar Serviço</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Stop Info Dialog */}
      <Dialog open={isStopInfoDialogOpen} onOpenChange={setIsStopInfoDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Detalhes da Parada</DialogTitle>
            <DialogDescription>
              Informações completas do serviço
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid grid-cols-[100px_1fr] items-center gap-4">
              <span className="text-sm font-medium text-muted-foreground">Cliente</span>
              <span className="text-sm">{selectedStopInfo?.customerName || '-'}</span>
            </div>
            <div className="grid grid-cols-[100px_1fr] items-center gap-4">
              <span className="text-sm font-medium text-muted-foreground">Pedido</span>
              <span className="text-sm">{selectedStopInfo?.orderNumber || '-'}</span>
            </div>
            <div className="grid grid-cols-[100px_1fr] items-center gap-4">
              <span className="text-sm font-medium text-muted-foreground">Telefone</span>
              <span className="text-sm">{selectedStopInfo?.phone || '-'}</span>
            </div>
            <div className="grid grid-cols-[100px_1fr] items-center gap-4">
              <span className="text-sm font-medium text-muted-foreground">Janela</span>
              <span className="text-sm">
                {selectedStopInfo?.timeWindowStart && selectedStopInfo?.timeWindowEnd
                  ? `${selectedStopInfo.timeWindowStart} - ${selectedStopInfo.timeWindowEnd}`
                  : '-'}
              </span>
            </div>
            <Separator />
            <div className="grid grid-cols-[100px_1fr] items-start gap-4">
              <span className="text-sm font-medium text-muted-foreground">Endereço</span>
              <p className="text-sm">{selectedStopInfo?.address || '-'}</p>
            </div>
            <div className="grid grid-cols-[100px_1fr] items-start gap-4">
              <span className="text-sm font-medium text-muted-foreground">Complemento</span>
              <p className="text-sm">{selectedStopInfo?.complemento || '-'}</p>
            </div>
            <Separator />
            <div className="grid grid-cols-[100px_1fr] items-start gap-4">
              <span className="text-sm font-medium text-muted-foreground">Observações</span>
              <p className="text-sm italic">{selectedStopInfo?.notes || '-'}</p>
            </div>
            {selectedStopInfo?.driverNotes && (
              <div className="grid grid-cols-[100px_1fr] items-start gap-4">
                <span className="text-sm font-medium text-muted-foreground">Obs. do entregador</span>
                <p className="text-sm italic whitespace-pre-wrap">{selectedStopInfo.driverNotes}</p>
              </div>
            )}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Fechar</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Stop Dialog */}
      <Dialog open={isEditStopDialogOpen} onOpenChange={(open) => {
        if (!open) {
          setStopToEdit(null);
          setEditService({
            customerName: '',
            phone: '',
            orderNumber: '',
            timeWindowStart: '',
            timeWindowEnd: '',
            locationLink: '',
            cep: '',
            rua: '',
            numero: '',
            complemento: '',
            bairro: '',
            cidade: '',
            notes: '',
            lat: null,
            lng: null,
          });
        }
        setIsEditStopDialogOpen(open);
      }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Editar Serviço</DialogTitle>
            <DialogDescription>
              Atualize os detalhes do serviço. O endereço será validado.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4 max-h-[70vh] overflow-y-auto pr-6">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                  <Label htmlFor="customerName">Nome do Cliente</Label>
                  <Input id="customerName" value={editService.customerName} onChange={handleEditServiceChange} placeholder="Nome do Cliente" />
              </div>
              <div className="space-y-2">
                  <Label htmlFor="orderNumber">Nº Pedido</Label>
                  <Input id="orderNumber" value={editService.orderNumber} onChange={handleEditServiceChange} placeholder="Ex: 12345" />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label htmlFor="phone">Telefone</Label>
                    <Input id="phone" value={editService.phone} onChange={handleEditServiceChange} placeholder="(00) 90000-0000" />
                </div>
                <div className="space-y-2">
                    <Label htmlFor="cep">CEP</Label>
                    <div className="flex gap-2">
                      <Input id="cep" value={editService.cep} onChange={handleEditServiceChange} placeholder="00000-000" />
                      <Button type="button" variant="outline" size="icon" onClick={handleSearchCepForEdit} disabled={!editService.cep || editService.cep.replace(/\D/g, '').length !== 8}>
                        <Search className="h-4 w-4" />
                      </Button>
                    </div>
                </div>
            </div>
            <div className="space-y-2">
                <Label htmlFor="locationLink">Link Localização (Google Maps)</Label>
                <Input id="locationLink" value={editService.locationLink} onChange={handleEditServiceChange} placeholder="Cole o link do Google Maps aqui" />
            </div>

            {/* Mapa para ajuste fino da localização */}
            {showEditMap && editService.lat && editService.lng && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Ajustar Localização no Mapa</Label>
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      variant={editMapType === 'roadmap' ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => setEditMapType('roadmap')}
                      className="h-7 px-2 text-xs"
                    >
                      Mapa
                    </Button>
                    <Button
                      type="button"
                      variant={editMapType === 'hybrid' ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => setEditMapType('hybrid')}
                      className="h-7 px-2 text-xs"
                    >
                      Satélite
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">Arraste o marcador para ajustar a posição exata</p>
                <div className="w-full h-[300px] rounded-md overflow-hidden border">
                  {!isMapLoaded ? (
                    <div className="w-full h-full flex items-center justify-center bg-muted">
                      <Loader2 className="h-8 w-8 animate-spin" />
                    </div>
                  ) : (
                    <GoogleMap
                      mapContainerStyle={{ width: '100%', height: '100%' }}
                      center={{ lat: editService.lat, lng: editService.lng }}
                      zoom={18}
                      options={{
                        mapTypeId: editMapType,
                        streetViewControl: false,
                        fullscreenControl: false,
                        mapTypeControl: false,
                      }}
                    >
                      <Marker
                        position={{ lat: editService.lat, lng: editService.lng }}
                        draggable={true}
                        onDragEnd={(e) => {
                          if (e.latLng) {
                            setEditService(prev => ({
                              ...prev,
                              lat: e.latLng!.lat(),
                              lng: e.latLng!.lng(),
                            }));
                            toast({
                              title: "Posição atualizada",
                              description: "O marcador foi movido para a nova posição.",
                            });
                          }
                        }}
                      />
                    </GoogleMap>
                  )}
                </div>
                <div className="flex gap-2 items-center">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setShowEditMap(false)}
                  >
                    Ocultar Mapa
                  </Button>
                  <div className="text-xs text-muted-foreground flex items-center">
                    Lat: {editService.lat.toFixed(6)}, Lng: {editService.lng.toFixed(6)}
                  </div>
                </div>
              </div>
            )}

            <Separator className="my-4" />
            <div className="space-y-2">
                <Label htmlFor="rua">Rua</Label>
                <Input id="rua" value={editService.rua} onChange={handleEditServiceChange} placeholder="Avenida, Rua, etc." />
            </div>
            <div className="grid grid-cols-3 gap-4">
                <div className="col-span-1 space-y-2">
                    <Label htmlFor="numero">Número</Label>
                    <Input id="numero" value={editService.numero} onChange={handleEditServiceChange} placeholder="123" />
                </div>
                <div className="col-span-2 space-y-2">
                    <Label htmlFor="complemento">Complemento</Label>
                    <Input id="complemento" value={editService.complemento} onChange={handleEditServiceChange} placeholder="Apto, Bloco, etc." />
                </div>
            </div>
             <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label htmlFor="bairro">Bairro</Label>
                    <Input id="bairro" value={editService.bairro} onChange={handleEditServiceChange} placeholder="Setor, Bairro" />
                </div>
                <div className="space-y-2">
                    <Label htmlFor="cidade">Cidade</Label>
                    <Input id="cidade" value={editService.cidade} onChange={handleEditServiceChange} placeholder="Goiânia" />
                </div>
            </div>
             <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label htmlFor="timeWindowStart">Início da Janela</Label>
                    <Input id="timeWindowStart" type="time" value={editService.timeWindowStart} onChange={handleEditServiceChange} />
                </div>
                <div className="space-y-2">
                    <Label htmlFor="timeWindowEnd">Fim da Janela</Label>
                    <Input id="timeWindowEnd" type="time" value={editService.timeWindowEnd} onChange={handleEditServiceChange} />
                </div>
            </div>
            <div className="space-y-2">
                <Label htmlFor="notes">Observações</Label>
                <Textarea id="notes" value={editService.notes} onChange={handleEditServiceChange} placeholder="Detalhes sobre a entrega, ponto de referência..." />
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancelar</Button>
            </DialogClose>
            <Button onClick={handleSaveEditedService}>Salvar Alterações</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog para escolher tipo de atualização de coordenadas */}
      <Dialog open={showCoordinateUpdateDialog} onOpenChange={setShowCoordinateUpdateDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Atualizar Localização</DialogTitle>
            <DialogDescription>
              Como você deseja atualizar a localização deste ponto?
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 py-4">
            <Button
              onClick={handleUpdateCoordinatesOnly}
              variant="outline"
              className="w-full justify-start text-left h-auto py-2"
            >
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/>
                    <circle cx="12" cy="10" r="3"/>
                  </svg>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-sm">Atualizar apenas o alfinete</div>
                  <div className="text-xs text-muted-foreground">Manter o endereço atual</div>
                </div>
              </div>
            </Button>

            <Button
              onClick={handleUpdateFullAddress}
              variant="outline"
              className="w-full justify-start text-left h-auto py-2"
            >
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/>
                    <circle cx="12" cy="10" r="3"/>
                    <path d="M12 2v8"/>
                  </svg>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-sm">Atualizar endereço completo</div>
                  <div className="text-xs text-muted-foreground">Buscar novo endereço</div>
                </div>
              </div>
            </Button>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => {
              setShowCoordinateUpdateDialog(false);
              setPendingCoordinates(null);
            }}>
              Cancelar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

    