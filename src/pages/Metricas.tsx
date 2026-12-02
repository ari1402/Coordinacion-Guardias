import clsx from 'clsx';
import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, Dot, PageHeader } from '../components/ui';
import { useAllShifts, useCalendarData, useRequests, useResidents, useRotations } from '../hooks/data';
import { awayMonths } from '../lib/rotations';
import { useColors } from '../hooks/useColors';
import { addDaysISO, isoWeekday, isSpecialHolidayBlock, monthLabel, resolveMonths, weekendBlock } from '../lib/dates';
import { computeAllEquityCounters, monthsWithShifts } from '../lib/equity';
import { SERIES_VARS } from '../lib/palette';
import type { EquityCounters, Resident } from '../types';

/*
 * Reporte de reparto. Se elige el período (meses sueltos, p. ej. sin enero ni
 * febrero) y todo se compara contra lo que "le toca" a cada una: si alguien
 * estuvo de vacaciones un mes, le toca proporcionalmente menos.
 */

type Sense = 'burden' | 'benefit';
type Base = 'meses' | 'findes' | 'largos';

interface Metric {
  key: string;
  label: string;
  sense: Sense;
  /** Contra qué se reparte: meses trabajados, findes posibles o findes largos posibles. */
  base: Base;
  explain: string;
  value: (c: EquityCounters) => number;
}

const METRICS: Metric[] = [
  { key: 'total', label: 'Guardias', sense: 'burden', base: 'meses', explain: 'Cantidad total de guardias.', value: (c) => c.totalGuardias },
  { key: 'vie', label: 'Viernes', sense: 'burden', base: 'meses', explain: 'Guardias de viernes.', value: (c) => c.viernes },
  { key: 'sab', label: 'Sábados', sense: 'burden', base: 'meses', explain: 'Guardias de sábado. Lo ideal es rotarlos: que no le toquen siempre a la misma.', value: (c) => c.sabados },
  { key: 'dom', label: 'Domingos', sense: 'burden', base: 'meses', explain: 'Guardias de domingo.', value: (c) => c.domingos },
  { key: 'fer', label: 'Feriados', sense: 'burden', base: 'meses', explain: 'Guardias en día feriado.', value: (c) => c.feriados },
  { key: 'sabpref', label: 'Sáb + preferiado', sense: 'burden', base: 'meses', explain: 'Sábados más vísperas de feriado (pesan igual).', value: (c) => c.sabadosYPreferiados },
  {
    key: 'comp',
    label: 'Jueves feliz + XL',
    sense: 'benefit',
    base: 'meses',
    explain: 'Jueves que dejan el finde libre (jueves feliz) o el finde largo libre (finde XL). Compensan los sábados.',
    value: (c) => c.juevesFelices + c.findesXL,
  },
  {
    key: 'sabsin',
    label: 'Sábados sin compensar',
    sense: 'burden',
    base: 'meses',
    explain: 'Sábados que en su mes no tuvieron un jueves feliz o finde XL que los compense.',
    value: (c) => c.sabadosSinCompensar,
  },
  {
    key: 'libres',
    label: 'Findes libres',
    sense: 'benefit',
    base: 'findes',
    explain: 'Findes sin guardia viernes, sábado ni domingo (aunque trabaje el feriado de un finde largo).',
    value: (c) => c.findesLibresA,
  },
  {
    key: 'largos',
    label: 'Findes largos libres',
    sense: 'benefit',
    base: 'largos',
    explain: 'Findes largos libres enteros, desde la noche anterior hasta el último feriado (o con finde XL).',
    value: (c) => c.findesLibresLargos + c.findesXL,
  },
  {
    key: 'seguidos',
    label: 'Findes seguidos trabajados',
    sense: 'burden',
    base: 'meses',
    explain: 'Veces que trabajó un finde y también el de la semana siguiente.',
    value: (c) => c.findesSeguidos,
  },
  {
    key: 'cortos',
    label: 'Descansos cortos',
    sense: 'burden',
    base: 'meses',
    explain: 'Guardias con menos de 5 días desde la anterior.',
    value: (c) => c.descansosCortos,
  },
];

