import { describe, expect, it } from 'vitest';
import type { CalendarDay, GuardiaRequest, MonthConfig, Resident } from '../types';
import { DEFAULT_RULES, addDaysISO, effectiveMonthConfig, hasTag, isFiestaDay, protectingThursday, resolveMonth } from './dates';
import { evaluateDraft, generateOptions, priorFromCounters, slotKey, suggestReplacements } from './generator';
import { secureShuffle } from './random';
import { upcomingBirthdays } from './birthdays';
import { buildBreakdown } from './breakdown';
import { computeEquityCounters } from './equity';

const residents: Resident[] = [
  ['ana', 'Ana', '03-21'],
  ['bruno', 'Bruno', undefined],
  ['caro', 'Caro', '08-15'],
  ['dani', 'Dani', '05-30'],
  ['eli', 'Eli', '01-05'],
  ['fede', 'Fede', '01-05'],
  ['gabi', 'Gabi', '06-20'],
].map(([id, shortName, birthday]) => ({
  id: id!,
  name: shortName!,
  shortName: shortName!,
  email: `${id}@x.org`,
  role: 'resident',
  active: true,
  birthday,
}));

const holidays: CalendarDay[] = [
  { id: '2026-10-12', date: '2026-10-12', isHoliday: true },
  { id: '2026-11-09', date: '2026-11-09', isHoliday: true },
  { id: '2026-11-10', date: '2026-11-10', isHoliday: true },
  { id: '2026-11-23', date: '2026-11-23', isHoliday: true },
  { id: '2026-11-03', date: '2026-11-03', isHoliday: false, requiredR1Override: 0 },
];

const configs: MonthConfig[] = [
  { id: '2026-10', weekdayRequirements: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 } },
  { id: '2027-03', weekdayRequirements: { mon: 0, tue: 2, wed: 0, thu: 2, fri: 2, sat: 2, sun: 2 } },
];

function req(partial: Partial<GuardiaRequest>): GuardiaRequest {
  return {
    id: Math.random().toString(36),
    residentId: 'ana',
    type: 'pedido_fuerte',
    dates: [],
    reason: '',
    status: 'pendiente',
    createdAt: '',
    ...partial,
  };
}

describe('calendario', () => {
  it('arma un mes completo aunque no haya días cargados', () => {
    const nov = resolveMonth('2026-11', holidays, configs);
    expect(nov).toHaveLength(30);
    expect(nov.find((d) => d.date === '2026-11-03')!.requiredR1).toBe(0);
  });

  it('reproduce las etiquetas de octubre: finde XL el 8, preferiado el 11', () => {
    const oct = resolveMonth('2026-10', holidays, configs);
    expect(hasTag(oct.find((d) => d.date === '2026-10-08')!, 'finde_xl')).toBe(true);
    expect(hasTag(oct.find((d) => d.date === '2026-10-11')!, 'preferiado')).toBe(true);
    expect(hasTag(oct.find((d) => d.date === '2026-10-15')!, 'jueves_feliz')).toBe(true);
  });

  it('un jueves feriado (24/12, 31/12) no es jueves feliz', () => {
    const fer = (date: string) => ({ id: date, date, isHoliday: true });
    const dic = resolveMonth('2026-12', [...holidays, fer('2026-12-24'), fer('2026-12-31')], configs);
    for (const date of ['2026-12-24', '2026-12-31']) expect(hasTag(dic.find((d) => d.date === date)!, 'jueves_feliz')).toBe(false);
    expect(hasTag(dic.find((d) => d.date === '2026-12-17')!, 'jueves_feliz')).toBe(true);
  });

  it('el preferiado de un bloque es el día anterior al inicio (8/11, no el 9)', () => {
    const nov = resolveMonth('2026-11', holidays, configs);
    expect(hasTag(nov.find((d) => d.date === '2026-11-08')!, 'preferiado')).toBe(true);
    expect(hasTag(nov.find((d) => d.date === '2026-11-09')!, 'preferiado')).toBe(false);
    expect(hasTag(nov.find((d) => d.date === '2026-11-05')!, 'finde_xl')).toBe(true);
  });

  it('las reglas se heredan del último mes configurado', () => {
    expect(effectiveMonthConfig('2027-05', configs).weekdayRequirements.tue).toBe(2);
    expect(effectiveMonthConfig('2027-05', configs).inheritedFrom).toBe('2027-03');
    expect(effectiveMonthConfig('2026-12', configs).weekdayRequirements.tue).toBe(1);
  });
});

