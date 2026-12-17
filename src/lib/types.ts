import type { LucideIcon } from 'lucide-react';
import type { Timestamp } from 'firebase/firestore';
export type { Timestamp } from 'firebase/firestore';

export type NavItem = {
  title: string;
  href: string;
  icon: LucideIcon;
  label?: string;
};

export type DeliveryStatus = 'pending' | 'en_route' | 'arrived' | 'completed' | 'failed';

export type Payment = {
  id: string; // Um ID único para a chave no React
  method: string;
  value: number;
  installments?: number;
  pixType?: 'qrcode' | 'cnpj'; // Tipo de PIX: QR Code ou CNPJ
};


export type PlaceValue = {
  driverRevision?: string;
  id: string;
  address: string;
  placeId: string;
  lat: number;
  lng: number;
  // Campos adicionais da planilha
  customerName?: string;
  phone?: string;
  notes?: string; // Observação do pedido (Lunna ou painel); o entregador não grava aqui.
  driverNotes?: string | null; // Observação que o entregador digitou ao finalizar o ponto.
  orderNumber?: string;
  timeWindowStart?: string;
  timeWindowEnd?: string;
  hasTimePreference?: boolean; // Se o ponto tem preferência de horário de entrega
  addressString?: string;
  addressCity?: string; // Cidade do endereço exibido, independente do município verificado para as coordenadas
  addressState?: string;
  complemento?: string;
  // Campos de endereço estruturado (para melhor visualização no InfoWindow)
  street?: string;        // Rua + número combinados (ex: "Rua A, 123")
  neighborhood?: string;  // Bairro
  city?: string;         // Cidade
  state?: string;        // Estado/UF
  zipCode?: string;      // CEP formatado
  // Campos separados de endereço (padrão brasileiro)
  rua?: string;          // Nome da rua/avenida
  numero?: string;       // Número do endereço
  number?: string;        // Alias do número em importações antigas
  bairro?: string;       // Bairro
  cidade?: string;       // Cidade
  cep?: string;          // CEP
  // Campos de validação de endereço
  originalAddressParts?: Record<string, string>;
  validationIssues?: string[];
  hasValidationIssues?: boolean;
  /** Texto formatado que o Google devolveu. Só para conferência — a tela mostra os campos do cadastro. */
  geocodedAddress?: string;
  addressSeverity?: 'grave' | 'conferir';
  // Campos de rastreamento
  deliveryStatus?: DeliveryStatus;
  arrivedAt?: Timestamp | Date;
  unlinkedAt?: Timestamp | Date | string;
  completedAt?: Timestamp | Date;
  photoUrl?: string;
  signatureUrl?: string;
  failureReason?: string;
  wentToLocation?: boolean; // Se o motorista foi até o local em caso de falha
  attemptPhotoUrl?: string; // URL da foto do local em caso de tentativa de entrega
  payments?: Payment[]; // Substituído paymentMethod e creditCardInstallments
  // Campos de conciliação
  reconciled?: boolean; // Se a entrega foi conciliada/verificada
  reconciledAt?: Timestamp | Date; // Data de conciliação
  reconciledBy?: string; // ID do usuário que conciliou
  reconciledMethod?: 'manual' | 'ai'; // Método de conciliação (manual ou IA)
  aiExtractedValue?: number; // Valor extraído pela IA do comprovante
  // Campos de alteração de rota
  wasModified?: boolean;
  modifiedAt?: Timestamp | Date;
  modificationType?: 'address' | 'sequence' | 'data' | 'removed' | 'added';
  originalSequence?: number;
  isManuallyAdded?: boolean;
  isNewlyAdded?: boolean;
  _movedFromRoute?: string;
  // Sistema de numeração sequencial (INTERNO - não visível na UI)
  pointCode?: string; // Formato: {ROUTE_CODE}-{SEQUENCE} (ex: "RT-0001-001", "LN-0011-A-002")
  // Campos específicos para pedidos Lunna
  lunnaOrderId?: string; // ID interno do pedido gravado ao publicar uma parada planejada.
  expectedValue?: number; // Valor total esperado do pedido (billing.finalValue)
  items?: LunnaOrderItem[]; // Lista de produtos do pedido
  deliveredItemIds?: string[]; // IDs dos itens efetivamente entregues
  hasExchangeItems?: boolean; // Se tem itens de troca
  operationType?: 'venda' | 'troca' | 'misto'; // Tipo da operação
  lunnaClientCode?: string; // Código do cliente no Lunna
  // Rastreamento de movimentação entre rotas
  previousRouteId?: string;        // ID da rota anterior
  previousRouteCode?: string;      // Código da rota anterior (ex: "LN-0011-A")
  movedFromPointCode?: string;     // Código do ponto na rota anterior
  movedAt?: Timestamp | Date;      // Quando foi movida
  movedBy?: string;                // UID do usuário que moveu
  movedByName?: string;            // Nome do usuário
  moveReason?: string;             // Motivo (opcional)
};

