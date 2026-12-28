'use client';

import { Fragment, useMemo, useRef, useState } from 'react';
import { useLocale } from 'next-intl';
import { ChevronLeft, ChevronRight, ExternalLink, Plus, X } from 'lucide-react';
import { REVIEW_TOPIC_KEYWORDS, type ReviewTopicId } from '@/modules/property/property-details.config';
import { getReviewsUi, getReviewTopics } from '@/modules/property/property-details.i18n';
import { REVIEWS_SECTION_ID } from '@/modules/booking/booking.config';
import AvailabilityCtaLink from '@/components/hotel/AvailabilityCtaLink';
import type { GoogleReview, GoogleReviewsData } from '@/modules/reviews/google-reviews.types';
import {
  formatReviewDate,
  formatReviewRating,
  getRatingLabel,
} from '@/modules/reviews/review-labels';

const TEXT_PREVIEW_LENGTH = 180;
const PREVIEW_COUNT = 3;

type Props = {
  data: GoogleReviewsData | null;
};

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildHighlightRegex(activeTopics: ReviewTopicId[]) {
  const keywords = [
    ...new Set(activeTopics.flatMap((topic) => REVIEW_TOPIC_KEYWORDS[topic])),
  ];
  if (keywords.length === 0) return null;

  const pattern = keywords
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join('|');

  return new RegExp(`(${pattern})`, 'gi');
}

function reviewMatchesTopics(review: GoogleReview, activeTopics: ReviewTopicId[]) {
  if (activeTopics.length === 0) return true;

  const regex = buildHighlightRegex(activeTopics);
  if (!regex) return true;

  return activeTopics.every((topic) => {
    const topicRegex = buildHighlightRegex([topic]);
    return topicRegex?.test(review.text) ?? false;
  });
}

function renderHighlightedText(text: string, activeTopics: ReviewTopicId[]) {
  const regex = buildHighlightRegex(activeTopics);
  if (!regex) return text;

  const parts = text.split(regex);

  return parts.map((part, index) => {
    if (!part) return null;

    if (index % 2 === 1) {
      return (
        <mark key={`${part}-${index}`} className="bg-yellow-200 rounded px-0.5 text-text">
          {part}
        </mark>
      );
    }

    return <Fragment key={`${part}-${index}`}>{part}</Fragment>;
  });
}

function AuthorAvatar({ name, photoUrl }: { name: string; photoUrl?: string }) {
  if (photoUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={photoUrl}
        alt=""
        width={40}
        height={40}
        loading="lazy"
        decoding="async"
        fetchPriority="low"
        className="shrink-0 w-10 h-10 rounded-full object-cover"
      />
    );
  }

  const initial = name.trim().charAt(0).toUpperCase();

  return (
    <div
      className="shrink-0 w-10 h-10 rounded-full bg-primary/10 text-primary font-semibold text-sm flex items-center justify-center"
      aria-hidden
    >
      {initial}
    </div>
  );
}

function ReviewCard({
  review,
  placeName,
  activeTopics,
  locale,
  copy,
  compact = false,
}: {
  review: GoogleReview;
  placeName: string;
  activeTopics: ReviewTopicId[];
  locale: string;
  copy: { readMore: string; readLess: string };
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const isLong = review.text.length > TEXT_PREVIEW_LENGTH;
  const displayText =
    expanded || !isLong
      ? review.text
      : `${review.text.slice(0, TEXT_PREVIEW_LENGTH).trimEnd()}…`;

  return (
    <article
      className={`bg-white border border-stone rounded-xl p-5 flex flex-col gap-3 ${
        compact ? 'shrink-0 w-[min(100%,320px)] sm:w-[300px] snap-start' : 'w-full'
      }`}
    >
      <div className="flex items-center gap-3">
        <AuthorAvatar name={review.author} photoUrl={review.photoUrl} />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-sm text-text truncate">{review.author}</p>
          {review.relativeTime && (
            <p className="text-xs text-muted">{review.relativeTime}</p>
          )}
        </div>
        <span className="shrink-0 bg-primary text-white text-xs font-bold px-2 py-1 rounded-md">
          {formatReviewRating(review.rating, locale)}
        </span>
      </div>

      <blockquote className="text-sm text-text leading-relaxed flex-1">
        &ldquo;{renderHighlightedText(displayText, activeTopics)}&rdquo;
      </blockquote>

      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="text-left text-sm text-primary hover:text-primary-dark font-medium transition-colors"
        >
          {expanded ? copy.readLess : copy.readMore}
        </button>
      )}

      <div className="border-t border-stone pt-3 text-xs text-muted space-y-0.5">
        <p>{placeName}</p>
        <p>{formatReviewDate(review.date, locale)}</p>
      </div>
    </article>
  );
}

