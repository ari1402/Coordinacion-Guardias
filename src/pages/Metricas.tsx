import clsx from 'clsx';
import { addDoc, collection, deleteDoc, doc } from 'firebase/firestore';
import { Fragment, useMemo, useState } from 'react';
import PrequiCard from '../components/Prequi';
import { Card, Dot, PageHeader, btnPrimary, inputCls } from '../components/ui';
import { useAuthContext } from '../context/AuthContext';
import { db } from '../firebase';
import { logActivity } from '../lib/activity';
import { useAllShifts, useCalendarData, useMetricAdjustments, useResidents, useRotations } from '../hooks/data';
import { awayMonths } from '../lib/rotations';
import { useColors } from '../hooks/useColors';
import { addDaysISO, isFiestaDay, isoWeekday, monthLabel, resolveMonths, shortDateLabel } from '../lib/dates';
import { computeAllEquityCounters, monthsWithShifts, weekendDetails, type WeekendDetail } from '../lib/equity';
import type { AdjustmentKind, EquityCounters, MetricAdjustment, Resident, ResolvedDay, Shift } from '../types';

/*
 * Reporte de reparto. Se eligen los meses y cada número se compara con lo
 * "parejo": lo que le tocaría a cada una si todo se repartiera igual, según
 * los meses que trabajó (vacaciones) o los findes que podía tener libres.
 * Las guardias de Navidad y Año Nuevo cuentan como feriado (no como vie/sáb/dom);
 * su finde cuenta como libre solo si no estuvo de guardia en ningún día de las fiestas.
 */

type Sense = 'carga' | 'beneficio';
type Base = 'meses' | 'findes';

interface Col {
  key: string;
  label: string;
  short: string;
  sense: Sense;
  base: Base;
  explain: string;
  value: (c: EquityCounters) => number;
}

const MAIN: Col[] = [
  {
    key: 'total',
    label: 'Guardias',
    short: 'Guardias',
    sense: 'carga',
    base: 'meses',
    explain: 'Guardias totales.',
    value: (c) => c.totalGuardias,
  },
  {
    key: 'vie',
    label: 'Viernes',
    short: 'Vie',
    sense: 'carga',
    base: 'meses',
    explain: 'Guardias de viernes (sin contar las fiestas).',
    value: (c) => c.viernes,
  },
  {
    key: 'sab',
    label: 'Sábados',
    short: 'Sáb',
    sense: 'carga',
    base: 'meses',
    explain: 'Guardias de sábado (sin contar las fiestas).',
    value: (c) => c.sabados,
  },
  {
    key: 'dom',
    label: 'Domingos',
    short: 'Dom',
    sense: 'carga',
    base: 'meses',
    explain: 'Guardias de domingo (sin contar las fiestas).',
    value: (c) => c.domingos,
  },
  {
    key: 'fer',
    label: 'Feriados',
    short: 'Feriados',
    sense: 'carga',
    base: 'meses',
    explain: 'Guardias en feriado. Las fiestas (24, 25, 31/12, 1/1 y su finde) cuentan como feriado.',
    value: (c) => c.feriados,
  },
  {
    key: 'pref',
    label: 'Preferiados',
    short: 'Preferiados',
    sense: 'carga',
    base: 'meses',
    explain: 'Guardias en víspera de feriado (pesan como un sábado; sin contar las fiestas).',
    value: (c) => c.preferiados,
  },
  {
    key: 'libres',
    label: 'Findes libres',
    short: 'Findes libres',
    sense: 'beneficio',
    base: 'findes',
    explain: 'Findes sin guardia viernes, sábado ni domingo.',
    value: (c) => c.findesLibresA,
  },
];

/** Lo parejo para cada una: el total del grupo repartido según sus meses (o findes posibles). */
function fairShare(col: Col, ids: string[], counters: Record<string, EquityCounters>): Record<string, number> {
  // Por días disponibles (no por meses): así un pedazo de mes, como las fiestas, no pesa como un mes entero.
  const base = (id: string) => (col.base === 'meses' ? counters[id]?.diasDisponibles : counters[id]?.findesPosibles) ?? 0;
  const total = ids.reduce((a, id) => a + (counters[id] ? col.value(counters[id]) : 0), 0);
  const sumBase = ids.reduce((a, id) => a + base(id), 0);
  return Object.fromEntries(ids.map((id) => [id, sumBase ? (total * base(id)) / sumBase : 0]));
}

/** "2 de más" / "1 de menos", y si eso es peor (rojo) o mejor (verde) para ella. */
function offWord(value: number, fair: number, sense: Sense): { text: string; worse: boolean } | null {
  const r = Math.round(value - fair);
  if (r === 0) return null;
  const text = r > 0 ? `${r} de más` : `${-r} de menos`;
  return { text, worse: sense === 'carga' ? r > 0 : r < 0 };
}

const WD_LETTER = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

