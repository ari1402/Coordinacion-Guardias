// Modelo de dominio para la coordinación de guardias de R1.
// Los documentos de Firestore siguen exactamente estas formas (ver
// firestore.rules para quién puede leer/escribir cada colección).
// Todas las fechas de auditoría (createdAt, etc.) son strings ISO.

export type Role = 'resident' | 'admin';

export interface Resident {
  id: string; // = uid de Firebase Auth
  name: string; // "Ana Pérez"
  shortName: string; // "Pérez"
  email: string;
  role: Role;
  active: boolean;
  /** "MM-DD". No se asigna guardia ese día ni el anterior. */
  birthday?: string;
  /** Última vez que abrió la app (se actualiza como mucho una vez por día). */
  lastSeenAt?: string;
  /** Cuándo cambió la contraseña temporal por la suya. Sin esto, la app le pide cambiarla al entrar. */
  passwordChangedAt?: string;
  /** Recibe el push del día 10 ("toca generar las guardias") y los avisos de prueba. */
  avisoGenerar?: boolean;
}

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = lunes ... 6 = domingo

export const WEEKDAY_LABELS: Record<Weekday, string> = {
  0: 'Lunes',
  1: 'Martes',
  2: 'Miércoles',
  3: 'Jueves',
  4: 'Viernes',
  5: 'Sábado',
  6: 'Domingo',
};

export const WEEKDAY_SHORT: Record<Weekday, string> = {
  0: 'Lun',
  1: 'Mar',
  2: 'Mié',
  3: 'Jue',
  4: 'Vie',
  5: 'Sáb',
  6: 'Dom',
};

export const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

export type WeekdayRequirements = Record<WeekdayKey, number>;

/** Reglas internas del mes que usa el generador. */
export interface MonthRules {
  /** Distancia (días) que se considera prohibida: gap <= minGapHard. */
  minGapHard: number;
  /** Distancia a partir de la cual se considera ideal. */
  minGapIdeal: number;
  /** Tope de guardias por persona en el mes (0 = sin tope). */
  maxPerPerson: number;
  /** Evitar que alguien repita el mismo día de la semana en el mes. */
  avoidSameWeekday: boolean;
  /** Evitar sábado + preferiado (o dos de esa categoría) a la misma persona en el mes. */
  avoidDoubleSatPref: boolean;
  /** Quien tenga un sábado en el mes, que tenga también un jueves feliz (o finde XL). */
  sabadoComunConJueves: boolean;
  /**
   * Quien hace guardia un jueves tiene libre el posguardia y todo ese finde:
   * no vuelve a tener guardia hasta el primer día hábil siguiente.
   */
  juevesLibraFinde: boolean;
  /**
   * Finde largo libre por turnos: en cada finde largo (con la noche anterior)
   * trabajan primero las que ya tuvieron más findes largos libres (o XL), así
   * las que todavía no tuvieron uno lo tienen libre.
   */
  findeLargoPorTurnos: boolean;
  /**
   * Repartir según el reporte de reparto: lo parejo teniendo en cuenta los
   * meses de vacaciones, findes libres parejos ("x de y"), evitar findes
   * seguidos y rotar quién repite sábado cuando no alcanzan. Apagado = el
   * generador de antes.
   */
  equidadReporte: boolean;
  /**
   * Que cada una (que está ese mes) tenga al menos un finde libre en el mes y,
   * si alcanzan, un jueves feliz (o finde XL).
   */
  findeLibreCadaUna: boolean;
  /**
   * Findes largos repartidos entre todas (p. ej. carnaval en febrero, con
   * pocas personas): cada una hace al menos una guardia del finde largo, nadie
   * lo tiene libre entero y el jueves de antes no es finde XL.
   */
  repartirFindeLargo?: boolean;
}

/**
 * Config del mes. Si un mes no tiene doc, se hereda la del mes anterior más
 * cercano que tenga (ver effectiveMonthConfig en lib/dates.ts), así un cambio
 * de esquema (p. ej. "desde marzo 2 R1 mar/jue/vie/sáb/dom") se carga una vez.
 */