describe('generador', () => {
  const nov = resolveMonth('2026-11', holidays, configs);
  const base = { days: nov, residents, requests: [], rules: DEFAULT_RULES };

  it('cubre todo noviembre sin problemas duros y parejo', () => {
    const [opt] = generateOptions(base, { seed: 1, profiles: ['equidad'] });
    expect(opt.slots).toHaveLength(29);
    expect(opt.slots.every((s) => s.residentId)).toBe(true);
    expect(opt.evaluation.summary.hardCount).toBe(0);
    expect(opt.evaluation.summary.maxDiff).toBeLessThanOrEqual(1);
    expect(opt.evaluation.summary.minGap).toBeGreaterThanOrEqual(4);
  });

  it('no pone guardia el cumpleaños ni el día anterior', () => {
    const res = residents.map((r) => (r.id === 'bruno' ? { ...r, birthday: '11-14' } : r));
    const [opt] = generateOptions({ ...base, residents: res }, { seed: 2, profiles: ['equidad'] });
    const bruno = opt.slots.filter((s) => s.residentId === 'bruno').map((s) => s.date);
    expect(bruno).not.toContain('2026-11-13');
    expect(bruno).not.toContain('2026-11-14');
  });

  it('no asigna a quien está de vacaciones por carril', () => {
    const unavailable = ['fede', 'eli', 'dani'].map((residentId) => ({
      residentId,
      dates: nov.map((d) => d.date),
      reason: 'Vacaciones',
    }));
    const [opt] = generateOptions({ ...base, unavailable }, { seed: 5, profiles: ['equidad'] });
    const used = new Set(opt.slots.map((s) => s.residentId));
    for (const id of ['fede', 'eli', 'dani']) expect(used.has(id)).toBe(false);
    expect(opt.slots.every((s) => s.residentId)).toBe(true);
    expect(opt.evaluation.issues.filter((i) => i.code === 'no_disponible')).toHaveLength(0);
  });

  it('una guardia deshabilitada (la toma un R mayor) no se asigna ni falta', () => {
    const stored: CalendarDay[] = [
      ...holidays,
      { id: '2026-11-05', date: '2026-11-05', isHoliday: false, disabledSlots: [0], disabledNote: 'R2' },
      { id: '2026-11-06', date: '2026-11-06', isHoliday: false, requiredR1Override: 2, disabledSlots: [0] },
    ];
    const days = resolveMonth('2026-11', stored, configs);
    const d5 = days.find((d) => d.date === '2026-11-05')!;
    expect(d5.requiredR1).toBe(0);
    expect(hasTag(d5, 'r_mayores')).toBe(true);
    const [opt] = generateOptions({ ...base, days }, { seed: 6, profiles: ['equidad'] });
    expect(opt.slots.some((s) => s.date === '2026-11-05')).toBe(false);
    expect(opt.slots.filter((s) => s.date === '2026-11-06').map((s) => s.slotIndex)).toEqual([1]);
    expect(opt.evaluation.summary.uncovered).toBe(0);
  });

  it('quien tiene sábado en el mes tiene un jueves feliz (o finde XL)', () => {
    const sats = nov.filter((d) => d.weekday === 5);
    expect(sats.filter((d) => hasTag(d, 'sabado_finde_largo')).map((d) => d.date)).toEqual(['2026-11-07', '2026-11-21']);
    for (const seed of [41, 42, 43]) {
      const [opt] = generateOptions(base, { seed, profiles: ['equidad'] });
      const at = (d: string) => opt.slots.find((s) => s.date === d)?.residentId;
      const good = new Set(nov.filter((d) => hasTag(d, 'jueves_feliz') || hasTag(d, 'finde_xl')).map((d) => at(d.date)));
      for (const sat of sats) expect(good.has(at(sat.date))).toBe(true);
      expect(opt.evaluation.issues.filter((i) => i.code === 'sabado_sin_jueves')).toHaveLength(0);
    }
  });

  it('los feriados van por turnos: nadie repite hasta que todas tengan uno', () => {
    const feriados = nov.filter((d) => d.isHoliday).map((d) => d.date);
    expect(feriados).toEqual(['2026-11-09', '2026-11-10', '2026-11-23']);
    const prior = Object.fromEntries(
      residents.map((r) => [
        r.id,
        { ...priorFromCounters(undefined), total: 8, sabPref: 2, feriado: 1, findeTotal: 3, xl: 1, jueves: 1, lastShiftDate: '2026-10-20' },
      ]),
    );
    // Dani, Gabi y Eli todavía no hicieron feriado.
    for (const id of ['dani', 'gabi', 'eli']) prior[id] = { ...prior[id], feriado: 0 };
    for (const seed of [51, 52, 53]) {
      const [opt] = generateOptions({ ...base, prior }, { seed, profiles: ['equidad'] });
      const got = feriados.map((d) => opt.slots.find((s) => s.date === d)?.residentId).sort();
      expect(got).toEqual(['dani', 'eli', 'gabi']);
      expect(opt.evaluation.issues.some((i) => i.code === 'feriado_turno')).toBe(false);
    }
  });

  it('el finde XL va por turnos: primero quien todavía no tuvo, aunque otra tenga más carga', () => {
    // (entre quienes empatan en el turno, el orden es al azar)
    const xlDays = ['2026-11-05', '2026-11-19'];
    const prior = Object.fromEntries(
      residents.map((r) => [
        r.id,
        { ...priorFromCounters(undefined), total: 8, sabPref: 2, feriado: 1, findeTotal: 3, xl: 1, jueves: 1, lastShiftDate: '2026-10-20' },
      ]),
    );
    // Bruno e Caro todavía no tuvieron XL; Fede viene con mucha carga pero ya tuvo.
    prior.bruno = { ...prior.bruno, xl: 0 };
    prior.caro = { ...prior.caro, xl: 0 };
    prior.fede = { ...prior.fede, total: 11, sabPref: 4, feriado: 2 };
    for (const seed of [21, 22]) {
      const [opt] = generateOptions({ ...base, prior }, { seed, profiles: ['equidad'] });
      const got = xlDays.map((d) => opt.slots.find((s) => s.date === d)?.residentId).sort();
      expect(got).toEqual(['bruno', 'caro']);
      expect(opt.evaluation.issues.some((i) => i.code === 'finde_xl_turno')).toBe(false);
    }
    // Si Bruno no puede ese finde, el turno pasa: no se le "fuerza" el XL.
    const requests = [req({ residentId: 'bruno', type: 'bloqueo', dates: ['2026-11-05', '2026-11-19'] })];
    const [opt] = generateOptions({ ...base, prior, requests }, { seed: 23, profiles: ['equidad'] });
    expect(xlDays.map((d) => opt.slots.find((s) => s.date === d)?.residentId)).toContain('caro');
    expect(opt.evaluation.summary.hardCount).toBe(0);
    // Un pedido de quien ya tuvo XL igual se respeta.
    const pedido = [req({ residentId: 'gabi', type: 'pedido_fuerte', intent: 'on', dates: ['2026-11-19'] })];
    const [opt2] = generateOptions({ ...base, prior, requests: pedido }, { seed: 24, profiles: ['equidad'] });
    expect(opt2.slots.find((s) => s.date === '2026-11-19')?.residentId).toBe('gabi');
    expect(opt2.slots.find((s) => s.date === '2026-11-05')?.residentId).toMatch(/bruno|caro/);
  });

  it('respeta bloqueos y cumple pedidos fuertes de "quiero esta guardia"', () => {
    const requests = [
      req({ residentId: 'dani', type: 'bloqueo', dates: ['2026-11-06', '2026-11-07', '2026-11-08', '2026-11-14', '2026-11-15'] }),
      req({ residentId: 'eli', type: 'pedido_fuerte', intent: 'on', dates: ['2026-11-05'] }),
      req({ residentId: 'ana', type: 'pedido_fuerte', intent: 'on', dates: ['2026-11-07', '2026-11-21'] }),
    ];
    const [opt] = generateOptions({ ...base, requests }, { seed: 3, profiles: ['pedidos'] });
    const at = (d: string) => opt.slots.find((s) => s.date === d)?.residentId;
    for (const d of requests[0].dates) expect(at(d)).not.toBe('dani');
    expect(at('2026-11-05')).toBe('eli');
    expect([at('2026-11-07'), at('2026-11-21')]).toContain('ana');
    expect(opt.evaluation.summary.strongOk).toBe(opt.evaluation.summary.strongTotal);
  });

  it('"necesito el posguardia del 13" le asigna la guardia del 12', () => {
    const requests = [req({ residentId: 'fede', type: 'pedido_fuerte', intent: 'posguardia', dates: ['2026-11-13'] })];
    const [opt] = generateOptions({ ...base, requests }, { seed: 8, profiles: ['pedidos'] });
    expect(opt.slots.find((s) => s.date === '2026-11-12')!.residentId).toBe('fede');
    expect(opt.evaluation.requests[0].satisfied).toBe(true);
  });

  it('respeta guardias fijadas a mano y deja los slots a sortear libres', () => {
    const fixed = [
      { date: '2026-11-01', slotIndex: 0, residentId: 'gabi', locked: true },
      { date: '2026-11-24', slotIndex: 0, residentId: null, raffleId: 'r1' },
    ];
    const [opt] = generateOptions({ ...base, fixed }, { seed: 4, profiles: ['equidad'] });
    expect(opt.slots.find((s) => s.date === '2026-11-01')!.residentId).toBe('gabi');
    const raffle = opt.slots.find((s) => s.date === '2026-11-24')!;
    expect(raffle.residentId).toBeNull();
    expect(raffle.raffleId).toBe('r1');
    expect(opt.evaluation.summary.uncovered).toBe(0);
  });

  it('con 2 R1 por guardia (esquema de marzo) nunca pone a la misma persona dos veces el mismo día', () => {
    const march = resolveMonth('2027-03', [], configs);
    const [opt] = generateOptions({ ...base, days: march }, { seed: 5, profiles: ['equidad'] });
    const byDate = new Map<string, string[]>();
    for (const s of opt.slots) byDate.set(s.date, [...(byDate.get(s.date) ?? []), s.residentId!]);
    for (const ids of byDate.values()) expect(new Set(ids).size).toBe(ids.length);
    expect(opt.evaluation.summary.uncovered).toBe(0);
  });

  it('la validación de un borrador marca una edición manual con poca distancia', () => {
    const [opt] = generateOptions(base, { seed: 6, profiles: ['equidad'] });
    const draft = opt.slots.map((s) => ({ ...s }));
    draft.find((s) => s.date === '2026-11-01')!.residentId = 'ana';
    draft.find((s) => s.date === '2026-11-02')!.residentId = 'ana';
    const ev = evaluateDraft(base, draft);
    expect(ev.issues.some((i) => i.code === 'distancia' && i.slotKey === slotKey('2026-11-02', 0))).toBe(true);
  });

  it('genera las 3 opciones en un tiempo razonable', () => {
    const t = performance.now();
    const opts = generateOptions(base, { seed: 7 });
    expect(opts.map((o) => o.profile)).toEqual(['equidad', 'pedidos', 'descanso']);
    expect(performance.now() - t).toBeLessThan(8000);
  });
});

