import type { CalendarDay, EquityCounters, MetricAdjustment, MonthConfig, ResolvedDay, Shift } from '../types';
import { addDaysISO, gapsBetween, hasTag, isFiestaDay, isSpecialHolidayBlock, monthKey, monthsBetween, resolveMonths, weekendBlock, weekendFreeness } from './dates';

/**
 * Contadores de equidad de un residente. Usa siempre `actualResidentId`
 * (quien realmente hizo la guardia), así un cambio se refleja en el
 * histórico. `days` define el período: solo se cuentan fines de semana
 * libres de esos días, y deben incluir los días de todas las guardias.
 * `away` = meses en que no hace guardias (vacaciones): sus findes no cuentan
 * como "findes libres".
 *
 * Cada finde se cuenta entero y una sola vez, aunque cruce de mes: se evalúa
 * en su sábado (el finde 31/10–1/11 es de octubre) mirando todos sus días.
 * `context` = todas las guardias (de cualquier mes) y `holidays` = todos los
 * feriados, para ver los días del finde que caen fuera del período.
 */
export interface EquityOptions {
  away?: Set<string>;
  context?: Shift[];
  holidays?: Set<string>;
  /** Ajustes a mano (se suman los de esta persona en los meses del período). */
  adjustments?: MetricAdjustment[];
}