export interface MonthConfig {
  id: string; // "YYYY-MM"
  weekdayRequirements: WeekdayRequirements;
  rules?: Partial<MonthRules>;
  /** Reglas/acuerdos internos del mes en texto libre (visibles para todos). */
  notes?: string;
}

/**
 * Overrides puntuales de un día. Solo existen docs para los días que tienen
 * algo distinto (feriado, cobertura especial, nota): el resto del mes se
 * sintetiza (ver buildMonthDays en lib/dates.ts).
 */
export interface CalendarDay {
  id: string; // "YYYY-MM-DD"
  date: string;
  isHoliday: boolean;
  holidayName?: string;
  /** De dónde salió el feriado: importado oficial, sanidad o cargado a mano. */
  holidaySource?: 'oficial' | 'sanidad' | 'local' | 'manual';
  /** Si está definido, pisa el R1 requerido por día de semana. */
  requiredR1Override?: number | null;
  /**
   * Lugares (índice de slot) que ese día toma otra persona, p. ej. residentes
   * mayores: no se asignan a R1 y no cuentan como faltantes.
   */
  disabledSlots?: number[];
  disabledNote?: string | null;
  notes?: string;
  /**
   * Regla especial del día (p. ej. fiestas): solo estas residentes pueden
   * hacer la guardia ese día, y las de `presetResidents` van sí o sí.
   */
  onlyResidents?: string[];
  presetResidents?: string[];
  onlyNote?: string;
}

export type DayTag =
  | 'feriado'
  | 'preferiado'
  | 'finde_xl'
  | 'jueves_feliz'
  | 'sin_cobertura'
  | 'finde'
  | 'sabado_comun'
  | 'sabado_finde_largo'
  | 'r_mayores'
  | 'finde_largo';

/** Día ya resuelto con sus etiquetas derivadas, listo para UI/algoritmo. */
export interface ResolvedDay {
  id: string;
  date: string;
  weekday: Weekday;
  /** R1 que hay que asignar (ya descontados los lugares deshabilitados). */
  requiredR1: number;
  /** Índices de slot deshabilitados (los toma otra persona). */
  disabledSlots?: number[];
  disabledNote?: string;
  isHoliday: boolean;
  holidayName?: string;
  tags: DayTag[];
  notes?: string;
  /**
   * Regla especial del día (p. ej. fiestas): solo estas residentes pueden
   * hacer la guardia ese día, y las de `presetResidents` van sí o sí.
   */
  onlyResidents?: string[];
  presetResidents?: string[];
  onlyNote?: string;
}

export type ShiftStatus = 'programada' | 'realizada' | 'cancelada';

/**
 * Una guardia: fecha + slot (slotIndex > 0 cuando hay más de un R1).
 * assignedResidentId = asignación publicada; actualResidentId = quien
 * realmente la hizo (diverge si hubo cambio). Todas las métricas usan actual.
 */
export interface Shift {
  id: string; // "YYYY-MM-DD_slot"
  date: string;
  slotIndex: number;
  assignedResidentId: string;
  actualResidentId: string;
  status: ShiftStatus;
  swapId?: string;
  raffleId?: string;
  /** Lo carga quien hizo la guardia en su feedback. Es público (métrica de visibilidad). */
  slept?: boolean;
  createdAt: string;
  updatedAt?: string;
  /** Quién la cambió por última vez desde el calendario. */
  editedBy?: string;
}

export type RequestType = 'bloqueo' | 'pedido_fuerte' | 'preferencia';
/**
 * off = no puedo / no quiero estar de guardia; on = quiero esa guardia;
 * posguardia = necesito el posguardia de esa fecha (= guardia el día anterior).
 */
export type RequestIntent = 'off' | 'on' | 'posguardia';
export type RequestStatus = 'pendiente' | 'aceptado' | 'rechazado' | 'parcial';

export const REQUEST_TYPE_LABEL: Record<RequestType, string> = {
  bloqueo: 'Bloqueo (imposible)',
  pedido_fuerte: 'Pedido fuerte',
  preferencia: 'Preferencia',
};

export const REQUEST_TYPE_PRIORITY: Record<RequestType, number> = {
  bloqueo: 0,
  pedido_fuerte: 1,
  preferencia: 2,
};

