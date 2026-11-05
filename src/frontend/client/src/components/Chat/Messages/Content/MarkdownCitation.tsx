import React, { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useTranslation } from 'react-i18next';
import type { ChatCitation } from '~/api/chatApi';
import {
  buildCitationPreview, getCitationClassName, getCitationSourceLabel,
  getLegacyCitationPreview, isRagCitation, normalizeCitationType,
  type CitationDetailLoader, type CitationDisplayData,
} from './citationUtils';
import { CitationPreviewCard } from './MarkdownCitationPreview';

interface CitationProps {
  data: Partial<CitationDisplayData>;
  children: React.ReactNode;
  initialDetail?: ChatCitation | null;
  /** Pre-resolved on load: the batch /citations/resolve omitted this citation,
      i.e. the viewer has no permission. Renders "no permission" + un-clickable
      from the start, without waiting for a per-marker 404. */
  initialNotPermitted?: boolean;
  webContent?: unknown;
  loadCitationDetail: CitationDetailLoader;
  popoverKey: string;
  activePopoverKey: string | null;
  onActivePopoverKeyChange: (key: string | null) => void;
  onClosePopover: (key: string) => void;
  onOpenDocumentPreview: (detail: ChatCitation, itemId?: string, locateChunk?: boolean) => void;
  /** Hover-capable input opens the card on hover and the document on click. */
  citationPreviewUsesHover: boolean;
}

