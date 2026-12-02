import { describe, expect, it } from 'vitest';
import {
  PROPERTY_ADDRESS,
  PROPERTY_CITY,
  PROPERTY_COUNTRY_CODE,
  PROPERTY_LATITUDE,
  PROPERTY_LOCALITY,
  PROPERTY_LONGITUDE,
  PROPERTY_POSTAL_CODE,
  PROPERTY_STREET,
} from './property-details.config';
import { getPropertyAddressDisplay } from './property-details.i18n';

describe('property NAP', () => {
  it('koristi službenu adresu Masaryka 1 (ne Trg Presvetog Trojstva 3)', () => {
    expect(PROPERTY_STREET).toBe('Ulica Tomaša Garika Masaryka 1');
    expect(PROPERTY_ADDRESS).toContain('Ulica Tomaša Garika Masaryka 1');
    expect(PROPERTY_ADDRESS).toContain('43500');
    expect(PROPERTY_ADDRESS).toContain('Daruvar');
    expect(PROPERTY_ADDRESS.toLowerCase()).not.toContain('presvetog trojstva');
    expect(PROPERTY_STREET.toLowerCase()).not.toContain('trg');
  });

  it('ima konzistentne postal / locality / country konstante', () => {
    expect(PROPERTY_POSTAL_CODE).toBe('43500');
    expect(PROPERTY_LOCALITY).toBe('Daruvar');
    expect(PROPERTY_COUNTRY_CODE).toBe('HR');
    expect(PROPERTY_CITY).toBe('43500 Daruvar, Hrvatska');
  });

  it('WGS84 koordinate odgovaraju Masaryka 1, Daruvar', () => {
    expect(PROPERTY_LATITUDE).toBeCloseTo(45.594636, 5);
    expect(PROPERTY_LONGITUDE).toBeCloseTo(17.222586, 5);
  });

  it('HR/EN/CS display adrese dijele istu ulicu i poštanski broj', () => {
    for (const locale of ['hr', 'en', 'cs'] as const) {
      const line = getPropertyAddressDisplay(locale);
      expect(line.startsWith(PROPERTY_STREET)).toBe(true);
      expect(line).toContain(PROPERTY_POSTAL_CODE);
      expect(line).toContain(PROPERTY_LOCALITY);
    }
    expect(getPropertyAddressDisplay('hr')).toContain('Hrvatska');
    expect(getPropertyAddressDisplay('en')).toContain('Croatia');
    expect(getPropertyAddressDisplay('cs')).toContain('Chorvatsko');
  });
});
