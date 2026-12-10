import { limit, orderBy, where } from 'firebase/firestore';
import { useMemo } from 'react';
import { useCollection } from './useCollection';
import type {
  CalendarDay,
  CamadaEvent,
  CamadaTask,
  GenRules,
  GuardiaOffer,
  HibaAck,
  HibaRequest,
  Trade,
  GuardiaRequest,
  InfoNote,
  MetricAdjustment,
  LinkItem,
  MonthAck,
  MonthConfig,
  PrivateNote,
  Publication,
  Raffle,
  Resident,
  Rotation,
  ScheduleDraft,
  Shift,
  ShiftFeedback,
  Swap,
} from '../types';
import type { ActivityEntry } from '../lib/activity';

export function useResidents() {
  const { data, loading, error } = useCollection<Resident>('residents', [orderBy('name')]);
  return { residents: data, loading, error };
}

export function useResidentsById(residents: Resident[]) {
  return useMemo(() => new Map(residents.map((r) => [r.id, r])), [residents]);
}

/** Overrides de días + configs de mes. Son pocas docs: se traen enteras. */
export function useCalendarData() {
  const days = useCollection<CalendarDay>('calendarDays', []);
  const configs = useCollection<MonthConfig>('monthConfigs', []);
  return {
    storedDays: days.data,
    monthConfigs: configs.data,
    loading: days.loading || configs.loading,
    error: days.error ?? configs.error,
  };
}

export function useAllShifts() {
  const { data, loading, error } = useCollection<Shift>('shifts', [orderBy('date')]);
  return { shifts: data, loading, error };
}

export function useRequests() {
  const { data, loading, error } = useCollection<GuardiaRequest>('requests', [orderBy('createdAt', 'desc')]);
  return { requests: data, loading, error };
}

/**
 * Para residentes hay que filtrar por residentId en la query misma (las
 * rules exigen que el filtro esté en la consulta); los admins lo omiten.
 */
export function useFeedback(residentId?: string) {
  // Filtrado se ordena en el cliente: así no hace falta un índice compuesto.
  const constraints = residentId ? [where('residentId', '==', residentId)] : [orderBy('createdAt', 'desc')];
  const { data, loading, error } = useCollection<ShiftFeedback>('feedback', constraints, [residentId]);
  const sorted = useMemo(() => [...data].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [data]);
  return { feedback: sorted, loading, error };
}

export function useSwaps() {
  const { data, loading, error } = useCollection<Swap>('swaps', [orderBy('date', 'desc')]);
  return { swaps: data, loading, error };
}

export function useLinks() {
  const { data, loading, error } = useCollection<LinkItem>('links', [orderBy('createdAt', 'desc')]);
  return { links: data, loading, error };
}

export function useTasks() {
  const { data, loading, error } = useCollection<CamadaTask>('tasks', [orderBy('createdAt', 'desc')]);
  return { tasks: data, loading, error };
}

export function useNotes() {
  const { data, loading, error } = useCollection<InfoNote>('notes', [orderBy('createdAt', 'desc')]);
  return { notes: data, loading, error };
}

export function useRaffles() {
  const { data, loading, error } = useCollection<Raffle>('raffles', [orderBy('createdAt', 'desc')]);
  return { raffles: data, loading, error };
}

/** Historial de cambios (solo admins), lo más reciente primero. */
export function useActivity(max = 400) {
  const { data, loading, error } = useCollection<ActivityEntry>('activity', [orderBy('at', 'desc'), limit(max)], [max]);
  return { activity: data, loading, error };
}

/** Cambios de guardias de un mes (los ve todo el grupo), lo más reciente primero. */
export function useMonthGuardiasActivity(month: string) {
  const { data, loading } = useCollection<ActivityEntry>(
    'activity',
    [where('entity', '==', 'guardias'), where('month', '==', month)],
    [month],
  );
  const sorted = useMemo(() => [...data].sort((a, b) => b.at.localeCompare(a.at)), [data]);
  return { activity: sorted, loading };
}

