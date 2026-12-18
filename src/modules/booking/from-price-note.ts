/**
 * Listing napomena „Od X €” — samo serijalizirani stringovi za Client Components.
 * Funkcije se ne smiju slati preko RSC granice.
 */

export type FromPriceNoteBySlug = Record<string, string>;

/** Server: ICU rezultat po slug-u (count = listingReferenceAdultsForSlug). */
export function buildFromPriceNoteBySlug(
  slugs: readonly string[],
  formatNote: (count: number) => string,
  adultsForSlug: (slug: string) => number,
): FromPriceNoteBySlug {
  return Object.fromEntries(
    slugs.map((slug) => [slug, formatNote(adultsForSlug(slug))]),
  );
}

/** Client: gotova napomena za jedinicu; prazan string ako mapa nema slug. */
export function fromPriceNoteForSlug(
  notes: FromPriceNoteBySlug | undefined,
  slug: string,
): string {
  const note = notes?.[slug];
  return typeof note === 'string' ? note : '';
}