const baseOf = (c: EquityCounters | undefined, base: Base) =>
  !c ? 0 : base === 'meses' ? c.mesesDisponibles : base === 'findes' ? c.findesPosibles : c.findesLargosPosibles;

/** Lo que le toca a cada una: el total del grupo repartido según su base (meses, findes posibles…). */
function expectedShares(m: Metric, ids: string[], counters: Record<string, EquityCounters>) {
  const total = ids.reduce((a, id) => a + m.value(counters[id]), 0);
  const bases = ids.map((id) => baseOf(counters[id], m.base));
  const sumBase = bases.reduce((a, b) => a + b, 0);
  return Object.fromEntries(ids.map((id, i) => [id, sumBase ? (total * bases[i]) / sumBase : 0]));
}

const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

/** "Ana (5, +2) y 2 más": las 3 más alejadas de lo parejo. */
function people(list: { r: Resident; v: number; dev: number }[]) {
  const shown = list.slice(0, 3).map((d) => `${d.r.shortName} (${d.v}, ${d.dev > 0 ? '+' : ''}${fmt(d.dev)})`);
  return shown.join(', ') + (list.length > 3 ? ` y ${list.length - 3} más` : '');
}

const STACK = [
  { key: 'lunAMie', label: 'Lun–Mié' },
  { key: 'jueves', label: 'Jueves' },
  { key: 'viernes', label: 'Viernes' },
  { key: 'sabados', label: 'Sábado' },
  { key: 'domingos', label: 'Domingo' },
] as const;

const tooltipStyle = {
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 10,
  fontSize: 12,
};

const WD_LETTER = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
// Props fijas de los gráficos (objetos estables entre renders).
const BAR_MARGIN = { top: 4, right: 8, left: -18, bottom: 0 };
const LINE_MARGIN = { top: 4, right: 12, left: -18, bottom: 0 };
const LEGEND_STYLE = { fontSize: 12 };
const TICK = { fontSize: 11, fill: 'var(--chart-muted)' };
const CURSOR = { fill: 'var(--surface-2)' };
const DOT = { r: 3 };
const stackSorter = (item: { value?: unknown }) => STACK.findIndex((s) => s.label === item.value);