export type DriverLocation = {
  lat: number;
  lng: number;
  accuracy: number;
  heading?: number | null;
  speed?: number | null;
  timestamp: Timestamp | Date;
};

export type DriverLocationWithInfo = DriverLocation & {
  driverName: string;
  driverId: string;
  deviceInfo?: DeviceInfo;
};

export type RouteChangeNotification = {
  id: string;
  routeId: string;
  driverId: string;
  changes: Array<{
    stopId: string;
    stopKey?: string;
    stopIndex: number;
    changeType: 'address' | 'sequence' | 'data' | 'removed' | 'added';
    oldValue?: any;
    newValue?: any;
  }>;
  createdAt: Timestamp | Date;
  acknowledgedAt?: Timestamp | Date;
  acknowledged: boolean;
};

export type RouteInfo = {
  code?: string; // Código sequencial único (ex: RT-0001 ou LN-0011-A)
  name?: string; // Nome da rota (ex: "Entregas da Manhã")
  stops: PlaceValue[];
  encodedPolyline: string;
  distanceMeters: number;
  duration: string;
  color?: string; // Optional color for rendering
  visible?: boolean;
  status?: 'draft' | 'dispatched' | 'in_progress' | 'completed' | 'completed_auto';
  // Rastreamento em tempo real
  currentLocation?: DriverLocation;
  currentStopIndex?: number;
  startedAt?: Timestamp | Date;
  completedAt?: Timestamp | Date;
  actualPath?: Array<{ lat: number; lng: number; timestamp: Timestamp | Date }>;
  // Sistema de notificação de alterações
  pendingChanges?: boolean;
  lastModifiedAt?: Timestamp | Date;
  lastModifiedBy?: string;
  // Integração com sistema Lunna
  source?: 'rota-exata' | 'lunna'; // Origem da rota
  lunnaOrderIds?: string[]; // Array de números de pedidos do Lunna (ex: ['P0001', 'P0002'])
  // Vínculo com Serviço Luna (apenas para rotas com source: 'lunna')
  serviceId?: string; // ID do LunnaService pai
  serviceCode?: string; // Código do serviço (LN-XXXX) para referência rápida
  // Reabertura de rota finalizada (callable reopenRoute)
  reopenedAt?: Timestamp | Date;
  reopenedBy?: string;
  reopenReason?: string;
  reopenCount?: number;
};

export type OrderStatus =
  | 'created'
  | 'assigned'
  | 'picked_up'
  | 'in_route'
  | 'delivered'
  | 'failed_attempt'
  | 'canceled';

export type Order = {
  id: string; // Document id
  code: string;
  status: OrderStatus;
  pickup: Partial<PlaceValue>;
  destination: Partial<PlaceValue>;
  distanceMeters: number;
  duration: string; // "1234s"
  encodedPolyline: string;
  price: {
    base: number;
    perKm: number;
    total: number;
  };
  createdAt: Date | Timestamp;
  notes?: string;
  assignedTo?: string;
  customer?: {
    name: string;
    address: string;
  }
};

export type DriverStatus = 'offline' | 'available' | 'busy' | 'online';

export type DeviceInfo = {
  // Informacoes do dispositivo
  userAgent?: string;
  platform?: string;
  deviceModel?: string;
  osName?: string;
  osVersion?: string;
  browserName?: string;
  browserVersion?: string;
  screenWidth?: number;
  screenHeight?: number;
  devicePixelRatio?: number;
  language?: string;
  // Status de rede
  connectionType?: string;
  connectionEffectiveType?: string;
  downlink?: number | null;
  rtt?: number | null;
  saveData?: boolean;
  online?: boolean;
  // Status da bateria
  batteryLevel?: number | null;
  batteryCharging?: boolean | null;
  // Timestamp
  lastUpdated?: Timestamp | Date;
};

