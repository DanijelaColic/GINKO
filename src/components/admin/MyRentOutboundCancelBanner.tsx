'use client';

import { useEffect, useState } from 'react';

type IssueItem = {
  booking_id: string;
  status: string;
  myrent_rent_id: string | null;
  hold_availability: boolean;
  last_error: string | null;
};

/**
 * Admin upozorenje: MyRent outbound cancel nije potvrđen → termin ostaje zauzet.
 */
export function MyRentOutboundCancelBanner() {
  const [items, setItems] = useState<IssueItem[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [migrationPending, setMigrationPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await fetch('/api/admin/myrent/outbound-cancel-issues');
      if (!res.ok) return;
      const data = (await res.json()) as {
        items?: IssueItem[];
        message?: string | null;
        migrationPending?: boolean;
      };
      if (cancelled) return;
      setItems(data.items ?? []);
      setMessage(data.message ?? null);
      setMigrationPending(data.migrationPending === true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (migrationPending || (!message && items.length === 0)) return null;

  return (
    <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <p className="font-medium">MyRent otkazivanje nije potvrđeno</p>
      <p className="mt-1 text-amber-900/90">
        {message ??
          'Postoje rezervacije kod kojih Ginko termin ostaje zauzet dok MyRent cancel nije potvrđen. Povrat novca nije uključen.'}
      </p>
      {items.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-900/80">
          {items.slice(0, 8).map((item) => (
            <li key={item.booking_id}>
              {item.booking_id.slice(0, 8)}… · status={item.status}
              {item.myrent_rent_id ? ` · rent ${item.myrent_rent_id}` : ''}
              {item.last_error ? ` · ${item.last_error}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
