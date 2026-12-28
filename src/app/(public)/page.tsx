import { Suspense } from 'react';
import Image from 'next/image';
import { getTranslations, getLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { Car, Wifi, Wind, TreePine, Star, ChevronRight, Waves, Phone, Mail } from 'lucide-react';
import ShareButton from '@/components/hotel/ShareButton';
import { PropertyHeaderLocation } from '@/components/hotel/PropertyLocationMap';
import { getValidLocale } from '@/i18n/messages';
import { getRooms } from '@/modules/rooms/room.repository';
import type { RoomLocale } from '@/modules/rooms/room.types';
import HeroSearchBar from '@/components/hotel/HeroSearchBar';
import HomeHeroImage from '@/components/hotel/HomeHeroImage';
import AvailabilityCtaLink from '@/components/hotel/AvailabilityCtaLink';
import PropertyGallery from '@/components/hotel/PropertyGallery';
import type { GalleryImage } from '@/components/hotel/PropertyGallery';
import AvailabilitySection from '@/components/hotel/AvailabilitySection';
import PropertyReviewsSection from '@/components/hotel/PropertyReviewsSection';
import TravelerQuestionsSection from '@/components/hotel/TravelerQuestionsSection';
import PropertySurroundingsSection from '@/components/hotel/PropertySurroundingsSection';
import PropertyFacilitiesSection from '@/components/hotel/PropertyFacilitiesSection';
import { InternalLinks } from '@/components/seo/InternalLinks';
import { getGoogleReviews } from '@/modules/reviews/google-reviews.service';
import { RichParagraph } from '@/modules/seo/rich-paragraph';
import { CONTACT_EMAIL, AVAILABILITY_SECTION_HREF, OVERVIEW_SECTION_ID, CONTACT_PHONE_TEL, CONTACT_PHONE_DISPLAY } from '@/modules/booking/booking.config';
import { isMyRentPricingEnabled } from '@/modules/myrent/myrent.pricing-config';
import {
  getListingFromPriceMap,
  listingReferenceAdultsForSlug,
} from '@/modules/myrent/myrent.listing-from-price';
import { buildFromPriceNoteBySlug } from '@/modules/booking/from-price-note';

// Title/description/robots dolaze iz root layout getRootMetadata — ne ponavljati ovdje
// (inače Next template napravi „Brand | Brand“).

const PROPERTY_IMAGE_SRCS = [
  // Cover (large left): building + two palms on terrace
  '/images/property/20240504_154454.webp',
  // First small (right): bedroom already in this gallery
  '/images/rooms/ginko-3/01-cover.webp',
  // Remaining images keep prior relative order (entrance no longer cover)
  '/images/property/exterior-entrance-01.webp',
  '/images/property/breakfast-coffee-buffet-01.webp',
  '/images/property/breakfast-cold-buffet-01.webp',
  '/images/property/20240906_085556.webp',
  '/images/property/20240906_091154.webp',
  '/images/property/20240906_091257.webp',
  '/images/rooms/apartment/01-living.webp',
  '/images/property/breakfast-pastries-01.webp',
  '/images/property/20250501_174531.webp',
  '/images/property/20251202_144635.webp',
  '/images/property/20251202_144813.webp',
  '/images/property/20251228_151836.webp',
] as const;

function propertyImageAltKey(src: string) {
  return (src.split('/').pop() ?? src).replace(/\.[^.]+$/, '');
}

const FEATURE_ICONS = [Car, Wifi, Wind, Waves, TreePine, Star];

/** Below-fold: sobe / MyRent / recenzije ne smiju blokirati hero HTML. */
async function HomeAvailabilityBlock({
  locale,
}: {
  locale: ReturnType<typeof getValidLocale>;
}) {
  const t = await getTranslations('homePage');
  const tPricing = await getTranslations('pricingDisplay');
  const [rooms, googleReviews] = await Promise.all([
    getRooms(locale as RoomLocale),
    getGoogleReviews(),
  ]);

  const myRentPricingEnabled = isMyRentPricingEnabled();
  const listingFromBySlug = myRentPricingEnabled
    ? await getListingFromPriceMap()
    : {};
  // Samo serijalizirani stringovi — funkcije ne smiju ići u Client Component.
  const fromPriceNoteBySlug = buildFromPriceNoteBySlug(
    rooms.map((room) => room.slug),
    (count) => tPricing('fromPriceNote', { count }),
    listingReferenceAdultsForSlug,
  );

  const availabilityLabels = {
    selectDates: t('availabilitySelectDates'),
    selectGuests: t('availabilitySelectGuests'),
    unavailableDates: t('availabilityUnavailableDates'),
    checkFailed: t('availabilityCheckFailed'),
    searching: t('availabilitySearching'),
    search: t('heroSearch'),
    typeFilter: t('availabilityTypeFilter'),
    typeAll: t('availabilityTypeAll'),
    typeRoom: t('availabilityTypeRoom'),
    typeApartment: t('availabilityTypeApartment'),
    unitRoom: t('availabilityUnitRoom'),
    unitApartment: t('availabilityUnitApartment'),
    catalogRoom: t('availabilityCatalogRoom'),
    catalogApartment: t('availabilityCatalogApartment'),
    noResultsAll: t('availabilityNoResultsAll'),
    noResultsRooms: t('availabilityNoResultsRooms'),
    noResultsApartment: t('availabilityNoResultsApartment'),
    noResultsHint: t('availabilityNoResultsHint'),
    contactUs: t('availabilityContactUs'),
    reserve: t('availabilityReserve'),
    perNight: t('availabilityPerNight'),
    selectDatesPriceHint: tPricing('selectDatesHint'),
    fromPerNightLabel: tPricing('fromPerNight'),
    fromPriceNoteBySlug,
    pricingUnavailable: t('availabilityPricingUnavailable'),
    depositLabel: t('availabilityDepositLabel'),
    nightOne: t('availabilityNightOne'),
    nightFew: t('availabilityNightFew'),
    nightMany: t('availabilityNightMany'),
    planAccommodationOnly: t('availabilityPlanAccommodationOnly'),
    planWithBreakfast: t('availabilityPlanWithBreakfast'),
    planBreakfastPerPerson: t('availabilityPlanBreakfastPerPerson'),
    childAgesHint: t('heroChildAgesHint'),
    childAgeNeeded: t('heroChildAgeNeeded'),
    childAgeError: t('heroChildAgeError'),
    childAge: t('heroChildAge'),
    capacityLabel: t('availabilityCapacityLabel'),
    title: t('subnav.availability'),
    subtitle: t('availabilitySubtitle'),
    checkIn: t('heroCheckIn'),
    checkOut: t('heroCheckOut'),
    guests: t('heroGuests'),
    adults: t('heroAdults'),
    children: t('heroChildren'),
    guestsDone: t('heroGuestsDone'),
  };

  return (
    <AvailabilitySection
      rooms={rooms}
      labels={availabilityLabels}
      myRentPricingEnabled={myRentPricingEnabled}
      listingFromBySlug={listingFromBySlug}
      reviewSummary={
        googleReviews
          ? { rating: googleReviews.rating, reviewCount: googleReviews.reviewCount }
          : null
      }
    />
  );
}

async function HomeReviewsBlock() {
  const googleReviews = await getGoogleReviews();
  return <PropertyReviewsSection data={googleReviews} />;
}

export default async function HomePage() {
  const locale = getValidLocale(await getLocale());
  const t = await getTranslations('homePage');

  const features = [1, 2, 3, 4, 5, 6].map((n) => ({
    title: t(`feature${n}Title` as Parameters<typeof t>[0]),
    desc: t(`feature${n}Desc` as Parameters<typeof t>[0]),
    Icon: FEATURE_ICONS[n - 1],
  }));

  const propertyImages: GalleryImage[] = PROPERTY_IMAGE_SRCS.map((src) => ({
    src,
    alt: t(`galleryAlts.${propertyImageAltKey(src)}` as Parameters<typeof t>[0]),
  }));

  return (
    <div className="flex flex-col">
      {/* ------------------------------------------------------------------ */}
      {/* HERO                                                                */}
      {/* ------------------------------------------------------------------ */}
      <section className="relative min-h-[88vh] flex flex-col items-center justify-center px-4 py-24">
        <div className="absolute inset-0 overflow-hidden">
          <HomeHeroImage alt={t('heroImageAlt')} />
          <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-black/40 to-black/65" />
        </div>

        <div className="relative z-10 flex flex-col items-center text-center max-w-4xl w-full">
          <span className="text-white/80 text-xs font-semibold uppercase tracking-[0.2em] mb-4">
            {t('heroLocation')}
          </span>
          <h1 className="font-serif text-5xl sm:text-6xl lg:text-7xl font-semibold text-white leading-tight mb-5 drop-shadow-md">
            {t('heroTitle')}
          </h1>
          <p className="text-white/85 text-lg sm:text-xl max-w-xl leading-relaxed mb-10 drop-shadow">
            {t('heroSubtitle')}
          </p>
          <HeroSearchBar />
          <div className="mt-12 flex items-center gap-2 text-white/60 text-sm">
            <AvailabilityCtaLink className="hover:text-white transition-colors flex items-center gap-1">
              {t('heroCta')}
              <ChevronRight size={15} />
            </AvailabilityCtaLink>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------------ */}
      {/* PROPERTY HEADER                                                     */}
      {/* ------------------------------------------------------------------ */}
      <section className="bg-white border-b border-stone px-4 py-5">
        <div className="max-w-6xl mx-auto flex items-start justify-between gap-4">
          {/* Lijevo: zvjezdice, naziv, adresa, kontakt */}
          <div>
            {/* Tri zvjezdice */}
            <div className="flex gap-0.5 mb-2">
              {[...Array(3)].map((_, i) => (
                <Star key={i} size={14} className="fill-accent text-accent" />
              ))}
            </div>

            <h2 className="font-serif text-2xl sm:text-3xl font-semibold text-text mb-2 leading-tight">
              Ginko Boutique Rooms &amp; Wellness Daruvar
            </h2>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <PropertyHeaderLocation />

              <a
                href={`tel:${CONTACT_PHONE_TEL}`}
                className="flex items-center gap-1.5 hover:text-primary transition-colors"
              >
                <Phone size={13} className="text-primary shrink-0" />
                {CONTACT_PHONE_DISPLAY}
              </a>

              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="flex items-center gap-1.5 hover:text-primary transition-colors"
              >
                <Mail size={13} className="text-primary shrink-0" />
                {CONTACT_EMAIL}
              </a>
            </div>
          </div>

          {/* Desno: share gumb */}
          <ShareButton />
        </div>
      </section>

      {/* ------------------------------------------------------------------ */}
      {/* PROPERTY GALERIJA — full width                                      */}
      {/* ------------------------------------------------------------------ */}
      <div id={OVERVIEW_SECTION_ID} className="scroll-mt-28">
        <PropertyGallery images={propertyImages} />

      {/* ------------------------------------------------------------------ */}
      {/* OPIS OBJEKTA + KLJUČNI SADRŽAJI                                     */}
      {/* ------------------------------------------------------------------ */}
      <section className="py-14 px-4 bg-white">
        <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-2 gap-12 items-start">
          {/* Lijevo: opis objekta — H2 lokalni intent + contextual linkovi u copyju */}
          <div className="space-y-4">
            <h2 className="font-serif text-2xl sm:text-3xl font-semibold text-text leading-tight">
              {t('aboutHeading')}
            </h2>
            <RichParagraph
              className="text-text text-base leading-relaxed"
              text={t('aboutP1')}
            />
            <RichParagraph
              className="text-text text-base leading-relaxed"
              text={t('aboutP2')}
            />
            <RichParagraph
              className="text-text text-base leading-relaxed"
              text={t('aboutP3')}
            />
          </div>

          {/* Desno: 6 ključnih sadržaja */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            {features.map(({ title, desc, Icon }) => (
              <div key={title} className="flex gap-3">
                <div className="shrink-0 w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center">
                  <Icon size={18} className="text-primary" />
                </div>
                <div>
                  <h3 className="font-semibold text-text text-sm mb-0.5">{title}</h3>
                  <p className="text-muted text-xs leading-relaxed">{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* RASPOLOŽIVOST                                                        */}
      {/* ------------------------------------------------------------------ */}
      <Suspense fallback={null}>
        <HomeAvailabilityBlock locale={locale} />
      </Suspense>

      {/* ------------------------------------------------------------------ */}
      {/* RECENZIJE GOSTIJU                                                    */}
      {/* ------------------------------------------------------------------ */}
      <Suspense fallback={null}>
        <HomeReviewsBlock />
      </Suspense>

      {/* ------------------------------------------------------------------ */}
      {/* OKOLICA OBJEKTA                                                     */}
      {/* ------------------------------------------------------------------ */}
      <PropertySurroundingsSection />

      {/* ------------------------------------------------------------------ */}
      {/* SADRŽAJI OBJEKTA                                                    */}
      {/* ------------------------------------------------------------------ */}
      <PropertyFacilitiesSection />

      {/* ------------------------------------------------------------------ */}
      {/* PITANJA PUTNIKA                                                      */}
      {/* ------------------------------------------------------------------ */}
      <TravelerQuestionsSection />

      {/* ------------------------------------------------------------------ */}
      {/* CTA BANNER                                                          */}
      {/* ------------------------------------------------------------------ */}
      <section className="relative py-24 px-4 overflow-hidden">
        <Image
          src="/images/hero/hero-01.webp"
          alt={t('ctaImageAlt')}
          fill
          loading="lazy"
          decoding="async"
          className="object-cover object-center"
          sizes="100vw"
        />
        <div className="absolute inset-0 bg-primary/75" />
        <div className="relative z-10 max-w-2xl mx-auto text-center">
          <h2 className="font-serif text-4xl sm:text-5xl font-semibold text-white mb-5 leading-tight">
            {t('ctaTitle')}
          </h2>
          <p className="text-white/80 text-base leading-relaxed mb-8">{t('ctaSubtitle')}</p>
          <Link
            href={AVAILABILITY_SECTION_HREF}
            className="inline-flex items-center gap-2 bg-white text-primary hover:bg-stone-light font-semibold px-9 py-4 rounded-full transition-colors text-base shadow-lg"
          >
            {t('ctaButton')}
            <ChevronRight size={18} />
          </Link>
        </div>
      </section>

      {/* SEO: landings + core interne poveznice */}
      <div className="mx-auto max-w-6xl px-4 pb-14">
        <InternalLinks currentPath="/" />
      </div>
    </div>
  );
}