export type Driver = {
  id: string;
  name: string;
  email: string;
  phone: string;
  status: DriverStatus;
  rawStatus?: DriverStatus;
  vehicle: {
    type: string;
    plate: string;
  };
  lastSeenAt: Date;
  totalDeliveries: number;
  rating: number;
  avatarUrl: string;
  deviceInfo?: DeviceInfo;
  pendingAssignmentsCount?: number;
  pendingServicesCount?: number;
  pendingStandaloneRoutesCount?: number;
  pendingRoutesCount?: number;
  pendingServiceCodes?: string[];
  pendingStandaloneRouteCodes?: string[];
};

export type User = {
  uid: string;
  email: string;
  role: 'admin' | 'vendedor' | 'driver' | string; // string for flexibility
  createdAt: Date | Timestamp;
  displayName?: string;
  photoURL?: string;
};


export type ActivityEvent = {
  id: string;
  type: 'status_change' | 'note' | 'assignment';
  timestamp: Date;
  actor: {
    name: string;
    role: 'admin' | 'driver';
  };
  details: string;
};

// Campos adicionais de rota para reenvio
export type RouteResendInfo = {
  resentAt?: import('firebase/firestore').Timestamp | Date;
  resentBy?: string;
};

// ============================================
// TIPOS PARA INTEGRAÇÃO COM SISTEMA LUNNA
// ============================================

// Item do pedido Lunna (usado no checklist do motorista)
export type LunnaOrderItem = {
  id: string; // ID único para identificação
  code: string; // Código do produto
  description: string; // Descrição do produto
  quantity: number; // Quantidade
  subtotal: number; // Valor subtotal
  tipo: 'Venda' | 'Troca'; // Tipo da operação
};

export type LunnaOrder = {
  id: string; // ID do documento no Firestore
  number: string; // Número do pedido (P0001, P0002, etc.)
  client: {
    id: string;
    name: string;
  };
  createdAt: Timestamp | Date;
  createdBy: string;
  updatedAt?: Timestamp | Date;
  items: Array<{
    code: string;
    description: string;
    quantity: number;
    unitPrice: number;
    subtotal: number;
    tipo: 'Venda' | 'Troca';
    productId?: string;
  }>;
  billing: {
    finalValue: number;
  };
  shipping?: {
    deliveryDate?: Timestamp | Date;
    deliveryTimeStart?: string; // Horário início da janela de entrega (ex: "08:00")
    deliveryTimeEnd?: string;   // Horário fim da janela de entrega (ex: "12:00")
    deliveryPeriod?: 'Matutino' | 'Vespertino' | 'Integral'; // Período de entrega
  };
  complement?: {
    notes?: string;
  };
  logisticsStatus?: 'pendente' | 'em_rota' | 'entregue' | 'falha';
  // Referência ao Serviço Luna (novo modelo)
  rotaExataServiceId?: string; // ID do serviço no Rota Exata
  rotaExataServiceCode?: string; // Código do serviço (LN-0011)
  // Referência à Rota específica dentro do Serviço
  rotaExataRouteId?: string; // ID da rota no Rota Exata
  rotaExataRouteCode?: string; // Código da rota (LN-0011-A)
};

// ============================================
// TIPOS PARA SERVIÇOS LUNA (AGRUPAMENTO DE ROTAS)
// ============================================

export type LunnaServiceStatus = 'organizing' | 'dispatched' | 'in_progress' | 'completed' | 'partial';

export type LunnaService = {
  id: string; // ID do documento Firestore
  code: string; // Código único (LN-XXXX)
  name: string; // Nome do serviço (ex: "Serviço LN-0011")
  source: 'lunna'; // Sempre 'lunna' para Serviços
  status: LunnaServiceStatus;

  // Dados originais do Luna
  lunnaOrderIds: string[]; // IDs dos pedidos Luna ['P0001', 'P0002', ...]
  allStops: PlaceValue[]; // TODOS os stops do serviço (antes de dividir em rotas)
  origin: PlaceValue; // Origem padrão do sistema

  // Referências às rotas
  routeIds: string[]; // IDs das rotas pertencentes a este serviço

  // Timestamps
  plannedDate: Timestamp | Date;
  createdAt: Timestamp | Date;
  createdBy: string;
  updatedAt?: Timestamp | Date;
  completedAt?: Timestamp | Date;

  // Estatísticas (desnormalizadas para acesso rápido)
  stats: {
    totalRoutes: number;
    completedRoutes: number;
    totalDeliveries: number;
    completedDeliveries: number;
    failedDeliveries: number;
  };
};

