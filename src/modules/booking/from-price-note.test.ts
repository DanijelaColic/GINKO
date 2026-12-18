import { describe, expect, it } from 'vitest';
import {
  buildFromPriceNoteBySlug,
  fromPriceNoteForSlug,
} from './from-price-note';
import { listingReferenceAdultsForSlug } from '@/modules/myrent/myrent.listing-from-price';
import { rooms } from '@/modules/rooms/rooms.config';

describe('buildFromPriceNoteBySlug', () => {
  it('vraća samo stringove — Ginko 6 count=1, ostale jedinice count=2', () => {
    const notes = buildFromPriceNoteBySlug(
      rooms.map((room) => room.slug),
      (count) => `count:${count}`,
      listingReferenceAdultsForSlug,
    );

    expect(notes['ginko-6']).toBe('count:1');
    for (const room of rooms) {
      expect(typeof notes[room.slug], room.slug).toBe('string');
      if (room.slug === 'ginko-6') continue;
      expect(notes[room.slug], room.slug).toBe('count:2');
    }
  });
});

describe('fromPriceNoteForSlug', () => {
  it('čita gotov string; ne zahtijeva funkciju na klijentu', () => {
    expect(
      fromPriceNoteForSlug({ 'ginko-6': 'Za 1 odraslu osobu' }, 'ginko-6'),
    ).toBe('Za 1 odraslu osobu');
    expect(fromPriceNoteForSlug(undefined, 'ginko-1')).toBe('');
    expect(fromPriceNoteForSlug({}, 'ginko-1')).toBe('');
  });
});
