import { doc, setDoc } from 'firebase/firestore';
import { useState } from 'react';
import { useAuthContext } from '../context/AuthContext';
import { db } from '../firebase';
import { usePrequiCounts, useResidents } from '../hooks/data';
import { useColors } from '../hooks/useColors';
import { logActivity } from '../lib/activity';
import { Dot } from './ui';

/**
 * Contador de prequi ambulatorio: un número por persona, sin fechas. Cada una
 * suma o resta los suyos; las admins pueden corregir el de cualquiera.
 */
export default function PrequiCard({ className }: { className?: string }) {
  const { resident: me, isAdmin } = useAuthContext();
  const { residents } = useResidents();
  const color = useColors(residents);
  const counts = usePrequiCounts();
  const [busy, setBusy] = useState<string | null>(null);
  const active = residents.filter((r) => r.active);
  const countOf = (id: string) => counts.find((c) => c.id === id)?.count ?? 0;
  const max = Math.max(0, ...active.map((r) => countOf(r.id)));

  async function change(id: string, delta: number) {
    const now = countOf(id);
    const next = Math.max(0, now + delta);
    if (next === now || !me) return;
    setBusy(id);
    try {
      await setDoc(doc(db, 'prequiCounts', id), { id, count: next, updatedBy: me.id, updatedAt: new Date().toISOString() });
      const who = residents.find((r) => r.id === id)?.shortName ?? '?';
      await logActivity({ entity: 'residente', summary: `Prequi ambulatorio de ${who}: ${now} → ${next}` });
    } catch (e) {
      alert(`No se pudo guardar: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <details className={`group bg-surface border border-border rounded-2xl px-4 py-3 ${className ?? ''}`}>
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden flex items-center justify-between gap-2 text-sm font-semibold">
        <span>Contador de prequi ambulatorio</span>
        <span className="text-text-dim text-xs transition-transform group-open:rotate-180">▾</span>
      </summary>
      <ul className="flex flex-col gap-1.5 mt-3">
        {[...active]
          .sort((a, b) => countOf(b.id) - countOf(a.id) || a.shortName.localeCompare(b.shortName))
          .map((r) => {
            const mine = r.id === me?.id;
            const canEdit = mine || isAdmin;
            const n = countOf(r.id);
            return (
              <li key={r.id} className={`flex items-center gap-2 text-sm rounded-lg px-1.5 py-1 ${mine ? 'bg-accent-soft' : ''}`}>
                <span className="flex items-center gap-1.5 flex-1 min-w-0">
                  <Dot color={color(r.id)} />
                  <span className="truncate">{r.shortName}</span>
                </span>
                <span className="h-1.5 w-16 sm:w-24 rounded-full bg-surface-2 overflow-hidden" aria-hidden>
                  <span className="block h-full bg-accent" style={{ width: `${max ? (100 * n) / max : 0}%` }} />
                </span>
                {canEdit && (
                  <button
                    onClick={() => change(r.id, -1)}
                    disabled={busy === r.id || n === 0}
                    className="w-7 h-7 rounded-lg border border-border text-base leading-none disabled:opacity-40"
                    aria-label={`Restar uno a ${r.shortName}`}
                  >
                    −
                  </button>
                )}
                <span className="w-6 text-center tabular-nums font-semibold">{n}</span>
                {canEdit && (
                  <button
                    onClick={() => change(r.id, 1)}
                    disabled={busy === r.id}
                    className="w-7 h-7 rounded-lg bg-accent text-accent-contrast text-base leading-none disabled:opacity-40"
                    aria-label={`Sumar uno a ${r.shortName}`}
                  >
                    +
                  </button>
                )}
              </li>
            );
          })}
      </ul>
    </details>
  );
}