export default function Metricas() {
  const { residents } = useResidents();
  const { rotations } = useRotations();
  const active = useMemo(() => residents.filter((r) => r.active), [residents]);
  const color = useColors(residents);
  const { shifts, loading } = useAllShifts();
  const { storedDays, monthConfigs } = useCalendarData();
  const { requests } = useRequests();

  const valid = useMemo(() => shifts.filter((s) => s.status !== 'cancelada'), [shifts]);
  const months = useMemo(() => monthsWithShifts(valid), [valid]);
  const [picked, setPicked] = useState<Set<string> | null>(null); // null = todos
  const selected = useMemo(() => months.filter((m) => !picked || picked.has(m)), [months, picked]);
  const sel = useMemo(() => new Set(selected), [selected]);

  const away = useMemo(() => awayMonths(rotations), [rotations]);
  const holidays = useMemo(() => new Set(storedDays.filter((d) => d.isHoliday).map((d) => d.date)), [storedDays]);
  const periodShifts = useMemo(() => valid.filter((s) => sel.has(s.date.slice(0, 7))), [valid, sel]);
  const days = useMemo(() => resolveMonths(selected, storedDays, monthConfigs), [selected, storedDays, monthConfigs]);
  const ids = useMemo(() => active.map((r) => r.id), [active]);
  const counters = useMemo(
    () => computeAllEquityCounters(ids, periodShifts, days, { away, context: valid, holidays }),
    [ids, periodShifts, days, away, valid, holidays],
  );

  const monthsDiffer = new Set(active.map((r) => counters[r.id]?.mesesDisponibles)).size > 1;
  const periodRequests = requests.filter((r) => r.dates.some((d) => sel.has(d.slice(0, 7))));
  const resolved = periodRequests.filter((r) => r.status !== 'pendiente');
  const accepted = resolved.filter((r) => r.status === 'aceptado' || r.status === 'parcial');
  const sinDormir = active.reduce((a, r) => a + (counters[r.id]?.sinDormir ?? 0), 0);
  const reportes = active.reduce((a, r) => a + (counters[r.id]?.conReporteSueno ?? 0), 0);

  const summary = METRICS.map((m) => {
    const exp = expectedShares(m, ids, counters);
    const devs = active.map((r) => ({ r, v: m.value(counters[r.id]), dev: m.value(counters[r.id]) - exp[r.id] }));
    const worst = Math.max(0, ...devs.map((d) => Math.abs(d.dev)));
    // "Peor" para una carga = más de lo que le toca; para un beneficio = menos.
    const sorted = [...devs].sort((a, b) => (m.sense === 'burden' ? b.dev - a.dev : a.dev - b.dev));
    return { m, exp, devs, ok: worst < 1, worseOff: sorted.filter((d) => Math.abs(d.dev) >= 1 && (m.sense === 'burden' ? d.dev > 0 : d.dev < 0)), betterOff: [...sorted].reverse().filter((d) => Math.abs(d.dev) >= 1 && (m.sense === 'burden' ? d.dev < 0 : d.dev > 0)) };
  });
  const okCount = summary.filter((s) => s.ok).length;

  // Memorizado: los gráficos entran en un bucle si reciben un arreglo nuevo en cada render.
  const stackData = useMemo(
    () =>
      active.map((r) => ({
        name: r.shortName,
        ...Object.fromEntries(STACK.map((s) => [s.key, counters[r.id]?.[s.key] ?? 0])),
      })),
    [active, counters],
  );

  const cumulative = useMemo(
    () =>
      selected.map((m) => ({
        month: monthLabel(m).split(' ')[0].slice(0, 3),
        ...Object.fromEntries(
          active.map((r) => [r.shortName, valid.filter((s) => sel.has(s.date.slice(0, 7)) && s.date.slice(0, 7) <= m && s.actualResidentId === r.id).length]),
        ),
      })),
    [selected, valid, active, sel],
  );

  const toggle = (m: string) => {
    const next = new Set(picked ?? months);
    if (next.has(m)) next.delete(m);
    else next.add(m);
    setPicked(next.size === months.length ? null : next);
  };
  const preset = (fn: (m: string) => boolean) => {
    const next = new Set(months.filter(fn));
    setPicked(next.size === months.length ? null : next);
  };
  const isPreset = (fn: (m: string) => boolean) => months.every((m) => fn(m) === sel.has(m));
  const noJanFeb = (m: string) => !['01', '02'].includes(m.slice(5));
  const last3 = (m: string) => months.slice(-3).includes(m);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Reporte de reparto" subtitle="Cómo se vienen repartiendo las guardias, en el período que elijas. Todo con datos concretos." />

      <Card title="Período" subtitle="Tocá los meses para sumarlos o sacarlos del reporte.">
        <div className="flex flex-wrap gap-1.5 mb-2">
          {[
            { label: 'Todo', fn: () => true },
            { label: 'Sin enero ni febrero', fn: noJanFeb },
            { label: 'Últimos 3 meses', fn: last3 },
          ].map((p) => (
            <button
              key={p.label}
              onClick={() => preset(p.fn)}
              className={clsx(
                'px-3 py-1.5 rounded-full text-xs border',
                isPreset(p.fn) ? 'bg-accent text-accent-contrast border-accent' : 'border-border text-text-dim',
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
        </div>
        {monthsDiffer && (
          <p className="text-xs text-text-dim mt-2">
            En este período no todas tuvieron los mismos meses de guardia (vacaciones). Por eso todo se compara contra lo que{' '}
            <b>le toca a cada una</b> según los meses que trabajó, no contra el número bruto.
          </p>
        )}
      </Card>

      {loading ? (
        <p className="text-sm text-text-dim">Cargando…</p>
      ) : selected.length === 0 ? (
        <p className="text-sm text-text-dim">Elegí al menos un mes.</p>
      ) : (
        <>
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            <Kpi label="Guardias en el período" value={periodShifts.length} hint={`${selected.length} mes${selected.length === 1 ? '' : 'es'}`} />
            <Kpi
              label="¿Está parejo?"
              value={`${okCount}/${summary.length}`}
              hint={okCount === summary.length ? 'todo dentro de ±1 ✓' : 'aspectos parejos (±1)'}
            />
            <Kpi label="Pedidos aceptados" value={resolved.length ? `${accepted.length}/${resolved.length}` : '—'} hint={`${periodRequests.length - resolved.length} pendiente(s)`} />
            <Kpi label="Noches sin dormir" value={sinDormir} hint={`sobre ${reportes} guardia(s) con reporte`} />
          </div>

          <Card
            title="¿Está parejo?"
            subtitle="Para cada cosa: lo que le tocó a cada una contra lo que le tocaría si fuera perfectamente parejo. Está parejo si nadie se aleja más de 1."
          >
            <ul className="flex flex-col divide-y divide-border">
              {summary.map(({ m, devs, ok, worseOff, betterOff }) => {
                const vals = devs.map((d) => d.v);
                return (
                  <li key={m.key} className="py-2.5 flex flex-col gap-1">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium">
                          {ok ? '✅' : '⚠️'} {m.label}
                        </p>
                        <p className="text-xs text-text-dim">{m.explain}</p>
                      </div>
                      <span className="text-xs text-text-dim whitespace-nowrap tabular-nums">
                        {Math.min(...vals)}–{Math.max(...vals)}
                      </span>
                    </div>
                    {!ok && (
                      <p className="text-xs">
                        {worseOff.length > 0 && (
                          <span className="text-danger">
                            Le tocó peor a {people(worseOff)}
                          </span>
                        )}
                        {worseOff.length > 0 && betterOff.length > 0 && ' · '}
                        {betterOff.length > 0 && (
                          <span className="text-ok">
                            mejor a {people(betterOff)}
                          </span>
                        )}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card
            title="Detalle por persona"
            subtitle="Verde = le tocó mejor que lo parejo, rojo = peor (más intenso = más lejos). Pasá el dedo o el mouse por una celda para ver lo que le tocaría."
          >
            <PersonTable active={active} counters={counters} color={color} summary={summary} />
          </Card>

          <Card
            title="Rotación de findes"
            subtitle="Cada columna es un finde (por su sábado). Las letras dicen qué días trabajó: V viernes, S sábado, D domingo, y el feriado si es finde largo. Vacío = finde libre."
          >
            <WeekendGrid active={active} days={days} valid={valid} away={away} holidays={holidays} color={color} />
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="¿Qué días le tocan a cada una?" subtitle="Composición de las guardias por día de la semana">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={stackData} margin={BAR_MARGIN} barCategoryGap={12}>
                  <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                  <XAxis dataKey="name" tick={TICK} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={TICK} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={tooltipStyle} cursor={CURSOR} />
                  <Legend wrapperStyle={LEGEND_STYLE} itemSorter={stackSorter} />
                  {STACK.map((s, i) => (
                    <Bar
                      key={s.key}
                      dataKey={s.key}
                      name={s.label}
                      stackId="a"
                      fill={SERIES_VARS[i]}
                      stroke="var(--surface)"
                      strokeWidth={1}
                      radius={i === STACK.length - 1 ? [4, 4, 0, 0] : 0}
                      maxBarSize={40}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </Card>

            <Card title="Guardias acumuladas mes a mes" subtitle="Si las líneas se separan, alguien viene cargando más (en los meses elegidos)">
              {cumulative.length < 2 ? (
                <p className="text-sm text-text-dim py-10 text-center">Aparece cuando el período tiene al menos 2 meses.</p>
              ) : (
                <ResponsiveContainer width="100%" height={260}>
                  <LineChart data={cumulative} margin={LINE_MARGIN}>
                    <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                    <XAxis dataKey="month" tick={TICK} axisLine={false} tickLine={false} />
                    <YAxis allowDecimals={false} tick={TICK} axisLine={false} tickLine={false} />
                    <Tooltip contentStyle={tooltipStyle} />
                    <Legend wrapperStyle={LEGEND_STYLE} />
                    {active.map((r) => (
                      <Line key={r.id} type="monotone" dataKey={r.shortName} stroke={color(r.id)} strokeWidth={2} dot={DOT} />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              )}
            </Card>
          </div>

          <Card title="Cómo se cuenta cada cosa">
            <ul className="text-sm flex flex-col gap-1.5 list-disc pl-5">
              <li>
                <b>Lo parejo</b>: se suma lo de todas y se reparte según los meses que trabajó cada una (o según los findes que podía
                tener libres, para los findes). La diferencia entre lo que le tocó y eso es el “+1” o “−1” que ves.
              </li>
              <li>
                <b>Finde libre</b>: sin guardia viernes (a la noche), sábado ni domingo. Si trabaja solo el lunes o martes feriado de un
                finde largo, igual cuenta como finde libre.
              </li>
              <li>
                <b>Finde largo libre</b>: libre entero, desde la noche anterior hasta el último feriado. El finde XL (guardia el jueves
                antes de un finde largo) también cuenta.
              </li>
              <li>
                <b>Findes posibles</b>: los findes del período sin contar meses de vacaciones, Navidad ni Año Nuevo.
              </li>
              <li>
                <b>Jueves feliz</b>: guardia de jueves que deja libre el finde (hasta el día hábil). <b>Finde XL</b>: jueves antes de un
                finde largo.
              </li>
              <li>
                <b>Preferiado</b>: víspera de feriado; pesa como un sábado.
              </li>
              <li>
                <b>Descanso corto</b>: menos de 5 días desde la guardia anterior (aunque la anterior sea de otro mes).
              </li>
              <li>Las guardias cuentan para quien la hizo de verdad (si hubo un cambio, para quien la tomó).</li>
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}

type SummaryRow = { m: Metric; exp: Record<string, number> };

function heat(dev: number, sense: Sense) {
  if (Math.abs(dev) < 1) return undefined;
  const favorable = sense === 'benefit' ? dev > 0 : dev < 0;
  const pct = Math.round(14 + 26 * Math.min(1, (Math.abs(dev) - 1) / 2));
  return { background: `color-mix(in srgb, ${favorable ? 'var(--ok)' : 'var(--danger)'} ${pct}%, transparent)` };
}

function PersonTable({
  active,
  counters,
  color,
  summary,
}: {
  active: Resident[];
  counters: Record<string, EquityCounters>;
  color: (id: string) => string;
  summary: SummaryRow[];
}) {
  const expOf = (key: string, id: string) => summary.find((s) => s.m.key === key)!.exp[id];
  const metric = (key: string) => METRICS.find((m) => m.key === key)!;
  const groups: { title: string; cols: { label: string; title: string; key?: string; show: (c: EquityCounters) => string }[] }[] = [
    {
      title: 'Cantidad',
      cols: [
        { label: 'Meses', title: 'Meses con guardias en el período (sin vacaciones)', show: (c) => String(c.mesesDisponibles) },
        { label: 'Total', title: 'Guardias totales', key: 'total', show: (c) => String(c.totalGuardias) },
        {
          label: 'Por mes',
          title: 'Guardias por mes trabajado',
          show: (c) => (c.mesesDisponibles ? (c.totalGuardias / c.mesesDisponibles).toFixed(1) : '—'),
        },
      ],
    },
    {
      title: 'Días',
      cols: [
        { label: 'Lun–Mié', title: 'Lunes a miércoles', show: (c) => String(c.lunAMie) },
        { label: 'Jue', title: 'Jueves', show: (c) => String(c.jueves) },
        { label: 'Vie', title: 'Viernes', key: 'vie', show: (c) => String(c.viernes) },
        { label: 'Sáb', title: 'Sábados', key: 'sab', show: (c) => String(c.sabados) },
        { label: 'Dom', title: 'Domingos', key: 'dom', show: (c) => String(c.domingos) },
        { label: 'Fer', title: 'Feriados', key: 'fer', show: (c) => String(c.feriados) },
        { label: 'Pref', title: 'Preferiados (vísperas de feriado)', show: (c) => String(c.preferiados) },
      ],
    },
    {
      title: 'Compensación',
      cols: [
        { label: 'J. feliz', title: 'Jueves feliz', show: (c) => String(c.juevesFelices) },
        { label: 'XL', title: 'Finde XL', show: (c) => String(c.findesXL) },
        { label: 'Sáb s/comp', title: 'Sábados sin compensar', key: 'sabsin', show: (c) => String(c.sabadosSinCompensar) },
      ],
    },
    {
      title: 'Findes',
      cols: [
        { label: 'Libres', title: 'Findes libres de los posibles', key: 'libres', show: (c) => `${c.findesLibresA}/${c.findesPosibles}` },
        {
          label: 'Largos libres',
          title: 'Findes largos libres (con XL) de los findes largos posibles',
          key: 'largos',
          show: (c) => `${c.findesLibresLargos + c.findesXL}/${c.findesLargosPosibles}`,
        },
        { label: 'Seguidos', title: 'Findes trabajados en semanas seguidas', key: 'seguidos', show: (c) => String(c.findesSeguidos) },
      ],
    },
    {
      title: 'Descanso',
      cols: [
        { label: 'Mín', title: 'Menor distancia entre dos guardias (días)', show: (c) => (c.distanciaMinima === null ? '—' : String(c.distanciaMinima)) },
        { label: 'Prom', title: 'Distancia promedio entre guardias (días)', show: (c) => (c.distanciaPromedio === null ? '—' : c.distanciaPromedio.toFixed(1)) },
        { label: 'Cortos', title: 'Guardias con menos de 5 días desde la anterior', key: 'cortos', show: (c) => String(c.descansosCortos) },
        { label: 'Sin dormir', title: 'Guardias reportadas sin dormir', show: (c) => String(c.sinDormir) },
      ],
    },
  ];
  return (
    <div className="overflow-x-auto -mx-1 px-1">
      <table className="w-full text-sm min-w-[900px] border-separate border-spacing-0.5">
        <thead>
          <tr className="text-[11px] text-text-dim">
            <th />
            {groups.map((g) => (
              <th key={g.title} colSpan={g.cols.length} className="font-medium pt-1 border-b border-border">
                {g.title}
              </th>
            ))}
          </tr>
          <tr className="text-xs text-text-dim">
            <th className="text-left font-medium p-1.5">R1</th>
            {groups.flatMap((g) =>
              g.cols.map((c) => (
                <th key={g.title + c.label} className="font-medium p-1.5 text-right whitespace-nowrap" title={c.title}>
                  {c.label}
                </th>
              )),
            )}
          </tr>
        </thead>
        <tbody>
          {active.map((r) => {
            const c = counters[r.id];
            if (!c) return null;
            return (
              <tr key={r.id}>
                <td className="p-1.5 whitespace-nowrap">
                  <span className="flex items-center gap-2 font-medium">
                    <Dot color={color(r.id)} />
                    {r.shortName}
                  </span>
                </td>
                {groups.flatMap((g) =>
                  g.cols.map((col) => {
                    const m = col.key ? metric(col.key) : null;
                    const dev = m ? m.value(c) - expOf(m.key, r.id) : 0;
                    return (
                      <td
                        key={g.title + col.label}
                        className="p-1.5 text-right tabular-nums rounded-md whitespace-nowrap"
                        style={m ? heat(dev, m.sense) : undefined}
                        title={m ? `${col.title}: ${m.value(c)} · parejo sería ${fmt(expOf(m.key, r.id))}` : col.title}
                      >
                        {col.show(c)}
                      </td>
                    );
                  }),
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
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
  days: { date: string; weekday: number }[];
  valid: { date: string; actualResidentId: string }[];
  away: Record<string, Set<string>>;
  holidays: Set<string>;
  color: (id: string) => string;
}) {
  const isHoliday = (d: string) => holidays.has(d);
  const weekends = days
    .filter((d) => d.weekday === 5)
    .map((d) => {
      const block = weekendBlock(d.date, isHoliday);
      const fri = addDaysISO(d.date, -1);
      const span = [...new Set([fri, block.eve, ...block.days])].sort();
      return { sat: d.date, span, special: isSpecialHolidayBlock(block), long: block.long };
    });
  const busy = new Map<string, Set<string>>();
  for (const s of valid) (busy.get(s.actualResidentId) ?? busy.set(s.actualResidentId, new Set()).get(s.actualResidentId)!).add(s.date);

  if (weekends.length === 0) return <p className="text-sm text-text-dim">No hay findes en el período.</p>;
  return (
    <div className="overflow-x-auto -mx-1 px-1">
      <table className="text-xs border-separate border-spacing-0.5">
        <thead>
          <tr className="text-text-dim">
            <th className="text-left font-medium p-1 sticky left-0 bg-surface">R1</th>
            {weekends.map((w) => (
              <th key={w.sat} className="font-medium p-1 whitespace-nowrap" title={w.special ? 'Navidad / Año Nuevo: no cuenta' : w.long ? 'Finde largo' : ''}>
                {Number(w.sat.slice(8))}/{Number(w.sat.slice(5, 7))}
                {w.special ? ' 🎄' : w.long ? ' 🇦🇷' : ''}
              </th>
            ))}
            <th className="font-medium p-1 whitespace-nowrap">Sáb</th>
            <th className="font-medium p-1 whitespace-nowrap">Libres</th>
          </tr>
        </thead>
        <tbody>
          {active.map((r) => {
            const mine = busy.get(r.id) ?? new Set<string>();
            let sats = 0;
            let free = 0;
            return (
              <tr key={r.id}>
                <td className="p-1 whitespace-nowrap sticky left-0 bg-surface">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Dot color={color(r.id)} />
                    {r.shortName}
                  </span>
                </td>
                {weekends.map((w) => {
                  if (away[r.id]?.has(w.sat.slice(0, 7))) {
                    return (
                      <td key={w.sat} className="p-1 text-center text-text-dim bg-surface-2 rounded" title="Vacaciones">
                        vac
                      </td>
                    );
                  }
                  const worked = w.span.filter((d) => mine.has(d));
                  if (mine.has(w.sat)) sats++;
                  const letters = worked
                    .map((d) => (holidays.has(d) && isoWeekday(d) < 4 ? 'F' : WD_LETTER[isoWeekday(d)]))
                    .join('');
                  // Libre si no trabajó vie, sáb ni dom (como en el resto de la app).
                  const isFree = !w.special && ![addDaysISO(w.sat, -1), w.sat, addDaysISO(w.sat, 1)].some((d) => mine.has(d));
                  if (isFree) free++;
                  return (
                    <td
                      key={w.sat}
                      className={clsx(
                        'p-1 text-center rounded min-w-[2rem] font-semibold',
                        w.special && 'opacity-50',
                        worked.length ? 'text-white' : '',
                      )}
                      style={worked.length ? { background: color(r.id) } : isFree ? { background: 'var(--ok-soft)' } : undefined}
                      title={worked.length ? `Trabajó: ${worked.join(', ')}` : 'Finde libre'}
                    >
                      {letters}
                    </td>
                  );
                })}
                <td className="p-1 text-center tabular-nums font-medium">{sats}</td>
                <td className="p-1 text-center tabular-nums font-medium">{free}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-[11px] text-text-dim mt-1.5">
        🇦🇷 finde largo · 🎄 Navidad / Año Nuevo (no cuenta) · vac = vacaciones · F = feriado. Si una misma persona aparece con S muy
        seguido, no se están rotando los sábados.
      </p>
    </div>
  );
}

function Kpi({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="bg-surface border border-border rounded-2xl px-4 py-3">
      <p className="text-xs text-text-dim">{label}</p>
      <p className="text-2xl font-semibold mt-1">{value}</p>
      {hint && <p className="text-xs text-text-dim mt-0.5">{hint}</p>}
    </div>
  );
}