/** Dispositivos con notificaciones activadas (solo admins pueden listarlos). */
export function usePushTokens(enabled: boolean) {
  const { data } = useCollection<{ id: string; residentId: string; device?: string; updatedAt: string }>(
    enabled ? 'pushTokens' : '',
    [],
  );
  return enabled ? data : [];
}

export function useDrafts(enabled: boolean) {
  const { data, loading, error } = useCollection<ScheduleDraft>(enabled ? 'scheduleDrafts' : '', []);
  return { drafts: enabled ? data : [], loading: enabled && loading, error };
}

/** Contador de prequi ambulatorio (doc id = residente). */
export function usePrequiCounts() {
  const { data } = useCollection<{ id: string; count: number; updatedBy: string; updatedAt: string }>('prequiCounts', []);
  return data;
}

/** Ajustes a mano de las métricas (los ve todo el grupo). */
export function useMetricAdjustments() {
  const { data } = useCollection<MetricAdjustment>('metricAdjustments', [orderBy('month')]);
  return data;
}

/** Reglas escritas para el generador: solo las propias (son privadas). */
export function useGenRules(uid?: string) {
  const { data, loading } = useCollection<GenRules>(uid ? 'genRules' : '', uid ? [where('updatedBy', '==', uid)] : [], [uid]);
  return { genRules: uid ? data : [], loading: !!uid && loading };
}

/** Texto de mis reglas escritas de un mes (las nuevas van en mes_uid; las primeras, en mes). */
export function myGenRulesText(genRules: GenRules[], month: string, uid?: string): { text: string; legacy: boolean } {
  const own = genRules.find((g) => g.id === `${month}_${uid}`);
  if (own) return { text: own.text, legacy: false };
  const old = genRules.find((g) => g.id === month);
  return { text: old?.text ?? '', legacy: !!old };
}

export function useRotations() {
  const { data, loading } = useCollection<Rotation>('rotations', []);
  return { rotations: data, loading };
}

export function useEvents() {
  const { data, loading } = useCollection<CamadaEvent>('events', []);
  return { events: data, loading };
}

export function usePublications() {
  const { data } = useCollection<Publication>('publications', []);
  return data;
}

/** Conformidad con las guardias del mes: las admins ven todas; cada una, las suyas. */
export function useAcks(residentId?: string) {
  const constraints = residentId ? [where('residentId', '==', residentId)] : [];
  const { data } = useCollection<MonthAck>('acks', constraints, [residentId]);
  return data;
}

/** Notas privadas de una persona (todas sus notas de mes). */
export function usePrivateNotes(ownerId?: string) {
  const { data } = useCollection<PrivateNote>(ownerId ? 'privateNotes' : '', ownerId ? [where('ownerId', '==', ownerId)] : [], [ownerId]);
  return data;
}

export function useOffers() {
  const { data } = useCollection<GuardiaOffer>('offers', [orderBy('date')]);
  return data;
}

export function useTrades() {
  const { data } = useCollection<Trade>('trades', [orderBy('createdAt', 'desc')]);
  return data;
}

/** Pedidos de cargar las guardias en HIBA 2 (uno por mes). */
export function useHibaRequests() {
  const { data } = useCollection<HibaRequest>('hibaRequests', []);
  return data;
}

/** "Ya las pedí en HIBA 2": las admins ven todas; cada una, las suyas. */
export function useHibaAcks(residentId?: string) {
  const constraints = residentId ? [where('residentId', '==', residentId)] : [];
  const { data } = useCollection<HibaAck>('hibaAcks', constraints, [residentId]);
  return data;
}

/** "Ana y Bea": nombres de pila de las admins, para los textos de la app. */
export function useAdminNames(): string {
  const { residents } = useResidents();
  const names = residents.filter((r) => r.role === 'admin' && r.active).map((r) => r.name.split(' ')[0]);
  if (names.length === 0) return 'las admins';
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`;
}