describe('jueves → finde libre hasta el primer día hábil', () => {
  const isHoliday = (d: string) => holidays.some((h) => h.date === d && h.isHoliday);

  it('jueves común: libera vie, sáb y dom; el lunes vuelve', () => {
    for (const d of ['2026-10-16', '2026-10-17', '2026-10-18']) expect(protectingThursday(d, isHoliday)).toBe('2026-10-15');
    expect(protectingThursday('2026-10-19', isHoliday)).toBeNull();
  });

  it('finde XL: si el lunes es feriado, vuelve el martes', () => {
    for (const d of ['2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12']) expect(protectingThursday(d, isHoliday)).toBe('2026-10-08');
    expect(protectingThursday('2026-10-13', isHoliday)).toBeNull();
  });

  it('el generador nunca pone guardia en el finde liberado de su jueves', () => {
    const oct = resolveMonth('2026-10', holidays, configs);
    const [opt] = generateOptions({ days: oct, residents, requests: [], rules: DEFAULT_RULES }, { seed: 9, profiles: ['equidad'] });
    expect(opt.evaluation.summary.hardCount).toBe(0);
    const at = new Map(opt.slots.map((s) => [s.date, s.residentId]));
    for (const s of opt.slots.filter((x) => oct.find((d) => d.date === x.date)!.weekday === 3)) {
      for (let i = 1; i <= 4; i++) {
        const d = addDaysISO(s.date, i);
        if (protectingThursday(d, isHoliday) === s.date) expect(at.get(d)).not.toBe(s.residentId);
      }
    }
  });

  it('marca si se viola a mano', () => {
    const nov = resolveMonth('2026-11', holidays, configs);
    const input = { days: nov, residents, requests: [], rules: DEFAULT_RULES };
    const [opt] = generateOptions(input, { seed: 10, profiles: ['equidad'] });
    const draft = opt.slots.map((s) => ({ ...s }));
    draft.find((s) => s.date === '2026-11-12')!.residentId = 'gabi';
    draft.find((s) => s.date === '2026-11-15')!.residentId = 'gabi';
    expect(evaluateDraft(input, draft).issues.some((i) => i.code === 'finde_post_jueves')).toBe(true);
  });
});

