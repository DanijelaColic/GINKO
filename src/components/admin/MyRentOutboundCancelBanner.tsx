'use client';

import { useEffect, useState } from 'react';

type IssueItem = {
  booking_id: string;
  status: string;
  myrent_rent_id: string | null;
  hold_availability: boolean;
  last_error: string | null;
  booking_status?: string | null;
  kind?: 'active' | 'stale';
};

/**
 * Admin upozorenje: MyRent outbound cancel nije potvrđen.
 * Aktivni: Ginko termin ostaje zauzet.
 * Stale: booking već cancelled — ne tvrdi lažno da je termin zauzet.
 */
export function MyRentOutboundCancelBanner() {
  const [activeItems, setActiveItems] = useState<IssueItem[]>([]);
  const [staleItems, setStaleItems] = useState<IssueItem[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [migrationPending, setMigrationPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await fetch('/api/admin/myrent/outbound-cancel-issues');
      if (!res.ok) return;
      const data = (await res.json()) as {
        items?: IssueItem[];
        activeItems?: IssueItem[];
        staleItems?: IssueItem[];
        message?: string | null;
        migrationPending?: boolean;
      };
      if (cancelled) return;
      const active = data.activeItems ?? data.items ?? [];
      const stale = data.staleItems ?? [];
      setActiveItems(active);
      setStaleItems(stale);
      setMessage(data.message ?? null);
      setMigrationPending(data.migrationPending === true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (migrationPending) return null;
  if (activeItems.length === 0 && staleItems.length === 0 && !message) {
    return null;
  }

  // Aktivni problem — amber (termin zauzet).
  if (activeItems.length > 0) {
    return (
      <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        <p className="font-medium">MyRent otkazivanje nije potvrđeno</p>
        <p className="mt-1 text-amber-900/90">
          {message ??
            'Postoje rezervacije kod kojih Ginko termin ostaje zauzet dok MyRent cancel nije potvrđen. Povrat novca nije uključen.'}
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-900/80">
          {activeItems.slice(0, 8).map((item) => (
            <li key={item.booking_id}>
              {item.booking_id.slice(0, 8)}… · status={item.status}
              {item.myrent_rent_id ? ` · rent ${item.myrent_rent_id}` : ''}
              {item.last_error ? ` · ${item.last_error}` : ''}
            </li>
          ))}
        </ul>
        {staleItems.length > 0 && (
          <p className="mt-2 text-xs text-amber-900/70">
            Dodatno: {staleItems.length} povijesni zapis(a) za već otkazane
            rezervacije (Ginko termin oslobođen) — nisu uključeni u popis zauzetosti.
          </p>
        )}
      </div>
    );
  }

  // Samo stale — blago info, bez „termin zauzet“.
  return (
    <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-800">
      <p className="font-medium">MyRent outbound cancel — povijesni zapisi</p>
      <p className="mt-1 text-slate-700/90">
        {message ??
          'Postoje outbound cancel zapisi za već otkazane rezervacije. Ginko termin je oslobođen; MyRent cancel možda još nije potvrđen.'}
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-600">
        {staleItems.slice(0, 8).map((item) => (
          <li key={item.booking_id}>
            {item.booking_id.slice(0, 8)}… · outbound={item.status}
            {item.myrent_rent_id ? ` · rent ${item.myrent_rent_id}` : ''}
            {' · booking=cancelled'}
          </li>
        ))}
      </ul>
    </div>
  );
}