export type LunnaClient = {
  codigo: string;
  nome: string;
  tipo: 'cpf' | 'cnpj';
  telefone: string;
  email: string;
  cpf?: string;
  cnpj?: string;
  dataNascimento?: string;
  inscricaoEstadual?: string;
  razaoSocial?: string;
  rua: string;
  numero: string;
  complemento?: string;
  bairro: string;
  cidade: string;
  cep: string;
};

// ============================================
// TIPOS PARA SISTEMA FINANCEIRO
// ============================================

export type PaymentStatus = 'pending' | 'approved' | 'paid' | 'cancelled';

export type PaymentMethod = 'pix' | 'bank_transfer' | 'cash' | 'other';

export type PaymentBreakdown = {
  basePay: number;
  distanceEarnings: number;
  deliveryBonuses: number;
  failedAttemptBonuses: number;
  timeBonusMultiplier: number;
  timeBonusAmount: number;
  stopTierBonus: number;
  lunnaBonus: number;
  subtotal: number;
};

export type RouteStats = {
  distanceKm: number;
  totalStops: number;
  successfulDeliveries: number;
  failedDeliveries: number;
  failedWithAttempt: number;
  lunnaOrderCount: number;
  duration: string;
};

export type StopTier = {
  minStops: number;
  maxStops: number;
  bonus: number;
};

export type CityInfo = {
  name: string;
  placeId: string;
  fullName: string; // Nome completo com estado (ex: "Goiânia, GO")
};

export type PricingZone = {
  id: string;
  name: string;
  price: number;
  description?: string;
  cities?: CityInfo[]; // Lista de cidades validadas pelo Google Maps
  maxDistanceKm?: number; // Distância máxima da empresa (opcional)
  excludeLocations?: string[]; // Locais excluídos (ex: ["hospitais", "clínicas"])
};

export type TimeBonusConfig = {
  enabled: boolean;
  multiplier: number;
};

export type EarningsRules = {
  id: string;
  version: number;

  // Modo de precificação
  pricingMode: 'zone' | 'distance' | 'hybrid'; // zona, distância ou híbrido

  // Zonas de precificação (para modo 'zone' ou 'hybrid')
  pricingZones?: PricingZone[];

  // Compensação base (para modo 'distance' ou 'hybrid')
  basePayPerRoute: number;
  pricePerKm: number;

  // Bônus por entrega
  bonusPerDelivery: number;
  bonusPerFailedAttempt: number;

  // Multiplicadores de horário
  bonuses: {
    earlyMorning: TimeBonusConfig;  // 6h-8h
    lateNight: TimeBonusConfig;     // 20h-23h
    weekend: TimeBonusConfig;       // Sábado/Domingo
  };

  // Faixas de volume de entregas
  stopTiers: StopTier[];

  // Bônus especiais
  lunnaOrderBonus: number;

  // Status e metadados
  active: boolean;
  notes: string;
  createdAt: Timestamp | Date;
  updatedAt: Timestamp | Date;
  updatedBy: string;
};

export type DriverPayment = {
  id: string;

  // Referências
  routeId: string;
  routeCode: string;
  driverId: string;
  driverName: string;

  // Datas
  routeCompletedAt: Timestamp | Date;
  routePlannedDate: Timestamp | Date;
  routeCreatedAt?: Timestamp | Date; // Data de criação da rota
  calculatedAt: Timestamp | Date;
  paidAt?: Timestamp | Date;

  // Detalhamento de ganhos
  breakdown: PaymentBreakdown;

  // Estatísticas da rota (desnormalizado)
  routeStats: RouteStats;

  // Total de ganhos
  totalEarnings: number;

  // Status do pagamento
  status: PaymentStatus;
  paymentMethod?: PaymentMethod;
  paymentReference?: string;

  // Versão das regras usada (para auditoria)
  rulesVersion: number;

  // Notas e auditoria
  notes?: string;
  approvedBy?: string;
  approvedAt?: Timestamp | Date;
  paidBy?: string;
  cancelledBy?: string;
  cancelledAt?: Timestamp | Date;
  cancellationReason?: string;

  // Edição manual
  manuallyEdited?: boolean;
  manualEditBy?: string;
  manualEditAt?: Timestamp | Date;

  createdAt: Timestamp | Date;
  updatedAt: Timestamp | Date;
};