export default function Metricas() {
  const { residents } = useResidents();
  const { rotations } = useRotations();
  const active = useMemo(() => residents.filter((r) => r.active), [residents]);
  const color = useColors(residents);
  const { shifts, loading } = useAllShifts();
  const { storedDays, monthConfigs } = useCalendarData();
  const adjustments = useMetricAdjustments();

  const valid = useMemo(() => shifts.filter((s) => s.status !== 'cancelada'), [shifts]);
  const months = useMemo(() => monthsWithShifts(valid), [valid]);
  const [picked, setPicked] = useState<Set<string> | null>(null); // null = todos
  const selected = useMemo(() => months.filter((m) => !picked || picked.has(m)), [months, picked]);
  const sel = useMemo(() => new Set(selected), [selected]);
  // Fiestas sueltas: los días de las fiestas de un diciembre que no está elegido entero.
  const [fiestas, setFiestas] = useState(false);
  const fiestaDecs = useMemo(() => months.filter((m) => m.endsWith('-12') && !sel.has(m)), [months, sel]);
  const fiestasOn = fiestas && fiestaDecs.length > 0;

  const away = useMemo(() => awayMonths(rotations), [rotations]);
  const holidays = useMemo(() => new Set(storedDays.filter((d) => d.isHoliday).map((d) => d.date)), [storedDays]);
  const ids = useMemo(() => active.map((r) => r.id), [active]);
  const fiestaCols = useMemo<PeriodColumn[]>(
    () =>
      fiestasOn
        ? fiestaDecs.map((dec) => ({
            key: `fiestas-${dec}`,
            label: `🎄 Fiestas ${dec.slice(2, 4)}`,
            month: dec,
            days: resolveMonths([dec], storedDays, monthConfigs).filter((d) => isFiestaDay(d.date, (x) => holidays.has(x))),
          }))
        : [],
    [fiestasOn, fiestaDecs, storedDays, monthConfigs, holidays],
  );
  const columns = useMemo<PeriodColumn[]>(
    () =>
      [
        ...selected.map((mk) => ({
          key: mk,
          label: `${monthLabel(mk).split(' ')[0].slice(0, 3)} ${mk.slice(2, 4)}`,
          month: mk,
          days: resolveMonths([mk], storedDays, monthConfigs),
        })),
        ...fiestaCols,
      ].sort((a, b) => a.month.localeCompare(b.month)),
    [selected, fiestaCols, storedDays, monthConfigs],
  );
  const days = useMemo(() => columns.flatMap((c) => c.days).sort((a, b) => a.date.localeCompare(b.date)), [columns]);
  const daySet = useMemo(() => new Set(days.map((d) => d.date)), [days]);
  // Los ajustes a mano cuentan por mes: solo los de meses elegidos enteros.
  const monthAdjustments = useMemo(() => adjustments.filter((a) => sel.has(a.month)), [adjustments, sel]);
  const counters = useMemo(
    () =>
      computeAllEquityCounters(
        ids,
        valid.filter((s) => daySet.has(s.date)),
        days,
        { away, context: valid, holidays, adjustments: monthAdjustments },
      ),
    [ids, valid, daySet, days, away, holidays, monthAdjustments],
  );
  const monthsDiffer = new Set(active.map((r) => counters[r.id]?.mesesDisponibles)).size > 1;

  const toggle = (m: string) => {
    const next = new Set(picked ?? months);
    if (next.has(m)) next.delete(m);
    else next.add(m);
    setPicked(next.size === months.length ? null : next);
  };
  const preset = (fn: (m: string) => boolean, withFiestas = false) => {
    const next = new Set(months.filter(fn));
    setPicked(next.size === months.length ? null : next);
    setFiestas(withFiestas);
  };
  const isPreset = (fn: (m: string) => boolean, withFiestas = false) =>
    months.every((m) => fn(m) === sel.has(m)) && fiestasOn === withFiestas;
  const onlyJan = (m: string) => m.endsWith('-01');
  const noJanFeb = (m: string) => !['01', '02'].includes(m.slice(5));
  const last3 = (m: string) => months.slice(-3).includes(m);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Reporte de reparto" subtitle="Cómo se vienen repartiendo las guardias en los meses que elijas." />

      <Card title="Período" subtitle="Tocá los meses para sumarlos o sacarlos.">
        <div className="flex flex-wrap gap-1.5 mb-2">
          {[
            { label: 'Todo', fn: () => true, f: false },
            { label: 'Sin enero ni febrero', fn: noJanFeb, f: false },
            { label: 'Enero + fiestas', fn: onlyJan, f: true },
            { label: 'Últimos 3 meses', fn: last3, f: false },
          ].map((p) => (
            <button
              key={p.label}
              onClick={() => preset(p.fn, p.f)}
              className={clsx(
                'px-3 py-1.5 rounded-full text-xs border',
                isPreset(p.fn, p.f) ? 'bg-accent text-accent-contrast border-accent' : 'border-border text-text-dim',
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {months.map((m) => (
            <button
              key={m}
              onClick={() => toggle(m)}
              className={clsx(
                'px-2.5 py-1 rounded-lg text-xs border',
                sel.has(m) ? 'bg-accent-soft border-accent text-accent' : 'border-border text-text-dim line-through',
              )}
            >
              {monthLabel(m)}
            </button>
          ))}
          {fiestaDecs.length > 0 && (
            <button
              onClick={() => setFiestas(!fiestas)}
              className={clsx(
                'px-2.5 py-1 rounded-lg text-xs border',
                fiestasOn ? 'bg-accent-soft border-accent text-accent' : 'border-border text-text-dim line-through',
              )}
              title="Solo los días de las fiestas de diciembre (24, 25, el finde y el 31), sin el resto del mes"
            >
              🎄 Fiestas de diciembre
            </button>
          )}
        </div>
      </Card>

      {loading ? (
        <p className="text-sm text-text-dim">Cargando…</p>
      ) : days.length === 0 ? (
        <p className="text-sm text-text-dim">Elegí al menos un mes.</p>
      ) : (
        <>
          <Card
            title="Planilla"
            subtitle="Debajo de cada número: cuánto se aleja de lo parejo. Rojo = le tocó peor, verde = le tocó mejor. Tocá un nombre para ver sus findes uno por uno, con el motivo."
          >
            <MainTable
              active={active}
              counters={counters}
              color={color}
              monthsDiffer={monthsDiffer}
              days={days}
              valid={valid}
              away={away}
              holidays={holidays}
              adjustments={adjustments}
            />
            {monthsDiffer && (
              <p className="text-xs text-text-dim mt-2">
                No todos trabajaron los mismos meses (vacaciones): lo parejo de cada uno se calcula según sus meses de guardia y los findes
                que podía tener libres.
              </p>
            )}
          </Card>

          <Card
            title="Mes por mes"
            subtitle="Elegí qué ver. Así se ve si va rotando (por ejemplo, que los sábados no le toquen siempre al mismo)."
          >
            <MonthByMonth
              active={active}
              columns={columns}
              valid={valid}
              away={away}
              holidays={holidays}
              color={color}
              adjustments={adjustments}
            />
          </Card>

          <Card
            title="Findes, uno por uno"
            subtitle="Cada columna es un finde. Las letras son los días que trabajó (V, S, D, F = feriado). Verde = libre. 🎄 = finde de las fiestas."
          >
            <WeekendGrid active={active} days={days} valid={valid} away={away} holidays={holidays} color={color} />
          </Card>

          <Adjustments active={active} adjustments={adjustments} months={months} color={color} />

          <PrequiCard />

          <details className="bg-surface border border-border rounded-2xl p-4">
            <summary className="cursor-pointer text-sm font-semibold">Más métricas</summary>
            <ExtraTable active={active} counters={counters} color={color} />
          </details>

          <Card title="Cómo se cuenta cada cosa">
            <ul className="text-sm flex flex-col gap-1.5 list-disc pl-5">
              <li>
                <b>Lo parejo</b>: se suma lo de todos y se reparte en partes iguales (si alguien tuvo vacaciones, según los meses que
                trabajó). “2 de más” quiere decir que le tocaron 2 más que eso.
              </li>
              <li>
                <b>Finde libre</b>: no hizo guardia ni el viernes, ni el sábado, ni el domingo. Si solo trabajó el lunes o martes feriado de
                un finde largo, igual es libre.
              </li>
              <li>
                <b>Finde largo libre</b>: libre entero, desde la noche anterior hasta el último feriado.
              </li>
              <li>
                <b>Findes posibles</b>: los findes del período, sin los meses de vacaciones.
              </li>
              <li>
                <b>Fiestas</b> 🎄 (24, 25, 31/12, 1/1 y el finde pegado): cada guardia de las fiestas cuenta como <b>feriado</b>, no
                como viernes, sábado ni domingo. El finde de las fiestas cuenta como finde libre solo si no estuvo de guardia en
                ninguno de esos días (si hizo el 24 o el 31, no es libre).
              </li>
              <li>Las guardias cuentan para quien la hizo de verdad (si hubo un cambio, para quien la tomó).</li>
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}

function Name({ r, color }: { r: Resident; color: (id: string) => string }) {
  return (
    <span className="flex items-center gap-1.5 font-medium whitespace-nowrap">
      <Dot color={color(r.id)} />
      {r.shortName}
    </span>
  );
}

function MainTable({
  active,
  counters,
  color,
  monthsDiffer,
  days,
  valid,
  away,
  holidays,
  adjustments,
}: {
  active: Resident[];
  counters: Record<string, EquityCounters>;
  color: (id: string) => string;
  monthsDiffer: boolean;
  days: ResolvedDay[];
  valid: Shift[];
  away: Record<string, Set<string>>;
  holidays: Set<string>;
  adjustments: MetricAdjustment[];
}) {
  const ids = active.map((r) => r.id);
  const fair = Object.fromEntries(MAIN.map((c) => [c.key, fairShare(c, ids, counters)]));
  const [open, setOpen] = useState<string | null>(null);
  const details = (id: string) => (
    <PersonDetail id={id} days={days} valid={valid} away={away} holidays={holidays} adjustments={adjustments} />
  );
  return (
    <>
      {/* Celular: una tarjeta por persona. */}
      <div className="sm:hidden flex flex-col gap-2">
        {active.map((r) => {
          const c = counters[r.id];
          if (!c) return null;
          return (
            <div key={r.id} className="rounded-xl bg-surface-2/60 p-2.5">
              <button onClick={() => setOpen(open === r.id ? null : r.id)} className="flex items-center justify-between w-full mb-1.5">
                <Name r={r} color={color} />
                <span className="text-xs text-text-dim">
                  {monthsDiffer && `${c.mesesDisponibles} mes${c.mesesDisponibles === 1 ? "" : "es"} · `}
                  {open === r.id ? 'ocultar detalle ▴' : 'ver detalle ▾'}
                </span>
              </button>
              <div className="grid grid-cols-4 gap-x-1 gap-y-2">
                {MAIN.map((col) => {
                  const v = col.value(c);
                  const off = offWord(v, fair[col.key][r.id], col.sense);
                  return (
                    <div key={col.key} className="text-center">
                      <div className="text-[10px] text-text-dim">{col.short}</div>
                      <div className="tabular-nums font-semibold">
                        {v}
                        {col.key === 'libres' && <span className="text-text-dim font-normal text-xs"> de {c.findesPosibles}</span>}
                      </div>
                      {off && <div className={clsx('text-[10px]', off.worse ? 'text-danger' : 'text-ok')}>{off.text}</div>}
                    </div>
                  );
                })}
              </div>
              {open === r.id && <div className="mt-2">{details(r.id)}</div>}
            </div>
          );
        })}
      </div>
      {/* Tablet y compu: planilla. */}
      <div className="hidden sm:block overflow-x-auto -mx-1 px-1">
        <table className="w-full text-sm border-separate border-spacing-y-1">
          <thead>
            <tr className="text-xs text-text-dim">
              <th className="text-left font-medium px-1.5">R1</th>
              {monthsDiffer && <th className="font-medium px-1.5 text-center">Meses</th>}
              {MAIN.map((c) => (
                <th key={c.key} className="font-medium px-1.5 text-center whitespace-nowrap" title={c.explain}>
                  {c.short}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {active.map((r) => {
              const c = counters[r.id];
              if (!c) return null;
              return (
                <Fragment key={r.id}>
                  <tr className="bg-surface-2/60">
                    <td className="px-1.5 py-1.5 rounded-l-lg">
                      <button onClick={() => setOpen(open === r.id ? null : r.id)} className="flex items-center gap-1 text-left">
                        <Name r={r} color={color} />
                        <span className="text-text-dim text-xs">{open === r.id ? '▴' : '▾'}</span>
                      </button>
                    </td>
                    {monthsDiffer && <td className="px-1.5 text-center tabular-nums text-text-dim">{c.mesesDisponibles}</td>}
                    {MAIN.map((col, i) => {
                      const v = col.value(c);
                      const off = offWord(v, fair[col.key][r.id], col.sense);
                      return (
                        <td key={col.key} className={clsx('px-1.5 py-1 text-center align-top', i === MAIN.length - 1 && 'rounded-r-lg')}>
                          <div className="tabular-nums font-semibold">
                            {v}
                            {col.key === 'libres' && <span className="text-text-dim font-normal text-xs"> de {c.findesPosibles}</span>}
                          </div>
                          {off && (
                            <div className={clsx('text-[10px] whitespace-nowrap', off.worse ? 'text-danger' : 'text-ok')}>{off.text}</div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                  {open === r.id && (
                    <tr>
                      <td colSpan={MAIN.length + 2} className="px-1.5 pb-2">
                        {details(r.id)}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

const STATUS: Record<WeekendDetail['status'], { label: string; cls: string }> = {
  libre: { label: 'Libre', cls: 'bg-ok-soft text-ok' },
  largo: { label: 'Libre largo', cls: 'bg-ok-soft text-ok' },
  trabajado: { label: 'Trabajó', cls: 'bg-danger-soft text-danger' },
  vacaciones: { label: 'Vacaciones', cls: 'bg-surface-2 text-text-dim' },
};

const WD_SHORT = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];

/** ¿La guardia de ese día entra en la métrica? (fiestas aparte, como en los contadores) */
function matches(metric: string, date: string, holidays: Set<string>): boolean {
  const fiesta = isFiestaDay(date, (d) => holidays.has(d));
  const wd = isoWeekday(date);
  if (metric === 'total') return true;
  if (metric === 'fiestas') return fiesta;
  if (metric === 'fer') return fiesta || holidays.has(date);
  if (fiesta) return false;
  if (metric === 'vie') return wd === 4;
  if (metric === 'sab') return wd === 5;
  if (metric === 'dom') return wd === 6;
  if (metric === 'fer') return holidays.has(date);
  if (metric === 'pref') return !holidays.has(date) && holidays.has(addDaysISO(date, 1));
  return false;
}

/** Chip de una guardia: día y fecha, resaltando sábados, feriados y fiestas. */
function ShiftChip({ date, holidays }: { date: string; holidays: Set<string> }) {
  const fiesta = isFiestaDay(date, (d) => holidays.has(d));
  const wd = isoWeekday(date);
  return (
    <span
      className={clsx(
        'px-1.5 py-0.5 rounded-md whitespace-nowrap',
        fiesta ? 'bg-surface-2' : wd === 5 ? 'bg-danger-soft text-danger font-medium' : wd >= 4 ? 'bg-warn-soft' : 'bg-surface-2',
      )}
    >
      {WD_SHORT[wd]} {Number(date.slice(8))}/{Number(date.slice(5, 7))}
      {fiesta ? ' 🎄' : holidays.has(date) ? ' 🇦🇷' : holidays.has(addDaysISO(date, 1)) ? ' ⏳' : ''}
    </span>
  );
}

/** Detalle de una persona: sus guardias mes por mes y sus findes uno por uno. */
function PersonDetail({
  id,
  days,
  valid,
  away,
  holidays,
  adjustments,
}: {
  id: string;
  days: ResolvedDay[];
  valid: Shift[];
  away: Record<string, Set<string>>;
  holidays: Set<string>;
  adjustments: MetricAdjustment[];
}) {
  const inPeriod = new Set(days.map((d) => d.date));
  const mine = valid.filter((s) => s.actualResidentId === id && inPeriod.has(s.date)).sort((a, b) => a.date.localeCompare(b.date));
  const byMonth = new Map<string, string[]>();
  for (const s of mine) byMonth.set(s.date.slice(0, 7), [...(byMonth.get(s.date.slice(0, 7)) ?? []), s.date]);
  const monthsInPeriod = [...new Set(days.map((d) => d.date.slice(0, 7)))];
  return (
    <div className="flex flex-col gap-2">
      <div className="rounded-lg border border-border p-2 text-xs flex flex-col gap-1.5">
        <p className="text-text-dim">Sus guardias ({mine.length}). Sábados en rojo, vie y dom en amarillo, ⏳ preferiado.</p>
        {monthsInPeriod.map((mk) => (
          <div key={mk} className="flex gap-2 items-start">
            <span className="w-16 shrink-0 text-text-dim pt-0.5">{monthLabel(mk).split(' ')[0]}</span>
            <span className="flex flex-wrap gap-1">
              {away[id]?.has(mk) ? (
                <span className="text-text-dim pt-0.5">vacaciones</span>
              ) : (byMonth.get(mk) ?? []).length === 0 ? (
                <span className="text-text-dim pt-0.5">—</span>
              ) : (
                byMonth.get(mk)!.map((d) => <ShiftChip key={d} date={d} holidays={holidays} />)
              )}
            </span>
          </div>
        ))}
      </div>
      {(() => {
        const mine = adjustments.filter((a) => a.residentId === id && monthsInPeriod.includes(a.month));
        return mine.length > 0 ? (
          <div className="rounded-lg border border-border p-2 text-xs">
            <p className="text-text-dim mb-1">Ajustes a mano (ya sumados en los números):</p>
            {mine.map((a) => (
              <p key={a.id}>
                ✍️ +1 {KIND_LABEL[a.kind]} · {monthLabel(a.month)}
                {a.note && <span className="text-text-dim"> ({a.note})</span>}
              </p>
            ))}
          </div>
        ) : null;
      })()}
      <WeekendList details={weekendDetails(id, days, valid, { away: away[id], holidays })} />
    </div>
  );
}

/** Finde por finde, con el motivo. */
function WeekendList({ details }: { details: WeekendDetail[] }) {
  const counted = details.filter((d) => d.status !== 'vacaciones');
  const free = counted.filter((d) => d.status === 'libre' || d.status === 'largo').length;
  return (
    <div className="rounded-lg border border-border p-2 text-xs flex flex-col gap-1">
      <p className="text-text-dim">
        {free} libre{free === 1 ? '' : 's'} de {counted.length} findes que cuentan:
      </p>
      {details.map((d) => {
        const s = STATUS[d.status];
        const why =
          d.status === 'trabajado'
            ? `hizo ${d.worked.map(shortDateLabel).join(', ')}`
            : (d.status === 'libre' || d.status === 'largo') && d.worked.length
              ? `solo hizo ${d.worked.map(shortDateLabel).join(', ')}, igual cuenta como libre`
              : d.long && d.status === 'libre'
                ? 'finde largo'
                : '';
        return (
          <div key={d.sat} className="flex items-center gap-2 flex-wrap">
            <span className="w-24 shrink-0 text-text-dim">
              Sáb {Number(d.sat.slice(8))}/{Number(d.sat.slice(5, 7))}
              {d.fiestas ? ' 🎄' : d.long ? ' 🇦🇷' : ''}
            </span>
            <span className={clsx('px-1.5 py-0.5 rounded-md font-medium', s.cls)}>{s.label}</span>
            {why && <span className="text-text-dim">{why}</span>}
          </div>
        );
      })}
    </div>
  );
}

const MONTH_METRICS: {
  key: string;
  label: string;
  value: (c: EquityCounters) => number;
}[] = [
  { key: 'total', label: 'Guardias', value: (c) => c.totalGuardias },
  { key: 'vie', label: 'Viernes', value: (c) => c.viernes },
  { key: 'sab', label: 'Sábados', value: (c) => c.sabados },
  { key: 'dom', label: 'Domingos', value: (c) => c.domingos },
  {
    key: 'fer',
    label: 'Feriados',
    value: (c) => c.feriados,
  },
  { key: 'pref', label: 'Preferiados', value: (c) => c.preferiados },
  { key: 'libres', label: 'Findes libres', value: (c) => c.findesLibresA },
];

/** Una columna de "Mes por mes": un mes entero o solo los días de las fiestas. */
export interface PeriodColumn {
  key: string;
  label: string;
  /** Mes al que pertenece (para ver vacaciones). */
  month: string;
  days: ResolvedDay[];
}

function MonthByMonth({
  active,
  columns,
  valid,
  away,
  holidays,
  color,
  adjustments,
}: {
  active: Resident[];
  columns: PeriodColumn[];
  valid: Shift[];
  away: Record<string, Set<string>>;
  holidays: Set<string>;
  color: (id: string) => string;
  adjustments: MetricAdjustment[];
}) {
  const [metric, setMetric] = useState('sab');
  const [cell, setCell] = useState<{ id: string; key: string } | null>(null);
  const m = MONTH_METRICS.find((x) => x.key === metric)!;
  const ids = active.map((r) => r.id);
  const perCol = useMemo(
    () =>
      columns.map((col) => {
        const dates = new Set(col.days.map((d) => d.date));
        return {
          col,
          c: computeAllEquityCounters(
            ids,
            valid.filter((s) => dates.has(s.date)),
            col.days,
            { away, context: valid, holidays, adjustments: col.key === col.month ? adjustments : [] },
          ),
        };
      }),
    [columns, valid, away, holidays, ids.join(), adjustments],
  );
  const cellCol = cell ? columns.find((c) => c.key === cell.key) : undefined;
  return (
    <>
      <div className="flex flex-wrap gap-1.5 mb-3">
        {MONTH_METRICS.map((x) => (
          <button
            key={x.key}
            onClick={() => {
              setMetric(x.key);
              setCell(null);
            }}
            className={clsx(
              'px-3 py-1.5 rounded-full text-xs border',
              metric === x.key ? 'bg-accent text-accent-contrast border-accent' : 'border-border text-text-dim',
            )}
          >
            {x.label}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto -mx-1 px-1">
        <table className="text-sm border-separate border-spacing-0.5">
          <thead>
            <tr className="text-xs text-text-dim">
              <th className="text-left font-medium p-1.5 sticky left-0 bg-surface">R1</th>
              {perCol.map(({ col }) => (
                <th key={col.key} className="font-medium p-1.5 text-center whitespace-nowrap">
                  {col.label}
                </th>
              ))}
              <th className="font-medium p-1.5 text-center">Total</th>
            </tr>
          </thead>
          <tbody>
            {active.map((r) => {
              let total = 0;
              return (
                <tr key={r.id}>
                  <td className="p-1.5 sticky left-0 bg-surface">
                    <Name r={r} color={color} />
                  </td>
                  {perCol.map(({ col, c }) => {
                    if (away[r.id]?.has(col.month)) {
                      return (
                        <td key={col.key} className="p-1.5 text-center text-xs text-text-dim bg-surface-2 rounded-md">
                          vac
                        </td>
                      );
                    }
                    const v = c[r.id] ? m.value(c[r.id]) : 0;
                    total += v;
                    const vals = active.filter((x) => !away[x.id]?.has(col.month)).map((x) => (c[x.id] ? m.value(c[x.id]) : 0));
                    const max = Math.max(...vals);
                    const min = Math.min(...vals);
                    const on = cell?.id === r.id && cell.key === col.key;
                    return (
                      <td
                        key={col.key}
                        onClick={() => setCell(on ? null : { id: r.id, key: col.key })}
                        className={clsx(
                          'p-1.5 text-center tabular-nums rounded-md min-w-[2.5rem] cursor-pointer',
                          on && 'ring-2 ring-accent',
                          max !== min &&
                            v === max &&
                            (metric === 'libres' ? 'bg-ok-soft text-ok font-semibold' : 'bg-danger-soft text-danger font-semibold'),
                        )}
                      >
                        {v}
                      </td>
                    );
                  })}
                  <td className="p-1.5 text-center tabular-nums font-semibold">{total}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-text-dim mt-1.5">Marcado: quien más tuvo ese mes. vac = vacaciones. Tocá un número para ver qué días fueron.</p>
      {cell && cellCol && (
        <CellDetail
          who={active.find((r) => r.id === cell.id)!}
          col={cellCol}
          metric={metric}
          label={m.label}
          valid={valid}
          away={away}
          holidays={holidays}
        />
      )}
    </>
  );
}

/** Qué días son el número que se tocó en "Mes por mes". */
function CellDetail({
  who,
  col,
  metric,
  label,
  valid,
  away,
  holidays,
}: {
  who: Resident;
  col: PeriodColumn;
  metric: string;
  label: string;
  valid: Shift[];
  away: Record<string, Set<string>>;
  holidays: Set<string>;
}) {
  const where = col.key === col.month ? `de ${monthLabel(col.month).split(' ')[0].toLowerCase()}` : 'de las fiestas';
  const title = `${who.shortName} · ${label.toLowerCase()} ${where}`;
  if (metric === 'libres') {
    const details = weekendDetails(who.id, col.days, valid, { away: away[who.id], holidays });
    return (
      <div className="mt-2">
        <p className="text-xs font-medium mb-1">{title}</p>
        <WeekendList details={details} />
      </div>
    );
  }
  const inCol = new Set(col.days.map((d) => d.date));
  const dates = valid
    .filter((s) => s.actualResidentId === who.id && inCol.has(s.date) && matches(metric, s.date, holidays))
    .map((s) => s.date)
    .sort();
  return (
    <div className="mt-2 rounded-lg border border-border p-2 text-xs">
      <p className="font-medium mb-1">{title}</p>
      {dates.length === 0 ? (
        <p className="text-text-dim">Ninguna.</p>
      ) : (
        <span className="flex flex-wrap gap-1">
          {dates.map((d) => (
            <ShiftChip key={d} date={d} holidays={holidays} />
          ))}
        </span>
      )}
    </div>
  );
}

function WeekendGrid({
  active,
  days,
  valid,
  away,
  holidays,
  color,
}: {
  active: Resident[];
  days: ResolvedDay[];
  valid: Shift[];
  away: Record<string, Set<string>>;
  holidays: Set<string>;
  color: (id: string) => string;
}) {
  const rows = active.map((r) => ({
    r,
    details: weekendDetails(r.id, days, valid, { away: away[r.id], holidays }),
  }));
  const weekends = rows[0]?.details ?? [];
  if (weekends.length === 0) return <p className="text-sm text-text-dim">No hay findes en el período.</p>;
  return (
    <div className="overflow-x-auto -mx-1 px-1">
      <table className="text-xs border-separate border-spacing-0.5">
        <thead>
          <tr className="text-text-dim">
            <th className="text-left font-medium p-1 sticky left-0 bg-surface">R1</th>
            {weekends.map((w) => (
              <th key={w.sat} className="font-medium p-1 whitespace-nowrap">
                {Number(w.sat.slice(8))}/{Number(w.sat.slice(5, 7))}
                {w.fiestas ? ' 🎄' : w.long ? ' 🇦🇷' : ''}
              </th>
            ))}
            <th className="font-medium p-1 whitespace-nowrap">Libres</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ r, details }) => {
            const counted = details.filter((d) => d.status !== 'vacaciones');
            const free = counted.filter((d) => d.status === 'libre' || d.status === 'largo').length;
            return (
              <tr key={r.id}>
                <td className="p-1 sticky left-0 bg-surface">
                  <Name r={r} color={color} />
                </td>
                {details.map((d) => {
                  if (d.status === 'vacaciones')
                    return (
                      <td key={d.sat} className="p-1 text-center text-text-dim bg-surface-2 rounded">
                        vac
                      </td>
                    );
                  const letters = d.worked.map((x) => (holidays.has(x) && isoWeekday(x) < 4 ? 'F' : WD_LETTER[isoWeekday(x)])).join('');
                  const free = d.status === 'libre' || d.status === 'largo';
                  return (
                    <td
                      key={d.sat}
                      className="p-1 text-center rounded min-w-[2rem] font-semibold"
                      style={
                        d.status === 'trabajado'
                          ? { background: color(r.id), color: 'white' }
                          : free
                            ? {
                                background: 'var(--ok-soft)',
                                color: 'var(--ok)',
                              }
                            : undefined
                      }
                      title={STATUS[d.status].label}
                    >
                      {letters}
                    </td>
                  );
                })}
                <td className="p-1 text-center tabular-nums font-medium whitespace-nowrap">
                  {free}/{counted.length}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Resto de las métricas, en números simples. */
function ExtraTable({
  active,
  counters,
  color,
}: {
  active: Resident[];
  counters: Record<string, EquityCounters>;
  color: (id: string) => string;
}) {
  const cols: {
    label: string;
    title: string;
    show: (c: EquityCounters) => string;
  }[] = [
    {
      label: 'Lun–Mié',
      title: 'Guardias de lunes a miércoles',
      show: (c) => String(c.lunAMie),
    },
    {
      label: 'Jue',
      title: 'Guardias de jueves',
      show: (c) => String(c.jueves),
    },
    {
      label: 'Jueves feliz',
      title: 'Jueves que dejan el finde libre',
      show: (c) => String(c.juevesFelices),
    },
    {
      label: 'Finde XL',
      title: 'Jueves antes de un finde largo',
      show: (c) => String(c.findesXL),
    },
    {
      label: 'Sáb sin compensar',
      title: 'Sábados sin jueves feliz ni XL en su mes',
      show: (c) => String(c.sabadosSinCompensar),
    },
    {
      label: 'Findes largos libres',
      title: 'Findes largos libres enteros (incluye XL) de los findes largos que podía tener',
      show: (c) => `${c.findesLibresLargos + c.findesXL} de ${c.findesLargosPosibles}`,
    },
    {
      label: 'Findes seguidos',
      title: 'Veces que trabajó dos findes en semanas seguidas',
      show: (c) => String(c.findesSeguidos),
    },
    {
      label: 'Descanso mín',
      title: 'Menos días entre dos guardias',
      show: (c) => (c.distanciaMinima === null ? '—' : `${c.distanciaMinima} d`),
    },
    {
      label: 'Descanso prom',
      title: 'Días promedio entre guardias',
      show: (c) => (c.distanciaPromedio === null ? '—' : `${c.distanciaPromedio.toFixed(1)} d`),
    },
    {
      label: 'Menos de 5 días',
      title: 'Guardias con menos de 5 días desde la anterior',
      show: (c) => String(c.descansosCortos),
    },
    {
      label: 'Sábados seguidos',
      title: 'Veces que hizo un sábado y también el de la semana anterior (aunque sea del mes anterior)',
      show: (c) => String(c.sabadosSeguidos),
    },
    {
      label: 'Meses con 2 sábados',
      title: 'Meses en que repitió sábado (pasa cuando no alcanzan los sábados, p. ej. con 2 R1 por guardia): tiene que ir rotando',
      show: (c) => String(c.mesesSabadoDoble),
    },
    {
      label: 'Sin dormir',
      title: 'Guardias reportadas sin dormir',
      show: (c) => String(c.sinDormir),
    },
  ];
  return (
    <div className="overflow-x-auto -mx-1 px-1 mt-3">
      <table className="text-sm border-separate border-spacing-0.5">
        <thead>
          <tr className="text-xs text-text-dim">
            <th className="text-left font-medium p-1.5 sticky left-0 bg-surface">R1</th>
            {cols.map((c) => (
              <th key={c.label} className="font-medium p-1.5 text-center" title={c.title}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {active.map((r) => {
            const c = counters[r.id];
            if (!c) return null;
            return (
              <tr key={r.id}>
                <td className="p-1.5 sticky left-0 bg-surface">
                  <Name r={r} color={color} />
                </td>
                {cols.map((col) => (
                  <td key={col.label} className="p-1.5 text-center tabular-nums whitespace-nowrap">
                    {col.show(c)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <ul className="text-xs text-text-dim mt-2 flex flex-col gap-0.5">
        {cols.map((c) => (
          <li key={c.label}>
            <b>{c.label}</b>: {c.title}.
          </li>
        ))}
      </ul>
    </div>
  );
}

const KIND_LABEL: Record<AdjustmentKind, string> = {
  xl: 'finde XL',
  libre: 'finde libre',
  feriado: 'feriado',
  sabado: 'sábado',
};

/**
 * Ajustes a mano: lo que la app no puede saber sola (p. ej. que el finde de
 * Navidad de alguien cuenta como su finde XL). Suman +1 en el reporte y en lo
 * que compensa el generador. Los cargan las admins y los ve todo el grupo.
 */
function Adjustments({
  active,
  adjustments,
  months,
  color,
}: {
  active: Resident[];
  adjustments: MetricAdjustment[];
  months: string[];
  color: (id: string) => string;
}) {
  const { resident: me, isAdmin } = useAuthContext();
  const [who, setWho] = useState('');
  const [kind, setKind] = useState<AdjustmentKind>('xl');
  const [monthSel, setMonth] = useState('');
  const last = months.at(-1) ?? '';
  const nextOfLast = last ? `${Number(last.slice(5)) === 12 ? Number(last.slice(0, 4)) + 1 : last.slice(0, 4)}-${String((Number(last.slice(5)) % 12) + 1).padStart(2, '0')}` : '';
  const month = monthSel || last;
  const monthOptions = [...new Set([...months, ...(nextOfLast ? [nextOfLast] : []), ...adjustments.map((a) => a.month)])].sort();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const name = (id: string) => active.find((r) => r.id === id);
  if (!isAdmin && adjustments.length === 0) return null;

  async function add() {
    if (!who || !month || !me) return;
    setBusy(true);
    try {
      await addDoc(collection(db, 'metricAdjustments'), {
        residentId: who,
        month,
        kind,
        note: note.trim().slice(0, 200),
        createdBy: me.id,
        createdAt: new Date().toISOString(),
      });
      await logActivity({
        entity: 'reglas',
        summary: `Ajuste de métricas: ${name(who)?.shortName ?? '?'} +1 ${KIND_LABEL[kind]} (${monthLabel(month)})`,
        changes: note.trim() ? [note.trim()] : undefined,
      });
      setNote('');
    } catch (e) {
      alert(`No se pudo guardar: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  async function remove(a: MetricAdjustment) {
    if (!confirm(`¿Borrar el ajuste de ${name(a.residentId)?.shortName}: +1 ${KIND_LABEL[a.kind]}?`)) return;
    await deleteDoc(doc(db, 'metricAdjustments', a.id));
    await logActivity({
      entity: 'reglas',
      summary: `Borró un ajuste de métricas: ${name(a.residentId)?.shortName ?? '?'} +1 ${KIND_LABEL[a.kind]} (${monthLabel(a.month)})`,
    });
  }

  return (
    <Card
      title="✍️ Ajustes a mano"
      subtitle="Lo que la app no puede saber sola, por ejemplo que el finde de Navidad de alguien cuenta como su finde XL. Suma +1 en el reporte y en lo que compensa el generador."
    >
      {adjustments.length > 0 && (
        <ul className="flex flex-col gap-1.5 mb-3 text-sm">
          {adjustments.map((a) => {
            const r = name(a.residentId);
            return (
              <li key={a.id} className="flex items-center gap-2 flex-wrap">
                {r ? (
                  <span className="flex items-center gap-1.5 font-medium">
                    <Dot color={color(r.id)} />
                    {r.shortName}
                  </span>
                ) : (
                  <span className="text-text-dim">¿?</span>
                )}
                <span>
                  +1 <b>{KIND_LABEL[a.kind]}</b> · {monthLabel(a.month)}
                </span>
                {a.note && <span className="text-text-dim text-xs">({a.note})</span>}
                {isAdmin && (
                  <button onClick={() => remove(a)} className="text-xs text-danger underline ml-auto">
                    borrar
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {isAdmin && (
        <div className="flex flex-col sm:flex-row gap-2 sm:items-end flex-wrap">
          <select value={who} onChange={(e) => setWho(e.target.value)} className={inputCls} aria-label="Quién">
            <option value="">¿Quién?</option>
            {active.map((r) => (
              <option key={r.id} value={r.id}>
                {r.shortName}
              </option>
            ))}
          </select>
          <select value={kind} onChange={(e) => setKind(e.target.value as AdjustmentKind)} className={inputCls} aria-label="Qué suma">
            {(Object.keys(KIND_LABEL) as AdjustmentKind[]).map((k) => (
              <option key={k} value={k}>
                +1 {KIND_LABEL[k]}
              </option>
            ))}
          </select>
          <select value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls} aria-label="Mes">
            {monthOptions.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Nota (p. ej. Navidad, se va el 22)" className={clsx(inputCls, 'flex-1 min-w-[10rem]')} />
          <button onClick={add} disabled={busy || !who || !month} className={btnPrimary}>
            Agregar
          </button>
        </div>
      )}
    </Card>
  );
}
