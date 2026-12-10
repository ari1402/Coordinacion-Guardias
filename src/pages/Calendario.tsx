import clsx from 'clsx';
import { deleteDoc, doc, setDoc, updateDoc } from 'firebase/firestore';
import { useMemo, useState } from 'react';
import Badge from '../components/Badge';
import RequestTypeBadge from '../components/RequestTypeBadge';
import { Dot, Modal, MonthNav, PageHeader, ResidentChip, btnSecondary } from '../components/ui';
import { useAuthContext } from '../context/AuthContext';
import { db } from '../firebase';
import {
  useAllShifts,
  useCalendarData,
  useEvents,
  useMonthGuardiasActivity,
  useRaffles,
  useRequests,
  useResidents,
  useResidentsById,
  useRotations,
} from '../hooks/data';
import { eventEmoji } from '../components/Eventos';
import { useColors } from '../hooks/useColors';
import { useMonth } from '../hooks/useMonth';
import { isBirthday } from '../lib/birthdays';
import { resolveMonth, shortDateLabel, todayISO } from '../lib/dates';
import { logActivity } from '../lib/activity';
import { DEFAULT_DISABLED_NOTE, disableSlot, enableSlot } from '../lib/disableSlot';
import { buildSlots } from '../lib/generator';
import ExportMonthModal from '../components/ExportMonthModal';
import { NextDaysCells, NextMonthLabel, PrevDayCell, PrevMonthLabel, prevTailDates } from '../components/PrevDays';
import { PrivateNotesCard } from '../components/PrivateNotes';
import { LEGEND, TAG_EMOJI, TAG_LABEL, dayBgClass } from '../lib/labels';
import type { CamadaEvent, GuardiaRequest, Resident, ResolvedDay, Shift, ShiftStatus } from '../types';
import { WEEKDAY_SHORT, requestIntent, requesterName, requestShiftDates } from '../types';