/**
 * Pedido de un residente sobre una o más fechas. Visible para todos.
 * intent 'on' con varias fechas = "alguna de estas" (p. ej. sábado 7 o 21).
 * intent 'off' con varias fechas = "ninguna de estas" (p. ej. vacaciones).
 */
export interface GuardiaRequest {
  id: string;
  residentId: string;
  type: RequestType;
  intent?: RequestIntent; // docs viejos no lo tienen: ver requestIntent()
  dates: string[];
  reason: string;
  status: RequestStatus;
  /** Quién lo cargó (una admin puede cargarlo en nombre de otra persona). */
  createdBy?: string;
  /**
   * Pedido de alguien de afuera de la camada (p. ej. un residente mayor que
   * pide una guardia): residentId = EXTERNAL_REQUESTER y acá va el nombre.
   */
  externalName?: string;
  resolutionNote?: string;
  createdAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
}

export const EXTERNAL_REQUESTER = 'externo';

/** Nombre de quien hace el pedido (residente de la camada o persona de afuera). */
export function requesterName(r: GuardiaRequest, byId: Map<string, { shortName: string }>): string {
  return r.externalName || byId.get(r.residentId)?.shortName || '?';
}

export function requestIntent(r: GuardiaRequest): RequestIntent {
  if (r.type === 'bloqueo') return 'off';
  return r.intent ?? 'on';
}

