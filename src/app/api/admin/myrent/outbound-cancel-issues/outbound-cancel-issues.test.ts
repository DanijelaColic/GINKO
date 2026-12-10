import { describe, expect, it } from 'vitest';
import { classifyOutboundCancelIssue } from './route';

describe('classifyOutboundCancelIssue', () => {
  it('confirmed + hold → active (stvarni problem zauzetosti)', () => {
    expect(
      classifyOutboundCancelIssue({
        holdAvailability: true,
        bookingStatus: 'confirmed',
      }),
    ).toBe('active');
  });

  it('cancelled + hold → stale (ne tvrdi da je termin zauzet)', () => {
    expect(
      classifyOutboundCancelIssue({
        holdAvailability: true,
        bookingStatus: 'cancelled',
      }),
    ).toBe('stale');
  });

  it('bez hold → ignore', () => {
    expect(
      classifyOutboundCancelIssue({
        holdAvailability: false,
        bookingStatus: 'confirmed',
      }),
    ).toBe('ignore');
  });

  it('nepoznat booking status + hold → active (fail-closed)', () => {
    expect(
      classifyOutboundCancelIssue({
        holdAvailability: true,
        bookingStatus: null,
      }),
    ).toBe('active');
  });
});