export function computeEquityCounters(
  residentId: string,
  shifts: Shift[],
  days: ResolvedDay[],
  { away, context, holidays: extraHolidays, adjustments }: EquityOptions = {},
): EquityCounters {
  const dayById = new Map(days.map((d) => [d.id, d]));
  const mine = shifts
    .filter((s) => s.actualResidentId === residentId && s.status !== 'cancelada')
    .sort((a, b) => a.date.localeCompare(b.date));
  const occupied = new Set(
    (context ?? shifts).filter((s) => s.actualResidentId === residentId && s.status !== 'cancelada').map((s) => s.date),
  );

  const c: EquityCounters = {
    residentId,
    totalGuardias: mine.length,
    lunAMie: 0,
    jueves: 0,
    viernes: 0,
    sabados: 0,
    sabadosSinCompensar: 0,
    domingos: 0,
    preferiados: 0,
    sabadosYPreferiados: 0,
    feriados: 0,
    findesXL: 0,
    juevesFelices: 0,
    findeTotal: 0,
    findesLibresA: 0,
    findesLibresB: 0,
    findesLibresComunes: 0,
    findesLibresLargos: 0,
    guardiasFindeLargo: 0,
    distanciaMinima: null,
    distanciaPromedio: null,
    sinDormir: 0,
    conReporteSueno: 0,
    mesesDisponibles: new Set(days.map((d) => monthKey(d.date)).filter((m) => !away?.has(m))).size,
    diasDisponibles: days.filter((d) => !away?.has(monthKey(d.date))).length,
    findesPosibles: 0,
    findesLargosPosibles: 0,
    findesSeguidos: 0,
    descansosCortos: 0,
    fiestas: 0,
    feriadosFiestas: 0,
    mesesSabadoDoble: 0,
    sabadosSeguidos: 0,
  };

  const holidays = new Set([...(extraHolidays ?? []), ...days.filter((d) => d.isHoliday).map((d) => d.date)]);
  const isHoliday = (d: string) => holidays.has(d);

  for (const s of mine) {
    if (s.slept === false) c.sinDormir++;
    if (s.slept !== undefined) c.conReporteSueno++;
    const day = dayById.get(s.date);
    if (!day) continue;
    if (hasTag(day, 'finde_largo')) c.guardiasFindeLargo++;
    // Navidad y Año Nuevo cuentan como feriado (todos sus días) y no como
    // viernes, sábado, domingo, preferiado ni jueves feliz.
    if (isFiestaDay(s.date, isHoliday)) {
      c.fiestas++;
      c.feriados++;
      c.feriadosFiestas++;
      continue;
    }
    if (day.isHoliday) c.feriados++;
    if (day.weekday <= 2) c.lunAMie++;
    if (day.weekday === 3) c.jueves++;
    if (day.weekday === 4) c.viernes++;
    if (day.weekday === 5) {
      c.sabados++;
      // El sábado anterior también (aunque sea del mes anterior).
      const prev = addDaysISO(s.date, -7);
      if (occupied.has(prev) && !isFiestaDay(prev, isHoliday)) c.sabadosSeguidos++;
    }
    if (day.weekday === 6) c.domingos++;
    if (day.weekday >= 4) c.findeTotal++;
    if (hasTag(day, 'preferiado')) c.preferiados++;
    if (hasTag(day, 'finde_xl')) c.findesXL++;
    if (hasTag(day, 'jueves_feliz')) c.juevesFelices++;
  }
  c.sabadosYPreferiados = c.sabados + c.preferiados;

  // El sábado se compensa con un jueves feliz (o finde XL) del mismo mes.
  const perMonth = new Map<string, { sab: number; jue: number }>();
  for (const s of mine) {
    const day = dayById.get(s.date);
    if (!day || isFiestaDay(s.date, isHoliday)) continue;
    const m = perMonth.get(monthKey(s.date)) ?? { sab: 0, jue: 0 };
    if (day.weekday === 5) m.sab++;
    if (hasTag(day, 'jueves_feliz') || hasTag(day, 'finde_xl')) m.jue++;
    perMonth.set(monthKey(s.date), m);
  }
  for (const m of perMonth.values()) {
    c.sabadosSinCompensar += Math.max(0, m.sab - m.jue);
    if (m.sab >= 2) c.mesesSabadoDoble++;
  }

  // Findes libres: desde la noche anterior (último día hábil) hasta el último
  // día no hábil. Un finde largo libre es, p. ej., viernes a la noche,
  // sábado, domingo y lunes feriado sin guardia.
  let prevWorkedSat: string | null = null; // sábado del último finde trabajado
  for (const day of days) {
    if (day.weekday !== 5) continue; // un finde se evalúa una vez, en su sábado
    if (away?.has(monthKey(day.date))) continue;
    const block = weekendBlock(day.date, isHoliday);
    const { free, full } = weekendFreeness(block, (d) => occupied.has(d));
    c.findesPosibles++;
    if (block.long) c.findesLargosPosibles++;
    if (!free) {
      // Dos findes trabajados en semanas seguidas.
      if (prevWorkedSat && addDaysISO(prevWorkedSat, 7) === day.date) c.findesSeguidos++;
      prevWorkedSat = day.date;
      continue;
    }
    const xl = block.long && full && occupied.has(addDaysISO(block.eve, -1)); // ya cuenta como finde XL
    c.findesLibresA++;
    if (block.long && full && !xl) c.findesLibresLargos++;
    else if (!(block.long && full)) c.findesLibresComunes++;
    // 100%: además no arranca con posguardia.
    if (!occupied.has(addDaysISO(full ? block.eve : addDaysISO(day.date, -1), -1))) c.findesLibresB++;
  }

  // Ajustes a mano de las admins (lo que la app no puede saber sola).
  const periodMonths = new Set(days.map((d) => monthKey(d.date)));
  for (const a of adjustments ?? []) {
    if (a.residentId !== residentId || !periodMonths.has(a.month)) continue;
    if (a.kind === 'xl') c.findesXL++;
    if (a.kind === 'libre') c.findesLibresA++;
    if (a.kind === 'feriado') c.feriados++;
    if (a.kind === 'sabado') {
      c.sabados++;
      c.sabadosYPreferiados++;
    }
  }

  // Días desde la guardia anterior (aunque sea de otro mes o de fuera del
  // período): así un período salteado (p. ej. sin enero) no infla nada.
  const allMine = [...occupied].sort();
  const gaps: number[] = [];
  for (const s of mine) {
    const i = allMine.indexOf(s.date);
    if (i > 0) gaps.push(gapsBetween([allMine[i - 1], s.date])[0]);
  }
  c.descansosCortos = gaps.filter((g) => g < 5).length;
  if (gaps.length) {
    c.distanciaMinima = Math.min(...gaps);
    c.distanciaPromedio = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  }
  return c;
}