describe('utilidades', () => {
  it('secureShuffle devuelve una permutación', () => {
    const items = ['a', 'b', 'c', 'd', 'e'];
    expect([...secureShuffle(items)].sort()).toEqual(items);
  });

  it('próximos cumpleaños ordenados y cruzando de año', () => {
    const next = upcomingBirthdays(residents, '2026-10-12', 3);
    expect(next.map((n) => n.resident.id)).toEqual(['eli', 'fede', 'ana']);
    expect(next[0].date).toBe('2027-01-05');
  });
});

describe('métricas de findes', () => {
  it('cuenta sábados sin jueves y separa findes libres comunes y largos', () => {
    const nov = resolveMonth('2026-11', holidays, configs);
    const shift = (date: string) => ({ id: `${date}_0`, date, slotIndex: 0, assignedResidentId: 'x', actualResidentId: 'x', status: 'programada' as const, createdAt: '' });
    // Findes de noviembre: 1/11 (dom), 7–10 (largo: lun 9 y mar 10 feriados), 14–15, 21–23 (largo), 28–29.
    // Guardias: sáb 14 (común), jue 12 (jueves feliz), lun 23 (feriado del finde largo del 21).
    const c = computeEquityCounters('x', ['2026-11-12', '2026-11-14', '2026-11-23'].map(shift), nov);
    expect(c.sabados).toBe(1);
    expect(c.sabadosSinCompensar).toBe(0);
    expect(c.findesLibresLargos).toBe(1); // 6–10 libre entero
    expect(c.findesLibresComunes).toBe(2); // 27–29 libre; 20–22 libre aunque trabaje el lunes 23 feriado; 13–15 no
    expect(c.guardiasFindeLargo).toBe(1);
    const sinJueves = computeEquityCounters('x', ['2026-11-14', '2026-11-28'].map(shift), nov);
    expect(sinJueves.sabadosSinCompensar).toBe(2);
  });
});

describe('findes que cruzan de mes', () => {
  it('trabajar el dom 1/11 le saca el finde del sáb 31/10 (en octubre y en el detalle de noviembre)', () => {
    const oct = resolveMonth('2026-10', holidays, configs);
    const nov = resolveMonth('2026-11', holidays, configs);
    const shift = (date: string) => ({ id: `${date}_0`, date, slotIndex: 0, assignedResidentId: 'gabi', actualResidentId: 'gabi', status: 'programada' as const, createdAt: '' });
    const all = [shift('2026-10-05'), shift('2026-11-01')];
    const octShifts = all.filter((s) => s.date.startsWith('2026-10'));
    // Vista de octubre: sin mirar noviembre parecería libre; con el contexto, no.
    const sinContexto = computeEquityCounters('gabi', octShifts, oct);
    const conContexto = computeEquityCounters('gabi', octShifts, oct, { context: all });
    expect(conContexto.findesLibresA).toBe(sinContexto.findesLibresA - 1);
    // Detalle de noviembre del generador: ese finde cuenta como del mes y no está libre.
    const b = buildBreakdown(nov, [{ date: '2026-11-01', slotIndex: 0, residentId: 'gabi' }], ['gabi'], {}, { outside: { gabi: ['2026-10-05'] } }).gabi;
    expect(b.findesDelMes).toBe(5); // 31/10–1/11, 7, 14, 21 y 28
    expect(b.findesLibres).toBe(4);
    // Acumulado: octubre ya había contado el 31/10 como libre (sin ver el 1/11); no se cuenta dos veces.
    const prior = { gabi: { ...priorFromCounters(undefined), findesLibres: 3 } };
    const b2 = buildBreakdown(nov, [{ date: '2026-11-01', slotIndex: 0, residentId: 'gabi' }], ['gabi'], prior, { outside: { gabi: ['2026-10-05'] } }).gabi;
    expect(b2.cumFindesLibres).toBe(3 - 1 + 4);
  });
});