export default function Calendario() {
  const { resident: me, isAdmin } = useAuthContext();
  const { monthKey, next, prev } = useMonth();
  const { storedDays, monthConfigs, loading: lc } = useCalendarData();
  const { shifts, loading: ls } = useAllShifts();
  const { residents } = useResidents();
  const { requests } = useRequests();
  const { raffles } = useRaffles();
  const { events } = useEvents();
  const eventsOn = (date: string) => events.filter((e) => e.dates.includes(date));
  const byId = useResidentsById(residents);
  const color = useColors(residents);
  const [selected, setSelected] = useState<string | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  const [exporting, setExporting] = useState(false);
  const { rotations } = useRotations();

  const days = useMemo(() => resolveMonth(monthKey, storedDays, monthConfigs), [monthKey, storedDays, monthConfigs]);
  const today = todayISO();
  const shiftsByDate = useMemo(() => {
    const m = new Map<string, Shift[]>();
    for (const s of shifts) if (s.date.startsWith(monthKey)) m.set(s.date, [...(m.get(s.date) ?? []), s]);
    for (const list of m.values()) list.sort((a, b) => a.slotIndex - b.slotIndex);
    return m;
  }, [shifts, monthKey]);
  const pendingRaffleDates = useMemo(
    () => new Set(raffles.filter((r) => r.status === 'pendiente' && !r.ignored && r.linkedSlot).map((r) => r.linkedSlot!.date)),
    [raffles],
  );
  const myMonthShifts = shifts.filter((s) => s.actualResidentId === me?.id && s.date.startsWith(monthKey));
  const selectedDay = selected ? days.find((d) => d.date === selected) : undefined;

  return (
    <div>
      <PageHeader
        title="Calendario"
        subtitle={`${myMonthShifts.length} guardia(s) tuya(s) este mes`}
        actions={
          <>
            <label className="flex items-center gap-2 text-sm text-text-dim">
              <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
              Resaltar las mías
            </label>
            <button className={btnSecondary} onClick={() => setExporting(true)} title="Excel del mes, calendario del grupo o tus guardias">
              📥 Exportar
            </button>
            <MonthNav monthKey={monthKey} prev={prev} next={next} />
          </>
        }
      />

      <PrivateNotesCard month={monthKey} className="mb-4" />

      {lc || ls ? (
        <p className="text-sm text-text-dim">Cargando…</p>
      ) : (
        <>
          <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
            {[0, 1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="text-center text-xs text-text-dim font-medium py-1">
                {WEEKDAY_SHORT[i as 0]}
              </div>
            ))}
            <PrevMonthLabel monthKey={monthKey} />
            {prevTailDates(monthKey).map((d) => (
              <PrevDayCell
                key={d}
                date={d}
                people={shifts.filter((s) => s.date === d && s.status !== 'cancelada').sort((a, b) => a.slotIndex - b.slotIndex).map((s) => s.actualResidentId)}
                name={(id) => byId.get(id)?.shortName ?? '?'}
                color={color}
                className="min-h-[52px] sm:min-h-[64px]"
              />
            ))}
            {days.map((day) => {
              const list = shiftsByDate.get(day.date) ?? [];
              const bdays = residents.filter((r) => isBirthday(day.date, r));
              const mine = list.some((s) => s.actualResidentId === me?.id);
              const missing = day.requiredR1 - list.length;
              return (
                <button
                  key={day.id}
                  onClick={() => setSelected(day.date)}
                  className={clsx(
                    'border rounded-xl p-1 sm:p-1.5 text-left flex flex-col gap-1 min-h-[64px] sm:min-h-[84px] transition-all hover:ring-2 hover:ring-accent/60',
                    dayBgClass(day),
                    day.date === today ? 'border-accent ring-2 ring-accent' : 'border-border',
                    onlyMine && !mine && 'opacity-40',
                  )}
                >
                  <span className="flex items-center justify-between text-xs">
                    <span className={clsx('font-semibold', day.date === today && 'text-accent')}>
                      {Number(day.date.slice(8))}
                    </span>
                    <span>
                      {day.tags.map((t) => TAG_EMOJI[t]).filter(Boolean).join('')}
                      {eventsOn(day.date).map(eventEmoji).join('')}
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-0.5">
                    {list.map((s) => (
                      <ResidentChip
                        key={s.id}
                        size="xs"
                        name={byId.get(s.actualResidentId)?.shortName ?? '?'}
                        color={color(s.actualResidentId)}
                      />
                    ))}
                    {pendingRaffleDates.has(day.date) && <span className="text-[10px]">🎲</span>}
                    {missing > 0 && list.length > 0 && <span className="text-[10px] text-danger">+{missing}</span>}
                  </span>
                  {bdays.length > 0 && <span className="text-[10px] truncate">🎂 {bdays.map((b) => b.shortName).join(', ')}</span>}
                </button>
              );
            })}
            <NextMonthLabel monthKey={monthKey} />
            <NextDaysCells
              monthKey={monthKey}
              assignments={shifts
                .filter((s) => s.status !== 'cancelada')
                .sort((a, b) => a.slotIndex - b.slotIndex)
                .map((s) => ({ date: s.date, residentId: s.actualResidentId }))}
              name={(id) => byId.get(id)?.shortName ?? '?'}
              color={color}
              className="min-h-[52px] sm:min-h-[64px]"
            />
          </div>
          <div className="flex flex-wrap gap-1.5 mt-3 text-xs text-text-dim">
            {LEGEND.map((l) => (
              <span key={l.label} className={clsx(l.cls, 'px-2 py-1 rounded-md border border-border')}>
                {l.label}
              </span>
            ))}
            <span className="px-2 py-1">🎂 cumpleaños · 🎲 sorteo pendiente · 🎓 evento (AAARBA, cursos) · 🚫 la toma otra persona</span>
          </div>
          <MonthHistory monthKey={monthKey} byId={byId} />
        </>
      )}

      {exporting && (
        <ExportMonthModal
          input={{ monthKey, days, shifts, residents, rotations, events, holidayDates: storedDays.filter((d) => d.isHoliday).map((d) => d.date) }}
          meId={me?.id}
          onClose={() => setExporting(false)}
        />
      )}

      {selectedDay && (
        <DayModal
          day={selectedDay}
          shifts={shiftsByDate.get(selectedDay.date) ?? []}
          onClose={() => setSelected(null)}
          isAdmin={isAdmin}
          residents={residents}
          byId={byId}
          color={color}
          requests={requests.filter((r) => requestShiftDates(r).includes(selectedDay.date))}
          monthKey={monthKey}
          events={eventsOn(selectedDay.date)}
        />
      )}
    </div>
  );
}