export function Citation({
  data: rawData,
  children,
  initialDetail,
  initialNotPermitted,
  webContent,
  loadCitationDetail,
  popoverKey,
  activePopoverKey,
  onActivePopoverKeyChange,
  onClosePopover,
  onOpenDocumentPreview,
  citationPreviewUsesHover,
}: CitationProps) {
  const { t } = useTranslation();
  const data = rawData ?? ({} as Partial<CitationDisplayData>);
  const hasData = !!rawData;

  const isOpen = activePopoverKey === popoverKey;
  const [detail, setDetail] = useState<ChatCitation | null>(initialDetail ?? null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(false);
  // Backend 404 → viewer lacks permission for this source. Renders "no permission"
  // and makes the marker un-clickable (product decision). Seeded from the batch
  // pre-resolve (initialNotPermitted) so the hint shows up-front; the per-marker
  // 404 path still sets it for citations the batch didn't cover.
  const [notPermitted, setNotPermitted] = useState(!!initialNotPermitted);
  const closeTimerRef = useRef<number | null>(null);
  const citationClassName = getCitationClassName(data.type);
  const legacyPreview = data.ref?.startsWith('citation:')
    ? getLegacyCitationPreview(webContent, data.label)
    : null;
  const preview = legacyPreview ?? buildCitationPreview(detail, data);

  const fetchDetail = async () => {
    if (detail || notPermitted || legacyPreview || !data.citationId || data.citationId.startsWith('citation:')) {
      return detail;
    }

    setIsLoading(true);
    setError(false);
    try {
      const nextDetail = await loadCitationDetail(data.citationId);
      setDetail(nextDetail);
      return nextDetail;
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'citationForbidden' in err && err.citationForbidden) {
        setNotPermitted(true);
      } else {
        console.error('Failed to load citation detail:', err);
        setError(true);
      }
      return null;
    } finally {
      setIsLoading(false);
    }
  };

  const openWebCitation = (url?: string, targetWindow?: Window | null) => {
    if (!url) {
      targetWindow?.close();
      return;
    }
    if (targetWindow) {
      targetWindow.opener = null;
      targetWindow.location.href = url;
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    onActivePopoverKeyChange(nextOpen ? popoverKey : null);
    if (nextOpen) {
      void fetchDetail();
    }
  };

  const scheduleClose = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      onClosePopover(popoverKey);
    }, 120);
  };

  const handleCitationClick = async (
    event?: React.MouseEvent,
    options?: { forceDocument?: boolean },
  ) => {
    event?.preventDefault();
    event?.stopPropagation();

    // No permission for this source — keep the marker inert: only toggle the hover
    // card (so the "no permission" hint can show) and never open the viewer/link.
    if (notPermitted) {
      handleOpenChange(!isOpen);
      return;
    }

    const isWebCitation = normalizeCitationType(preview?.type || data.type) === 'web';
    if (isWebCitation && preview?.link) {
      openWebCitation(preview.link);
      return;
    }

    // H5 / coarse primary input: tap the badge toggles the floating preview card; opening the full viewer is only via the card (forceDocument).
    if (!citationPreviewUsesHover && !options?.forceDocument) {
      if (closeTimerRef.current) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      handleOpenChange(!isOpen);
      return;
    }

    const pendingWebWindow = isWebCitation ? window.open('about:blank', '_blank') : null;
    const nextDetail = detail ?? await fetchDetail();
    const nextPreview = legacyPreview ?? buildCitationPreview(nextDetail, data);
    if (normalizeCitationType(nextPreview?.type || nextDetail?.type || data.type) === 'web') {
      openWebCitation(nextPreview?.link, pendingWebWindow);
      return;
    }
    pendingWebWindow?.close();

    if (!nextDetail || !isRagCitation(nextDetail, data.type)) {
      return;
    }

    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    // Clicking the hover card itself (forceDocument) should keep the popover
    // visible — only dismiss it when the citation marker is what was clicked.
    // Mouse-leave still closes it via scheduleClose.
    if (!options?.forceDocument) {
      onActivePopoverKeyChange(null);
    }
    onOpenDocumentPreview(nextDetail, data.itemId, true);
  };

  useEffect(() => {
    if (initialDetail) {
      setDetail(initialDetail);
    }
  }, [initialDetail]);

  // The batch pre-resolve resolves AFTER mount, so initialNotPermitted flips from
  // false → true asynchronously; reflect it (never flip back to clickable).
  useEffect(() => {
    if (initialNotPermitted) {
      setNotPermitted(true);
    }
  }, [initialNotPermitted]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  if (!hasData) {
    return null;
  }

  return (
    <Popover.Root open={isOpen} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-citation-trigger="true"
          data-citation-ref={data.ref}
          data-citation-id={data.citationId}
          data-citation-item-id={data.itemId}
          data-citation-type={data.type}
          data-citation-group-key={data.groupKey}
          data-citation-chunk-id={data.chunkId}
          aria-label={t('chatCitation.referenceLabel', { source: getCitationSourceLabel(data.type), label: data.label ?? '' })}
          onClick={handleCitationClick}
          onMouseEnter={() => {
            if (!citationPreviewUsesHover) return;
            handleOpenChange(true);
          }}
          onMouseLeave={() => {
            if (!citationPreviewUsesHover) return;
            scheduleClose();
          }}
          className={`ml-2 inline-flex h-[18px] min-h-[18px] min-w-[18px] ${notPermitted ? 'cursor-default' : 'cursor-pointer'} select-none items-center justify-center rounded-full px-1 text-[12px] font-medium leading-none outline-none ring-blue-600/25 focus-visible:ring-2 ${citationClassName}`}
        >
          <span className="flex items-center justify-center">{children}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={8}
          avoidCollisions
          collisionPadding={16}
          // Mark as a citation popover surface so the document-preview /
          // references-panel outside-click handlers treat clicks here as
          // "inside" — clicking the hover card must NOT collapse the preview
          // (same as clicking the citation marker itself).
          data-citation-popover-surface
          data-citation-trigger="true"
          onMouseEnter={() => {
            if (!citationPreviewUsesHover) return;
            handleOpenChange(true);
          }}
          onMouseLeave={() => {
            if (!citationPreviewUsesHover) return;
            scheduleClose();
          }}
          className="z-50 outline-none"
        >
          <CitationPreviewCard
            preview={preview}
            detail={detail}
            isLoading={isLoading}
            error={error}
            notPermitted={notPermitted}
            onCardClick={() => void handleCitationClick(undefined, { forceDocument: true })}
            onOpenDocumentPreview={() => void handleCitationClick(undefined, { forceDocument: true })}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