describe('findes enteros aunque crucen de mes', () => {
  // Finde largo inventado que cruza de mes: vie 30/10 (noche), sáb 31/10, dom 1/11 y lun 2/11 feriado.
  const hol: CalendarDay[] = [...holidays, { id: '2026-11-02', date: '2026-11-02', isHoliday: true }];
  const holSet = new Set(hol.filter((d) => d.isHoliday).map((d) => d.date));
  const oct = resolveMonth('2026-10', hol, configs);
  const nov = resolveMonth('2026-11', hol, configs);
  const shift = (date: string, who = 'gabi') => ({ id: `${date}_${who}`, date, slotIndex: 0, assignedResidentId: who, actualResidentId: who, status: 'programada' as const, createdAt: '' });

  it('un finde largo que cruza de mes se reconoce como largo desde los dos lados', () => {
    expect(hasTag(oct.find((d) => d.date === '2026-10-31')!, 'finde_largo')).toBe(true);
    expect(hasTag(nov.find((d) => d.date === '2026-11-02')!, 'finde_largo')).toBe(true);
    const libre = computeEquityCounters('gabi', [shift('2026-10-05')], oct, { holidays: holSet });
    expect(libre.findesLibresLargos).toBe(2); // 9–12/10 y 30/10–2/11, completos y libres
    const sinFeriadoDeNoviembre = computeEquityCounters('gabi', [shift('2026-10-05')], oct);
    expect(sinFeriadoDeNoviembre.findesLibresLargos).toBe(1); // sin ver el feriado del 2/11, ese finde parecería común
  });

  it('mes a mes da lo mismo que todo junto (cada finde se cuenta una vez)', () => {
    for (const novShifts of [['2026-11-02'], ['2026-11-01'], ['2026-11-10'], []]) {
      const octShifts = [shift('2026-10-05'), shift('2026-10-20')];
      const all = [...octShifts, ...novShifts.map((d) => shift(d))];
      const total = computeEquityCounters('gabi', all, [...oct, ...nov], { holidays: holSet }).findesLibresA;
      // Como lo hace el generador: acumulado hasta octubre (sin ver noviembre) + detalle de noviembre.
      const prior = { gabi: priorFromCounters(computeEquityCounters('gabi', octShifts, oct, { holidays: holSet })) };
      const nb = buildBreakdown(nov, novShifts.map((d) => ({ date: d, slotIndex: 0, residentId: 'gabi' })), ['gabi'], prior, {
        outside: { gabi: octShifts.map((s) => s.date) },
        holidays: holSet,
      }).gabi;
      expect(nb.cumFindesLibres).toBe(total);
    }
  });
});

describe('regla especial del día (fiestas provisorias)', () => {
  it('ese día solo asigna a las que figuran y pone fija a la de presetResidents', () => {
    const fer = (date: string, extra = {}) => ({ id: date, date, isHoliday: true, ...extra });
    const stored = [
      fer('2026-12-08'),
      fer('2026-12-24', { requiredR1Override: 2, onlyResidents: ['ana', 'bruno', 'caro', 'dani'], presetResidents: ['ana'], onlyNote: 'Navidad' }),
      fer('2026-12-25', { requiredR1Override: 2, onlyResidents: ['bruno', 'caro', 'dani'], presetResidents: [], onlyNote: 'Navidad' }),
      fer('2026-12-31', { requiredR1Override: 2, onlyResidents: ['ana', 'eli', 'fede', 'gabi'], presetResidents: ['ana'], onlyNote: 'Año nuevo' }),
    ];
    const dic = resolveMonth('2026-12', stored, configs);
    for (const seed of [1, 2, 3]) {
      for (const opt of generateOptions({ days: dic, residents, requests: [], rules: DEFAULT_RULES }, { seed })) {
        const on = (d: string) => opt.slots.filter((s) => s.date === d).map((s) => s.residentId);
        expect(on('2026-12-24')).toContain('ana');
        expect(on('2026-12-31')).toContain('ana');
        for (const id of on('2026-12-24')) expect(['ana', 'bruno', 'caro', 'dani']).toContain(id);
        for (const id of on('2026-12-25')) expect(['bruno', 'caro', 'dani']).toContain(id);
        for (const id of on('2026-12-31')) expect(['ana', 'eli', 'fede', 'gabi']).toContain(id);
        expect(opt.evaluation.issues.filter((i) => i.code === 'no_disponible')).toHaveLength(0);
      }
    }
  });
});