export function computeAllEquityCounters(
  residentIds: string[],
  shifts: Shift[],
  days: ResolvedDay[],
  {
    away,
    context,
    holidays,
    adjustments,
  }: { away?: Record<string, Set<string>>; context?: Shift[]; holidays?: Set<string>; adjustments?: MetricAdjustment[] } = {},
): Record<string, EquityCounters> {
  return Object.fromEntries(
    residentIds.map((id) => [id, computeEquityCounters(id, shifts, days, { away: away?.[id], context, holidays, adjustments })]),
  );
}

/** Meses (ordenados) que tienen al menos una guardia cargada. */
export function monthsWithShifts(shifts: Shift[]): string[] {
  return [...new Set(shifts.map((s) => monthKey(s.date)))].sort();
}

/**
 * Días resueltos de todos los meses con guardias (o de los meses pedidos),
 * para alimentar computeEquityCounters sobre el acumulado.
 */
export function resolvePeriod(
  shifts: Shift[],
  storedDays: CalendarDay[],
  configs: MonthConfig[],
  months?: string[],
): ResolvedDay[] {
  const keys = months ?? monthsWithShifts(shifts);
  if (keys.length === 0) return [];
  const all = months ? keys : monthsBetween(keys[0], keys[keys.length - 1]);
  return resolveMonths(all, storedDays, configs);
}

export interface Comparison {
  value: number;
  mean: number;
  delta: number;
}

export function compareToGroup(
  counters: Record<string, EquityCounters>,
  residentId: string,
  key: keyof EquityCounters,
): Comparison {
  const values = Object.values(counters).map((c) => Number(c[key] ?? 0));
  const mean = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const value = Number(counters[residentId]?.[key] ?? 0);
  return { value, mean, delta: value - mean };
}

export type WeekendStatus = 'libre' | 'largo' | 'trabajado' | 'vacaciones';

export interface WeekendDetail {
  sat: string;
  status: WeekendStatus;
  /** Días del finde (desde el viernes o la noche anterior) que trabajó. */
  worked: string[];
  long: boolean;
  /** Finde de Navidad o Año Nuevo (cuenta como finde libre si lo tuvo libre). */
  fiestas: boolean;
}

/**
 * Finde por finde (por su sábado), cómo quedó para una persona y por qué:
 * libre (sin guardia vie, sáb ni dom), largo libre (libre entero desde la
 * noche anterior hasta el último feriado), trabajado o vacaciones.
 * El finde de Navidad o Año Nuevo cuenta como cualquier otro. Misma regla que los contadores.
 */
export function weekendDetails(
  residentId: string,
  days: ResolvedDay[],
  allShifts: Shift[],
  { away, holidays }: { away?: Set<string>; holidays: Set<string> },
): WeekendDetail[] {
  const busy = new Set(allShifts.filter((s) => s.actualResidentId === residentId && s.status !== 'cancelada').map((s) => s.date));
  const isHoliday = (d: string) => holidays.has(d) || days.some((x) => x.date === d && x.isHoliday);
  return days
    .filter((d) => d.weekday === 5)
    .map((d) => {
      const block = weekendBlock(d.date, isHoliday);
      const span = [...new Set([addDaysISO(d.date, -1), block.eve, ...block.days])].sort();
      const worked = span.filter((x) => busy.has(x));
      const base = { sat: d.date, worked, long: block.long, fiestas: isSpecialHolidayBlock(block) };
      if (away?.has(monthKey(d.date))) return { ...base, status: 'vacaciones' as const };
      const { free, full } = weekendFreeness(block, (x) => busy.has(x));
      return { ...base, status: !free ? 'trabajado' : block.long && full ? 'largo' : 'libre' };
    });
}
