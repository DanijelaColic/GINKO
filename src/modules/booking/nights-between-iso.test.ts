import { describe, expect, it } from 'vitest';
import { nightsBetweenIsoDates } from './dates';

describe('nightsBetweenIsoDates', () => {
  it('kalendarski check_out - check_in', () => {
    expect(nightsBetweenIsoDates('2027-01-15', '2027-01-18')).toBe(3);
    expect(nightsBetweenIsoDates('2027-01-16', '2027-01-17')).toBe(1);
  });

  it('DST prijelaz (EU) ne mijenja kalendarske noći', () => {
    // 2027-03-28 je tipičan spring-forward vikend u EU.
    expect(nightsBetweenIsoDates('2027-03-27', '2027-03-29')).toBe(2);
    expect(nightsBetweenIsoDates('2027-10-30', '2027-11-01')).toBe(2);
  });

  it('neispravan format → NaN', () => {
    expect(Number.isNaN(nightsBetweenIsoDates('15.01.2027', '2027-01-18'))).toBe(
      true,
    );
  });
});