// ============================================
// TIPOS PARA SISTEMA DE ATIVIDADES (EXPANDIDO)
// ============================================

// Categorias de eventos
export type ActivityCategory =
  | 'LIFECYCLE'      // Criação, exclusão
  | 'MODIFICATION'   // Edições de dados
  | 'WORKFLOW'       // Transições de estado
  | 'LOGISTICS'      // Entregas, rotas, despachos
  | 'FINANCIAL'      // Pagamentos, conciliações
  | 'INVENTORY'      // Estoque (futuro)
  | 'INTEGRATION'    // Sincronizações externas (Lunna)
  | 'SYSTEM';        // Eventos automáticos do sistema

// Origem do evento
export type EventOrigin =
  | 'web_admin'        // Interface web administrativa
  | 'mobile_driver'    // App do motorista
  | 'system_auto'      // Sistema automático
  | 'ai_process'       // Processo de IA
  | 'api_integration'  // Integração externa (Lunna)
  | 'manual_import';   // Importação manual

// Tipos de entidade expandidos
export type EntityType =
  | 'service'
  | 'route'
  | 'point'
  | 'driver'
  | 'payment'
  | 'stock'
  | 'customer'
  | 'order'
  | 'integration';

// Todos os tipos de evento (existentes + novos)
export type ActivityEventType =
  // === EXISTENTES (18 eventos) ===
  | 'service_created'
  | 'route_created'
  | 'point_created'
  | 'point_moved_to_route'
  | 'point_reordered'
  | 'point_removed_from_route'
  | 'point_added_to_route'
  | 'service_updated'
  | 'route_updated'
  | 'point_data_updated'
  | 'point_delivery_started'
  | 'point_arrived'
  | 'point_completed'
  | 'point_failed'
  | 'route_dispatched'
  | 'driver_assigned'
  | 'driver_unassigned'
  | 'route_auto_completed'
  | 'route_resent'
  | 'route_reopened'
  | 'driver_assist_started'
  | 'driver_assist_ended'
  | 'route_started'
  | 'route_changes_acknowledged'
  | 'route_completed'
  // === NOVOS - FINANCEIRO (5) ===
  | 'payment_approved'
  | 'payment_marked_as_paid'
  | 'payment_cancelled'
  | 'payment_batch_approved'
  | 'bank_reconciliation'
  // === NOVOS - ESTOQUE (5) ===
  | 'stock_entry'
  | 'stock_exit'
  | 'stock_adjustment'
  | 'stock_reservation'
  | 'stock_release'
  // === NOVOS - EDIÇÕES (3) ===
  | 'customer_data_updated'
  | 'order_data_updated'
  | 'price_changed'
  // === NOVOS - INTEGRAÇÕES (2) ===
  | 'lunna_order_synced'
  | 'lunna_status_updated';

// Estrutura de mudança (before/after)
export type ActivityChange = {
  field: string;
  oldValue: any;
  newValue: any;
  fieldLabel?: string;
};

// Documento completo de log de atividade
export type ActivityLogEntry = {
  timestamp: Timestamp;
  eventType: ActivityEventType;
  category?: ActivityCategory;
  userId: string;
  actorProvenance?: 'rota-native'|'source-reported';
  userName?: string;
  userRole?: string;
  origin?: EventOrigin;
  ipAddress?: string;
  entityType: EntityType;
  entityId: string;
  entityCode?: string;

  // Referências existentes
  serviceId?: string;
  serviceCode?: string;
  routeId?: string;
  routeCode?: string;
  pointId?: string;
  pointCode?: string;

  // Novas referências
  paymentId?: string;
  stockItemId?: string;
  customerId?: string;
  orderId?: string;
  orderNumber?: string;

  action: string;
  changes?: ActivityChange[];
  metadata?: Record<string, any>;

  // Novos flags
  isSystemGenerated?: boolean;
  sessionId?: string;
};

// Tipo de retorno padronizado para logging
export type LogActivityResult = {
  success: boolean;
  id?: string;
  error?: string;
};