function DayModal({
  day,
  shifts,
  onClose,
  isAdmin,
  residents,
  byId,
  color,
  requests,
  events,
  monthKey,
}: {
  monthKey: string;
  day: ResolvedDay;
  shifts: Shift[];
  onClose: () => void;
  isAdmin: boolean;
  residents: Resident[];
  byId: Map<string, Resident>;
  color: (id: string) => string;
  requests: GuardiaRequest[];
  events: CamadaEvent[];
}) {
  const { resident: me } = useAuthContext();
  const [busy, setBusy] = useState(false);
  const bdays = residents.filter((r) => isBirthday(day.date, r));
  const now = () => new Date().toISOString();

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      alert(`No se pudo guardar: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  const name = (id: string) => byId.get(id)?.shortName ?? id;
  const where = `${shortDateLabel(day.date)}`;

  const assign = (s: Shift, residentId: string) =>
    run(async () => {
      await updateDoc(doc(db, 'shifts', s.id), { assignedResidentId: residentId, actualResidentId: residentId, updatedAt: now() });
      await logActivity({
        entity: 'guardias',
        month: monthKey,
        summary: `Editó a mano la guardia del ${where}`,
        changes: [`${name(s.actualResidentId)} → ${name(residentId)}`],
      });
    });
  // Cualquiera del grupo: cambia quién la hace (queda "era de …" y va al historial).
  const change = (s: Shift, residentId: string) => {
    if (residentId === s.actualResidentId) return;
    if (!confirm(`¿Cambiar la guardia del ${where}: ${name(s.actualResidentId)} → ${name(residentId)}?\n\nLo ven todos y queda en el historial.`)) return;
    run(async () => {
      await updateDoc(doc(db, 'shifts', s.id), { actualResidentId: residentId, updatedAt: now(), editedBy: me!.id });
      await logActivity({
        entity: 'guardias',
        month: monthKey,
        summary: `Cambió la guardia del ${where}`,
        changes: [`${name(s.actualResidentId)} → ${name(residentId)}`],
      });
    });
  };
  const setStatus = (s: Shift, status: ShiftStatus) =>
    run(async () => {
      await updateDoc(doc(db, 'shifts', s.id), { status, updatedAt: now() });
      await logActivity({
        entity: 'guardias',
        summary: `Cambió el estado de la guardia del ${where} (${name(s.actualResidentId)})`,
        changes: [`Estado: ${s.status} → ${status}`],
      });
    });
  const remove = (s: Shift) => {
    if (!confirm('¿Borrar esta guardia del cronograma publicado?')) return;
    run(async () => {
      await deleteDoc(doc(db, 'shifts', s.id));
      await logActivity({ entity: 'guardias', summary: `Borró la guardia del ${where}`, changes: [`${name(s.actualResidentId)} → —`] });
    });
  };
  const disabled = day.disabledSlots ?? [];
  const usedSlots = new Set([...shifts.map((s) => s.slotIndex), ...disabled]);
  const freeSlots = buildSlots([day]).map((s) => s.slotIndex).filter((i) => !usedSlots.has(i));
  const askNote = () => {
    const note = prompt('¿Quién la toma? (queda como nota del día)', DEFAULT_DISABLED_NOTE);
    return note === null ? null : note.trim() || DEFAULT_DISABLED_NOTE;
  };
  const disable = (slotIndex: number, s?: Shift) => {
    const note = askNote();
    if (note !== null) run(() => disableSlot(day, slotIndex, note, s, name));
  };
  const add = () => {
    let slotIndex = 0;
    while (usedSlots.has(slotIndex)) slotIndex++;
    const id = `${day.date}_${slotIndex}`;
    const first = residents.find((r) => r.active)!;
    return run(async () => {
      await setDoc(doc(db, 'shifts', id), {
        id,
        date: day.date,
        slotIndex,
        assignedResidentId: first.id,
        actualResidentId: first.id,
        status: day.date < todayISO() ? 'realizada' : 'programada',
        createdAt: now(),
      });
      await logActivity({ entity: 'guardias', summary: `Agregó un R1 a la guardia del ${where}`, changes: [`— → ${name(first.id)}`] });
    });
  };

  return (
    <Modal open onClose={onClose} title={shortDateLabel(day.date)}>
      <div className="flex flex-wrap gap-1.5 mb-3">
        {day.holidayName && <Badge tone="critical">🇦🇷 {day.holidayName}</Badge>}
        {day.tags
          .filter((t) => TAG_LABEL[t] && t !== 'feriado')
          .map((t) => (
            <Badge key={t}>{TAG_LABEL[t]}</Badge>
          ))}
        <Badge tone="info">R1 requeridos: {day.requiredR1}</Badge>
        {disabled.length > 0 && <Badge>🚫 {disabled.length} la toma otra persona</Badge>}
      </div>
      {day.notes && <p className="text-sm bg-surface-2 rounded-lg p-2 mb-3">{day.notes}</p>}
      {bdays.length > 0 && <p className="text-sm mb-3">🎂 Cumple {bdays.map((b) => b.name).join(' y ')}</p>}
      {events.map((e) => (
        <p key={e.id} className="text-sm mb-3">
          {eventEmoji(e)} {e.title}
          {e.notes && <span className="text-text-dim"> · {e.notes}</span>}
        </p>
      ))}

      <h3 className="text-xs font-medium text-text-dim uppercase tracking-wide mb-2">De guardia</h3>
      {!isAdmin && shifts.some((s) => s.status === 'programada') && (
        <p className="text-xs text-text-dim mb-2">Podés cambiar quién la hace: se guarda para todos y queda en el historial del mes.</p>
      )}
      <ul className="flex flex-col gap-2 mb-4">
        {shifts.map((s) => (
          <li key={s.id} className="flex items-center gap-2 text-sm flex-wrap">
            <Dot color={color(s.actualResidentId)} />
            {isAdmin ? (
              <select
                value={s.actualResidentId}
                disabled={busy}
                onChange={(e) => assign(s, e.target.value)}
                className="bg-surface-2 border border-border rounded-lg px-2 py-1 text-sm"
              >
                {residents.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            ) : s.status === 'programada' ? (
              <select
                value={s.actualResidentId}
                disabled={busy}
                onChange={(e) => change(s, e.target.value)}
                className="bg-surface-2 border border-border rounded-lg px-2 py-1 text-sm"
                aria-label="Quién hace la guardia"
              >
                {residents
                  .filter((r) => r.active || r.id === s.actualResidentId)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
              </select>
            ) : (
              <span className="font-medium">{byId.get(s.actualResidentId)?.name}</span>
            )}
            {s.assignedResidentId !== s.actualResidentId && (
              <span className="text-xs text-text-dim">(cambio: era de {byId.get(s.assignedResidentId)?.shortName})</span>
            )}
            {s.slept === false && <Badge tone="critical">no durmió</Badge>}
            {isAdmin && (
              <>
                <select
                  value={s.status}
                  disabled={busy}
                  onChange={(e) => setStatus(s, e.target.value as ShiftStatus)}
                  className="bg-surface-2 border border-border rounded-lg px-2 py-1 text-xs"
                >
                  <option value="programada">programada</option>
                  <option value="realizada">realizada</option>
                  <option value="cancelada">cancelada</option>
                </select>
                <button onClick={() => remove(s)} disabled={busy} className="text-xs text-danger underline">
                  borrar
                </button>
                <button
                  onClick={() => disable(s.slotIndex, s)}
                  disabled={busy}
                  className="text-xs text-text-dim underline"
                  title="Esta guardia no la hace un R1 (la toma un residente mayor, por ejemplo)"
                >
                  🚫 la toma otra persona
                </button>
              </>
            )}
          </li>
        ))}
        {shifts.length === 0 && <li className="text-sm text-text-dim">Nadie asignado.</li>}
      </ul>
      {disabled.length > 0 && (
        <ul className="flex flex-col gap-1.5 mb-4">
          {disabled.map((i) => (
            <li key={i} className="text-sm flex items-center gap-2 flex-wrap text-text-dim">
              <span>🚫 {day.disabledNote || DEFAULT_DISABLED_NOTE}</span>
              {isAdmin && (
                <button onClick={() => run(() => enableSlot(day, i))} disabled={busy} className="text-xs underline">
                  volver a habilitar
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {isAdmin && (
        <div className="flex gap-2 flex-wrap mb-4">
          <button onClick={add} disabled={busy} className={btnSecondary}>
            + Agregar R1 a este día
          </button>
          {freeSlots.length > 0 && (
            <button onClick={() => disable(freeSlots[0])} disabled={busy} className={btnSecondary}>
              🚫 Deshabilitar un lugar libre
            </button>
          )}
        </div>
      )}

      {requests.length > 0 && (
        <>
          <h3 className="text-xs font-medium text-text-dim uppercase tracking-wide mb-2">Pedidos para este día</h3>
          <ul className="flex flex-col gap-1.5">
            {requests.map((r) => (
              <li key={r.id} className="text-sm flex items-center gap-2 flex-wrap">
                <RequestTypeBadge type={r.type} />
                <span className="font-medium">{requesterName(r, byId)}</span>
                <span className="text-text-dim">
                  {requestIntent(r) === 'off' ? 'no puede/no quiere' : requestIntent(r) === 'on' ? 'quiere esta guardia' : 'la quiere para tener el posguardia'}
                </span>
                {r.status !== 'pendiente' && <Badge>{r.status}</Badge>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}

/** Cambios de guardias del mes: los ve todo el grupo. */
function MonthHistory({ monthKey, byId }: { monthKey: string; byId: Map<string, Resident> }) {
  const { activity } = useMonthGuardiasActivity(monthKey);
  const [all, setAll] = useState(false);
  if (activity.length === 0) return null;
  const list = all ? activity : activity.slice(0, 8);
  const when = (iso: string) =>
    new Date(iso).toLocaleString('es-AR', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <section className="mt-5 rounded-xl border border-border bg-surface p-3">
      <h2 className="text-sm font-semibold mb-2">🕓 Cambios de este mes</h2>
      <ul className="flex flex-col gap-2 text-sm">
        {list.map((a) => (
          <li key={a.id} className="flex flex-col">
            <span>
              <span className="text-text-dim text-xs">{when(a.at)} · </span>
              <b>{byId.get(a.by)?.shortName ?? '¿?'}</b> {a.summary.charAt(0).toLowerCase() + a.summary.slice(1)}
            </span>
            {a.changes && a.changes.length > 0 && (
              <span className="text-xs text-text-dim [overflow-wrap:anywhere]">
                {a.changes.slice(0, 6).join(' · ')}
                {a.changes.length > 6 && ` · y ${a.changes.length - 6} más`}
              </span>
            )}
          </li>
        ))}
      </ul>
      {activity.length > 8 && (
        <button onClick={() => setAll(!all)} className="mt-2 text-xs underline text-text-dim">
          {all ? 'Ver menos' : `Ver los ${activity.length}`}
        </button>
      )}
    </section>
  );
}