function minusOneDay(dateISO: string): string {
  const d = new Date(`${dateISO}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Fechas de guardia a las que se refiere el pedido (posguardia del 10 = guardia el 9). */
export function requestShiftDates(r: GuardiaRequest): string[] {
  return requestIntent(r) === 'posguardia' ? r.dates.map(minusOneDay) : r.dates;
}

/** "Quiere estar de guardia" (directo o para tener el posguardia). */
export function wantsShift(r: GuardiaRequest): boolean {
  return requestIntent(r) !== 'off';
}

/**
 * Feedback post-guardia. Privado: solo el autor y los admins lo leen.
 * El dato "dormiste" además se copia a Shift.slept para que sea visible.
 */
export interface ShiftFeedback {
  id: string;
  shiftId: string;
  residentId: string;
  date: string;
  slept: boolean;
  /** Carga de la guardia, 1 (tranquila) a 10 (durísima). */
  carga?: number;
  comentario?: string;
  createdAt: string;
}

export type SwapStatus = 'solicitado' | 'confirmado' | 'rechazado';

export interface Swap {
  id: string;
  shiftId: string;
  date: string;
  fromResidentId: string;
  toResidentId: string;
  reason?: string;
  status: SwapStatus;
  generatesDebt: boolean;
  debtSettled?: boolean;
  /** Si salió de una guardia ofrecida ("Ofrezco mi guardia"). */
  offerId?: string;
  /** Si es una de las dos patas de un intercambio directo. */
  tradeId?: string;
  createdBy: string;
  createdAt: string;
}

export type OfferStatus = 'abierta' | 'tomada' | 'cancelada' | 'resuelta';

/** "ofrezco": la cede (alguien la toma). "busco": busca cambio (le proponen otra a cambio, o la toman). */
export type OfferKind = 'ofrezco' | 'busco';

/**
 * "Ofrezco mi guardia": alguien publica una guardia que quiere ceder y otra la
 * toma con un toque (queda registrado como cambio). Se puede hasta el día 20
 * del mes anterior a la guardia (después hay que tenerlas cargadas en HIBA 2).
 */
export interface GuardiaOffer {
  id: string;
  shiftId: string;
  date: string;
  fromResidentId: string;
  /** Sin dato = "ofrezco" (las ofertas anteriores a "Busco cambio"). */
  kind?: OfferKind;
  /** "Busco cambio" resuelto con un intercambio. */
  resolvedAt?: string;
  tradeId?: string;
  note?: string;
  /** Si quien la cede quiere que se la devuelvan (queda como deuda). */
  generatesDebt: boolean;
  status: OfferStatus;
  takenBy?: string;
  takenAt?: string;
  swapId?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  createdAt: string;
  /** El script de notificaciones ya avisó (al grupo / a quien la ofreció). */
  notifiedOpen: boolean;
  notifiedTaken: boolean;
}

export interface LinkItem {
  id: string;
  title: string;
  url: string;
  tags: string[];
  description?: string;
  pinned?: boolean;
  createdBy: string;
  createdAt: string;
}

export type TaskStatus = 'pendiente' | 'en_curso' | 'hecha';

export interface CamadaTask {
  id: string;
  title: string;
  description?: string;
  status: TaskStatus;
  assigneeIds: string[];
  dueDate?: string;
  category?: string;
  createdBy: string;
  createdAt: string;
  updatedAt?: string;
}

export const NOTE_CATEGORIES = ['AAARBA', 'Cursos y clases', 'Rotaciones', 'Administrativo', 'Otro'] as const;
export type NoteCategory = (typeof NOTE_CATEGORIES)[number];

export interface InfoNote {
  id: string;
  title: string;
  body: string;
  category: NoteCategory;
  pinned?: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt?: string;
}

/** Notas del mes que solo ve quien las escribe. Doc id = "YYYY-MM_uid". */
export interface PrivateNote {
  id: string;
  month: string;
  ownerId: string;
  text: string;
  updatedAt: string;
}

/** Reglas escritas del mes para el generador, privadas de cada admin (doc id = mes_uid). */
export interface GenRules {
  id: string;
  /** Falta en las primeras (id = mes). */
  month?: string;
  text: string;
  updatedBy: string;
  updatedAt: string;
}

/** Qué suma un ajuste a mano en las métricas. */
export type AdjustmentKind = 'xl' | 'libre' | 'feriado' | 'sabado';

/**
 * Ajuste a mano de las métricas (p. ej. "Iribarne: +1 finde XL en Navidad"),
 * para lo que la app no puede saber sola. Lo cargan las admins; lo ve todo el
 * grupo. Cuenta en el reporte y en lo que compensa el generador.
 */
export interface MetricAdjustment {
  id: string;
  residentId: string;
  month: string; // "YYYY-MM"
  kind: AdjustmentKind;
  note: string;
  createdBy: string;
  createdAt: string;
}

/** Carril (rotación) de cada R1 por mes. Doc id = residentId. */
export interface Rotation {
  id: string;
  /** "YYYY-MM" -> código del carril (QC, UCA, Vacaciones…). */
  months: Record<string, string>;
  updatedAt?: string;
}

/** Evento de la camada (p. ej. clases de AAARBA): se ve en el calendario y en Inicio. */
export interface CamadaEvent {
  id: string;
  title: string;
  dates: string[];
  category?: string;
  notes?: string;
  createdBy: string;
  createdAt: string;
}

/**
 * Publicación de un mes. `pending` marca, por residente, desde cuándo tiene
 * que confirmar sus guardias (se actualiza cuando una republicación le cambia
 * alguna). `notified` lo pone en true el script que manda el push.
 */
export interface Publication {
  id: string; // "YYYY-MM"
  publishedAt: string;
  publishedBy: string;
  pending: Record<string, string>;
  lastAffected: string[];
  notified: boolean;
}

export type TradeStatus = 'propuesto' | 'aceptado' | 'rechazado' | 'cancelado';

/**
 * Intercambio directo: quien propone da su guardia (from) y se queda con la de
 * la otra (to). Si la otra acepta, las dos guardias cambian de dueña a la vez,
 * sin deuda. Mismo plazo que "Ofrezco mi guardia" (hasta el 20 del mes anterior).
 */
export interface Trade {
  id: string;
  fromResidentId: string;
  fromShiftId: string;
  fromDate: string;
  toResidentId: string;
  toShiftId: string;
  toDate: string;
  note?: string;
  /** Si es la respuesta a un "Busco cambio". */
  offerId?: string;
  status: TradeStatus;
  createdAt: string;
  respondedAt?: string;
  /** El script ya avisó a quien recibe la propuesta / a quien la hizo. */
  notifiedNew: boolean;
  notifiedResolved: boolean;
}

/** Las admins piden que carguen las guardias de un mes en HIBA 2 (doc id = "YYYY-MM"). */
export interface HibaRequest {
  id: string;
  requestedAt: string;
  requestedBy: string;
  /** false = el script tiene que mandar el push a las que faltan. */
  notified: boolean;
}

/** "Ya pedí mis guardias en HIBA 2". Doc id = "YYYY-MM_residentId". */
export interface HibaAck {
  id: string;
  month: string;
  residentId: string;
  at: string;
}

/** "¿Estás OK con tus guardias del mes?" Doc id = "YYYY-MM_residentId". */
export interface MonthAck {
  id: string;
  month: string;
  residentId: string;
  ok: boolean;
  comment?: string;
  at: string;
  /** El script ya avisó a las admins (solo aplica a ok = false). */
  notified: boolean;
  resolvedAt?: string;
  resolvedBy?: string;
}

export type RaffleStatus = 'pendiente' | 'sorteado';

export interface Raffle {
  id: string;
  title: string;
  description?: string;
  participantIds: string[];
  winnersCount: number;
  status: RaffleStatus;
  /** Orden completo resultante del sorteo; los primeros winnersCount ganan. */
  order?: string[];
  drawnBy?: string;
  drawnAt?: string;
  /** Si el sorteo es por una guardia puntual del generador. */
  linkedSlot?: { date: string; slotIndex: number };
  /** Ignorado: queda registrado, pero no cuenta (el generador no lo usa). */
  ignored?: boolean;
  ignoredBy?: string;
  ignoredAt?: string;
  createdBy: string;
  createdAt: string;
}

/** Un slot del editor del generador. */
export interface DraftSlot {
  date: string;
  slotIndex: number;
  residentId: string | null;
  locked?: boolean;
  raffleId?: string;
}

/** Borrador de cronograma de un mes (solo admins). */
export interface ScheduleDraft {
  id: string; // "YYYY-MM"
  slots: DraftSlot[];
  updatedBy: string;
  updatedAt: string;
}

/** Contadores de equidad de un residente en un período. */
export interface EquityCounters {
  residentId: string;
  totalGuardias: number;
  lunAMie: number;
  jueves: number;
  viernes: number;
  sabados: number;
  /** Sábados que en su mes no tuvieron jueves feliz ni finde XL que los compense. */
  sabadosSinCompensar: number;
  domingos: number;
  preferiados: number;
  sabadosYPreferiados: number;
  feriados: number;
  findesXL: number;
  juevesFelices: number;
  findeTotal: number; // vie + sáb + dom
  findesLibresA: number; // findes libres (comunes + largos): sin guardia desde la noche anterior hasta el último día no hábil
  findesLibresB: number; // además sin posguardia del jueves
  /** Findes comunes (sáb + dom) libres: sin guardia vie, sáb ni dom. */
  findesLibresComunes: number;
  /** Findes largos libres: sin guardia desde la noche anterior (p. ej. viernes) hasta el lunes feriado. */
  findesLibresLargos: number;
  /** Guardias que caen en un finde largo (incluida la noche anterior). */
  guardiasFindeLargo: number;
  distanciaMinima: number | null;
  distanciaPromedio: number | null;
  sinDormir: number; // guardias reportadas sin dormir
  conReporteSueno: number; // guardias con dato de sueño cargado
  /** Meses del período en que hace guardias (sin los de vacaciones). */
  mesesDisponibles: number;
  /** Días del período en que hace guardias (sin vacaciones): base de lo parejo si el período tiene meses partidos. */
  diasDisponibles: number;
  /** Findes que podía tener libres en el período (sin vacaciones, Navidad ni Año Nuevo). */
  findesPosibles: number;
  /** De esos, cuántos eran findes largos. */
  findesLargosPosibles: number;
  /** Veces que trabajó dos findes en semanas seguidas. */
  findesSeguidos: number;
  /** Guardias con menos de 5 días desde la anterior. */
  descansosCortos: number;
  /** Guardias de Navidad y Año Nuevo (24, 25, 31/12, 1/1 y los no hábiles pegados). No cuentan como vie/sáb/dom. */
  fiestas: number;
  /** De los feriados, cuántos son de las fiestas (todos los días de las fiestas cuentan como feriado). */
  feriadosFiestas: number;
  /** Meses en que le tocaron 2 o más sábados (cuando no alcanza para que cada uno tenga uno). */
  mesesSabadoDoble: number;
  /** Sábados (comunes) que hizo con una semana de diferencia del anterior. */
  sabadosSeguidos: number;
}
