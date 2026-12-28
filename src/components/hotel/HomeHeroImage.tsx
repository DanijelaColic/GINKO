const HERO_WIDTH = 1600;
const HERO_HEIGHT = 1067;

const HERO_MOBILE_AVIF_SRCSET =
  '/images/hero/exterior-01-750.avif 750w, /images/hero/exterior-01-828.avif 828w, /images/hero/exterior-01-1080.avif 1080w';
const HERO_MOBILE_WEBP_SRCSET =
  '/images/hero/exterior-01-750.webp 750w, /images/hero/exterior-01-828.webp 828w, /images/hero/exterior-01-1080.webp 1080w';

type HomeHeroImageProps = {
  alt: string;
};

/**
 * LCP hero: mobilni preload + AVIF/WebP srcset da telefon ne skida 1600px original.
 * Native <img> jer next/image `fill` ne emitira width/height atribute.
 */
export default function HomeHeroImage({ alt }: HomeHeroImageProps) {
  return (
    <>
      {/* Mobilni LCP kandidat — href mora odgovarati srcsetu ispod. */}
      <link
        rel="preload"
        as="image"
        type="image/avif"
        href="/images/hero/exterior-01-750.avif"
        imageSrcSet={HERO_MOBILE_AVIF_SRCSET}
        imageSizes="100vw"
        media="(max-width: 768px)"
        fetchPriority="high"
      />
      <picture className="absolute inset-0 block h-full w-full">
        <source
          type="image/avif"
          media="(max-width: 768px)"
          srcSet={HERO_MOBILE_AVIF_SRCSET}
          sizes="100vw"
        />
        <source
          type="image/webp"
          media="(max-width: 768px)"
          srcSet={HERO_MOBILE_WEBP_SRCSET}
          sizes="100vw"
        />
        <source type="image/avif" srcSet="/images/hero/exterior-01.avif" />
        <img
          src="/images/hero/exterior-01.webp"
          alt={alt}
          width={HERO_WIDTH}
          height={HERO_HEIGHT}
          fetchPriority="high"
          loading="eager"
          decoding="sync"
          sizes="100vw"
          className="h-full w-full object-cover object-center"
        />
      </picture>
    </>
  );
}