export default function PropertyReviewsSection({ data }: Props) {
  const locale = useLocale();
  const copy = getReviewsUi(locale);
  const topics = getReviewTopics(locale);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const [activeTopics, setActiveTopics] = useState<ReviewTopicId[]>([]);
  const [showAll, setShowAll] = useState(false);

  const filteredReviews = useMemo(() => {
    const reviews = data?.reviews ?? [];
    return reviews.filter((review) => reviewMatchesTopics(review, activeTopics));
  }, [data?.reviews, activeTopics]);

  const visibleReviews = showAll
    ? filteredReviews
    : filteredReviews.slice(0, PREVIEW_COUNT);

  const toggleTopic = (topicId: ReviewTopicId) => {
    setActiveTopics((prev) =>
      prev.includes(topicId) ? prev.filter((id) => id !== topicId) : [...prev, topicId],
    );
  };

  const scrollCarousel = (direction: 'left' | 'right') => {
    scrollRef.current?.scrollBy({
      left: direction === 'left' ? -320 : 320,
      behavior: 'smooth',
    });
  };

  const handleToggleShowAll = () => {
    setShowAll((prev) => {
      const next = !prev;
      if (next) {
        requestAnimationFrame(() => {
          sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
      return next;
    });
  };

  if (!data) {
    return (
      <section
        className="py-14 px-4 bg-white border-t border-stone scroll-mt-28"
        id={REVIEWS_SECTION_ID}
      >
        <div className="max-w-6xl mx-auto text-center text-sm text-muted py-8">
          {copy.unavailable}
        </div>
      </section>
    );
  }

  const ratingLabel = getRatingLabel(data.rating, locale);
  const reviewCountLabel = copy.reviewCountLabel.replace(
    '{count}',
    String(data.reviewCount),
  );

  return (
    <section
      ref={sectionRef}
      className="py-14 px-4 bg-white border-t border-stone scroll-mt-28"
      id={REVIEWS_SECTION_ID}
    >
      <div className="max-w-6xl mx-auto">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
          <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-text">
            {copy.title}
          </h2>
          <AvailabilityCtaLink className="inline-flex items-center justify-center bg-primary hover:bg-primary-dark text-white font-semibold px-6 py-2.5 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0">
            {copy.showAvailability}
          </AvailabilityCtaLink>
        </div>

        <div className="flex flex-wrap items-center gap-3 mb-2">
          <span className="bg-primary text-white font-bold text-lg px-2.5 py-1 rounded-md leading-none">
            {formatReviewRating(data.rating, locale)}
          </span>
          <p className="text-sm text-text font-medium">
            {ratingLabel} · {reviewCountLabel}
          </p>
          {!showAll && filteredReviews.length > PREVIEW_COUNT && (
            <button
              type="button"
              onClick={handleToggleShowAll}
              className="text-sm text-primary hover:text-primary-dark font-medium transition-colors"
            >
              {copy.showAll}
            </button>
          )}
        </div>
        <p className="text-sm text-muted mb-2">{copy.highlights}</p>
        <p className="text-xs text-muted mb-8">{copy.googleSource}</p>

        <div className="mb-8">
          <p className="text-sm text-text mb-3">{copy.topicsHint}</p>
          <div className="flex flex-wrap gap-2">
            {topics.map(({ id, label }) => {
              const isActive = activeTopics.includes(id);
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggleTopic(id)}
                  aria-pressed={isActive}
                  className={`inline-flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-full border transition-colors ${
                    isActive
                      ? 'border-primary bg-primary/5 text-primary'
                      : 'border-stone bg-white text-text hover:border-primary/40'
                  }`}
                >
                  {isActive ? <X size={14} /> : <Plus size={14} />}
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 mb-4">
          <h3 className="font-semibold text-sm text-text">{copy.featuredTitle}</h3>
          {!showAll && visibleReviews.length > 0 && (
            <div className="hidden sm:flex items-center gap-1">
              <button
                type="button"
                onClick={() => scrollCarousel('left')}
                aria-label={copy.prevAria}
                className="p-2 rounded-lg border border-stone text-muted hover:text-text hover:border-primary/40 transition-colors"
              >
                <ChevronLeft size={18} />
              </button>
              <button
                type="button"
                onClick={() => scrollCarousel('right')}
                aria-label={copy.nextAria}
                className="p-2 rounded-lg border border-stone text-muted hover:text-text hover:border-primary/40 transition-colors"
              >
                <ChevronRight size={18} />
              </button>
            </div>
          )}
        </div>

        {visibleReviews.length > 0 ? (
          showAll ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {visibleReviews.map((review) => (
                <ReviewCard
                  key={review.id}
                  review={review}
                  placeName={data.placeName}
                  activeTopics={activeTopics}
                  locale={locale}
                  copy={copy}
                />
              ))}
            </div>
          ) : (
            <div
              ref={scrollRef}
              className="flex gap-4 overflow-x-auto snap-x snap-mandatory pb-2 -mx-1 px-1 scrollbar-thin"
            >
              {visibleReviews.map((review) => (
                <ReviewCard
                  key={review.id}
                  review={review}
                  placeName={data.placeName}
                  activeTopics={activeTopics}
                  locale={locale}
                  copy={copy}
                  compact
                />
              ))}
            </div>
          )
        ) : (
          <p className="text-sm text-muted py-8 text-center border border-dashed border-stone rounded-xl">
            {copy.noResults}
          </p>
        )}

        <div className="mt-8 flex flex-col sm:flex-row gap-3 sm:items-center">
          {(showAll || filteredReviews.length > PREVIEW_COUNT) && (
            <button
              type="button"
              onClick={handleToggleShowAll}
              className="inline-flex items-center justify-center border border-primary text-primary hover:bg-primary/5 font-semibold px-6 py-2.5 rounded-lg transition-colors text-sm"
            >
              {showAll ? copy.hideAll : copy.showAll}
            </button>
          )}
          <a
            href={data.googleMapsUri}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 text-sm text-primary hover:text-primary-dark font-medium transition-colors"
          >
            {copy.viewAllOnGoogle}
            <ExternalLink size={14} />
          </a>
        </div>
      </div>
    </section>
  );
}