describe('sábados', () => {
  it('nadie tiene dos sábados en el mes, aunque el acumulado esté desparejo', () => {
    const dic = resolveMonth('2026-12', [{ id: '2026-12-08', date: '2026-12-08', isHoliday: true }], configs);
    const prior = Object.fromEntries(
      residents.map((r, i) => [r.id, { ...priorFromCounters(undefined), total: 8, sabPref: [0, 1, 4, 4, 1, 3, 4][i] }]),
    );
    for (const seed of [1, 2, 3]) {
      for (const opt of generateOptions({ days: dic, residents, requests: [], rules: DEFAULT_RULES, prior }, { seed })) {
        for (const r of residents) {
          // El sáb 26/12 es de las fiestas (finde de Navidad): no cuenta como sábado común.
          const sats = opt.slots.filter(
            (s) => s.residentId === r.id && new Date(`${s.date}T12:00:00Z`).getUTCDay() === 6 && !isFiestaDay(s.date, () => false),
          );
          expect(sats.length).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

describe('finde largo libre por turnos', () => {
  it('quien todavía no tuvo finde largo libre no trabaja el finde largo (con la noche anterior)', () => {
    const fer = (date: string) => ({ id: date, date, isHoliday: true });
    const dic = resolveMonth('2026-12', [fer('2026-12-07'), fer('2026-12-08')], configs);
    const largos: Record<string, number> = { ana: 0, bruno: 0, caro: 1, dani: 1, eli: 2, fede: 1, gabi: 1 };
    const prior = Object.fromEntries(residents.map((r) => [r.id, { ...priorFromCounters(undefined), total: 8, largosLibres: largos[r.id] }]));
    for (const seed of [1, 2, 3]) {
      for (const opt of generateOptions({ days: dic, residents, requests: [], rules: DEFAULT_RULES, prior }, { seed })) {
        const finde = opt.slots.filter((s) => s.date >= '2026-12-04' && s.date <= '2026-12-08').map((s) => s.residentId);
        expect(finde).not.toContain('ana');
        expect(finde).not.toContain('bruno');
      }
    }
  });
});

describe('sugerencias para sacar a alguien de un día', () => {
  it('propone reemplazos o intercambios que la sacan de ese día, ordenados de mejor a peor', () => {
    const nov = resolveMonth('2026-11', holidays, configs);
    const input = { days: nov, residents, requests: [], rules: DEFAULT_RULES };
    const [opt] = generateOptions(input, { seed: 1, profiles: ['equidad'] });
    const target = opt.slots.find((s) => s.residentId === 'ana')!;
    const key = slotKey(target.date, target.slotIndex);
    const list = suggestReplacements(input, opt.slots, key);
    expect(list.length).toBe(5);
    for (const sug of list) {
      const now = sug.slots.find((s) => slotKey(s.date, s.slotIndex) === key)!;
      expect(now.residentId).not.toBe('ana');
      expect(now.locked).toBe(true);
    }
    for (let i = 1; i < list.length; i++) expect(list[i].costDelta).toBeGreaterThanOrEqual(list[i - 1].costDelta);
    expect(list[0].hardCount).toBe(0);
    // Un intercambio mueve a ana a otro día (sigue con la misma cantidad de guardias).
    const swap = list.find((s) => s.kind === 'intercambio');
    if (swap) expect(swap.slots.filter((s) => s.residentId === 'ana').length).toBe(opt.slots.filter((s) => s.residentId === 'ana').length);

    // Con una persona elegida: todas las opciones la ponen a ella en ese lugar,
    // y aparecen cadenas de a tres donde nadie cambia su cantidad de guardias.
    const t0 = performance.now();
    const withBruno = suggestReplacements(input, opt.slots, key, 6, 'bruno');
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(withBruno.length).toBeGreaterThan(0);
    for (const sug of withBruno) expect(sug.slots.find((s) => slotKey(s.date, s.slotIndex) === key)!.residentId).toBe('bruno');
    const all = suggestReplacements(input, opt.slots, key, 500, 'bruno');
    const chain = all.find((s) => s.kind === 'cadena')!;
    expect(chain.changes).toHaveLength(3);
    const count = (slots: typeof opt.slots, id: string) => slots.filter((s) => s.residentId === id).length;
    for (const id of residents.map((r) => r.id)) expect(count(chain.slots, id)).toBe(count(opt.slots, id));
  });
});

describe('findes libres: regla nueva', () => {
  const dic = resolveMonth('2026-12', [
    { id: '2026-12-07', date: '2026-12-07', isHoliday: true },
    { id: '2026-12-08', date: '2026-12-08', isHoliday: true },
    { id: '2026-12-24', date: '2026-12-24', isHoliday: true },
    { id: '2026-12-25', date: '2026-12-25', isHoliday: true },
    { id: '2026-12-31', date: '2026-12-31', isHoliday: true },
  ], [{ id: '2026-12', weekdayRequirements: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 } }]);
  const slots = ['2026-12-07', '2026-12-15', '2026-12-20', '2026-12-24', '2026-12-26'].map((date) => ({ date, slotIndex: 0, residentId: 'x' }));
  it('vie-sáb-dom libres cuenta aunque trabaje el feriado del lunes; el finde de Navidad cuenta como finde', () => {
    const b = buildBreakdown(dic, slots, ['x'], {})['x'];
    expect(b.findesDelMes).toBe(4); // 5–8, 12–13, 19–20 y el de Navidad (24–27)
    expect(b.findesLibres).toBe(2); // 5–8 (como finde común) y 12–13; Navidad no (trabaja el sáb 26)
    expect(b.findesLargosLibres).toBe(0);
    const c = computeEquityCounters('x', slots.map((s) => ({ id: s.date, date: s.date, slotIndex: 0, assignedResidentId: 'x', actualResidentId: 'x', status: 'programada' as const, createdAt: '' })), dic);
    expect(c.findesLibresA).toBe(2);
    expect(c.findesLibresComunes).toBe(2);
    // Navidad (jue 24 a dom 27) va aparte: el 24 y el sáb 26 no suman a jueves ni sábados.
    expect(c.fiestas).toBe(2);
    expect(c.sabados).toBe(0);
    expect(c.jueves).toBe(0);
    expect(c.feriadosFiestas).toBe(2);
    expect(c.feriados).toBe(3); // 7/12 y las fiestas (24 y sáb 26), que cuentan como feriado
    expect(c.findesPosibles).toBe(4);
    // Si el finde de Navidad lo tiene libre, cuenta como finde libre.
    const sinNavidad = slots.filter((s) => s.date !== '2026-12-24' && s.date !== '2026-12-26');
    const c2 = computeEquityCounters('x', sinNavidad.map((s) => ({ id: s.date, date: s.date, slotIndex: 0, assignedResidentId: 'x', actualResidentId: 'x', status: 'programada' as const, createdAt: '' })), dic);
    expect(c2.findesLibresA).toBe(3);
    // Si solo hizo el 24 (jueves, víspera), el finde de Navidad no es libre.
    const solo24 = slots.filter((s) => s.date !== '2026-12-26');
    const c3 = computeEquityCounters('x', solo24.map((s) => ({ id: s.date, date: s.date, slotIndex: 0, assignedResidentId: 'x', actualResidentId: 'x', status: 'programada' as const, createdAt: '' })), dic);
    expect(c3.findesLibresA).toBe(2);
  });
});

describe('reparto según el reporte', () => {
  const dic = resolveMonth('2026-11', holidays, configs);
  it('tiene en cuenta las vacaciones: quien tuvo un mes menos no carga de más', () => {
    // ana, bruno y caro estuvieron de vacaciones un mes: 3 meses y 15 guardias; el resto 4 meses y 20.
    const prior = Object.fromEntries(
      residents.map((r, i) => [r.id, { ...priorFromCounters(undefined), total: i < 3 ? 15 : 20, meses: i < 3 ? 3 : 4 }]),
    );
    const [opt] = generateOptions({ days: dic, residents, requests: [], rules: DEFAULT_RULES, prior }, { seed: 1, profiles: ['equidad'] });
    const count = (id: string) => opt.slots.filter((s) => s.residentId === id).length;
    const avg = (ids: string[]) => ids.reduce((a, id) => a + count(id), 0) / ids.length;
    const a = avg(['ana', 'bruno', 'caro']);
    const b = avg(['dani', 'eli', 'fede', 'gabi']);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  });

  it('si hay que repetir sábado, repite quien todavía no repitió', () => {
    // Noviembre con 2 R1 los sábados: 8 sábados para 7 personas, alguien repite.
    const dos = resolveMonth('2026-11', holidays, [{ id: '2026-11', weekdayRequirements: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 2, sun: 1 } }]);
    const prior = Object.fromEntries(
      residents.map((r) => [r.id, { ...priorFromCounters(undefined), sabDobles: r.id === 'ana' || r.id === 'bruno' ? 1 : 0 }]),
    );
    for (const seed of [1, 2, 3]) {
      const [opt] = generateOptions({ days: dos, residents, requests: [], rules: DEFAULT_RULES, prior }, { seed, profiles: ['equidad'] });
      const sats = (id: string) => opt.slots.filter((s) => s.residentId === id && new Date(`${s.date}T12:00:00Z`).getUTCDay() === 6).length;
      expect(sats('ana')).toBeLessThanOrEqual(1);
      expect(sats('bruno')).toBeLessThanOrEqual(1);
    }
  });

  it('evita findes seguidos', () => {
    const [opt] = generateOptions({ days: dic, residents, requests: [], rules: DEFAULT_RULES }, { seed: 1, profiles: ['equidad'] });
    expect(opt.evaluation.issues.filter((i) => i.code === 'findes_seguidos').length).toBeLessThanOrEqual(1);
  });
});

describe('ajustes a mano', () => {
  it('suman en las métricas del período y en lo que compensa el generador', () => {
    const dic = resolveMonth('2026-12', [], configs);
    const adj = [{ id: 'a', residentId: 'x', month: '2026-12', kind: 'xl' as const, note: 'Navidad', createdBy: 'y', createdAt: '' }];
    const c = computeEquityCounters('x', [], dic, { adjustments: adj });
    expect(c.findesXL).toBe(1);
    expect(priorFromCounters(c).largosLibres).toBe(1);
    // Fuera del período no cuenta.
    const nov = resolveMonth('2026-11', [], configs);
    expect(computeEquityCounters('x', [], nov, { adjustments: adj }).findesXL).toBe(0);
  });
});

describe('febrero con 3 personas', () => {
  const tres = residents.slice(0, 3);
  const hol: CalendarDay[] = [
    { id: '2027-02-08', date: '2027-02-08', isHoliday: true },
    { id: '2027-02-09', date: '2027-02-09', isHoliday: true },
  ];
  const feb = resolveMonth('2027-02', hol, [{ id: '2027-02', weekdayRequirements: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 } }]);
  it('con distancia mínima de 2 días: cada una tiene un finde libre, máximo 2 sábados y alguien tiene libre el finde largo de carnaval', () => {
    const rules = { ...DEFAULT_RULES, minGapHard: 1, minGapIdeal: 3 };
    for (const seed of [1, 2, 3]) {
      const [opt] = generateOptions({ days: feb, residents: tres, requests: [], rules }, { seed, profiles: ['equidad'] });
      expect(opt.evaluation.issues.filter((i) => i.severity === 'hard')).toEqual([]);
      expect(opt.evaluation.issues.filter((i) => i.code === 'sin_finde_libre')).toEqual([]);
      for (const r of tres) {
        const sats = opt.slots.filter((s) => s.residentId === r.id && new Date(`${s.date}T12:00:00Z`).getUTCDay() === 6);
        expect(sats.length).toBeLessThanOrEqual(2);
      }
      // Cada una tiene un jueves feliz o el finde XL (jue 4, antes de carnaval).
      expect(opt.evaluation.issues.filter((i) => i.code === 'sin_jueves_feliz')).toEqual([]);
      for (const r of tres) {
        const thu = opt.slots.filter((s) => s.residentId === r.id && ['2027-02-04', '2027-02-11', '2027-02-18', '2027-02-25'].includes(s.date));
        expect(thu.length).toBeGreaterThanOrEqual(1);
      }
      // Carnaval: noche del vie 5 al mar 9. Alguien lo tiene libre entero.
      const carnaval = ['2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09'];
      const free = tres.filter((r) => !opt.slots.some((s) => s.residentId === r.id && carnaval.includes(s.date)));
      expect(free.length).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('febrero: finde largo repartido y un jueves feliz cada una', () => {
  const tres = residents.slice(0, 3);
  const hol: CalendarDay[] = [
    { id: '2027-02-08', date: '2027-02-08', isHoliday: true },
    { id: '2027-02-09', date: '2027-02-09', isHoliday: true },
  ];
  const feb = resolveMonth('2027-02', hol, [{ id: '2027-02', weekdayRequirements: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 } }]);
  it('cada una hace al menos una guardia de carnaval (5 al 9) y tiene un jueves feliz (11, 18 o 25)', () => {
    const rules = { ...DEFAULT_RULES, minGapHard: 1, minGapIdeal: 3, repartirFindeLargo: true };
    for (const seed of [1, 2, 3]) {
      // "Máximo descanso" prioriza separar guardias y puede no lograrlo (lo avisa en Problemas a revisar).
      for (const opt of generateOptions({ days: feb, residents: tres, requests: [], rules }, { seed, profiles: ['equidad', 'pedidos'] })) {
        expect(opt.evaluation.issues.filter((i) => i.severity === 'hard')).toEqual([]);
        for (const r of tres) {
          const mine = opt.slots.filter((s) => s.residentId === r.id).map((s) => s.date);
          expect(mine.some((d) => d >= '2027-02-05' && d <= '2027-02-09')).toBe(true);
          expect(mine.some((d) => ['2027-02-11', '2027-02-18', '2027-02-25'].includes(d))).toBe(true);
        }
      }
    }
  });
});

describe('finde largo repartido: solo febrero', () => {
  it('viene prendida en febrero, apagada en otros meses y no se hereda', () => {
    const cfg: MonthConfig[] = [
      { id: '2027-01', weekdayRequirements: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 } },
      { id: '2027-02', weekdayRequirements: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 }, rules: { minGapHard: 1, repartirFindeLargo: true } },
    ];
    expect(effectiveMonthConfig('2027-01', cfg).rules.repartirFindeLargo).toBe(false);
    expect(effectiveMonthConfig('2027-02', cfg).rules.repartirFindeLargo).toBe(true);
    expect(effectiveMonthConfig('2027-03', cfg).rules.repartirFindeLargo).toBe(false);
    expect(effectiveMonthConfig('2028-02', []).rules.repartirFindeLargo).toBe(true);
  });
});

describe('sábados seguidos', () => {
  it('quien hizo el último sábado del mes anterior no hace el primero de este', () => {
    // Noviembre 2026: el sábado 7 está a una semana del sábado 31/10.
    const nov = resolveMonth('2026-11', holidays, configs);
    const prior = Object.fromEntries(residents.map((r) => [r.id, { ...priorFromCounters(undefined), lastSatDate: r.id === 'ana' ? '2026-10-31' : undefined }]));
    for (const seed of [1, 2, 3]) {
      for (const opt of generateOptions({ days: nov, residents, requests: [], rules: DEFAULT_RULES, prior }, { seed })) {
        expect(opt.slots.find((s) => s.date === '2026-11-07')!.residentId).not.toBe('ana');
      }
    }
  });
  it('con 2 R1 los sábados, quien repite no lo hace en semanas seguidas', () => {
    const dos = resolveMonth('2026-11', holidays, [{ id: '2026-11', weekdayRequirements: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 2, sun: 1 } }]);
    for (const seed of [1, 2, 3]) {
      const [opt] = generateOptions({ days: dos, residents, requests: [], rules: DEFAULT_RULES }, { seed, profiles: ['equidad'] });
      expect(opt.evaluation.issues.filter((i) => i.code === 'sabados_seguidos')).toEqual([]);
    }
  });
});
