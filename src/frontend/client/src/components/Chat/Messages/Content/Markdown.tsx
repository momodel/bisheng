import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { MarkdownCode } from './MarkdownCode';
export { MarkdownCode as code, MarkdownCodeNoExecution as codeNoExecution } from './MarkdownCode';
const code = memo(MarkdownCode);
import { MarkdownLink, ArtifactLinkAnchor, type AnchorProps, type ArtifactLinkResolver } from './MarkdownLink';
import { Citation } from './MarkdownCitation';
import { useRecoilValue } from 'recoil';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import rehypeSlug from 'rehype-slug';
import remarkDirective from 'remark-directive';
import remarkGfm from 'remark-gfm';
import { rehypeBr } from '~/utils/rehypeBr';
import remarkMath from 'remark-math';
import supersub from 'remark-supersub';
import type { Pluggable } from 'unified';
import {
  ArtifactProvider,
  CodeBlockProvider,
} from '~/Providers';
import { Artifact, artifactPlugin } from '~/components/Artifacts/Artifact';
import { remarkCitationPlugin } from '~/components/Artifacts/remarkCitationPlugin';
import useMediaQuery from '~/hooks/useMediaQuery';
import usePrefersMobileLayout from '~/hooks/usePrefersMobileLayout';
import store from '~/store';
import { langSubset, preprocessLaTeX } from '~/utils';
import { getCitationDetail, resolveCitationDetails, type ChatCitation } from '~/api/chatApi';
import {
  createCitationDetailMap,
  getCitationDocumentUrl,
  isRagCitation,
  transformPrivateCitations,
  type CitationDetailLoader,
  type CitationDisplayData,
} from './citationUtils';
import type { CitationReferencesDesktopPayload } from './CitationReferencesDrawer';
import CitationDocumentPreviewDrawer, { type CitationDocumentPreviewState } from './CitationDocumentPreviewDrawer';

export const a: React.ElementType = memo(({ href, children }: AnchorProps) => {
  const user = useRecoilValue(store.user);
  return <MarkdownLink href={href} userId={user?.id ?? ''}>{children}</MarkdownLink>;
});

interface ParagraphProps {
  children: React.ReactNode;
};

export const p: React.ElementType = memo(({ children }: ParagraphProps) => {
  return <p className="mb-2 whitespace-pre-wrap">{children}</p>;
});

const cursor = ' ';

interface ContentProps {
  content: string;
  showCursor?: boolean;
  isLatestMessage: boolean;
  citations?: ChatCitation[] | null;
  messageId?: string;
  onOpenCitationPanel?: (payload: CitationReferencesDesktopPayload) => void;
};

// Absolute / already-loadable image src (http(s), protocol-relative, data:/blob:,
// root-relative). Anything else is a bare relative ref that must be resolved.
const ABSOLUTE_IMAGE_SRC_RE = /^(https?:)?\/\/|^(data|blob):|^\//i;

/**
 * Image renderer for markdown deliverables whose figures are authored as relative
 * refs (`![alt](charts/x.png)`). The client pipeline resolves relative refs via an
 * injected async `resolveImageSrc` (workspace file-list → presigned URL); absolute
 * srcs render straight through. Used ONLY when `resolveImageSrc` is provided (the
 * Linsight artifact preview); chat bubbles pass no resolver and keep the default
 * react-markdown <img>, so their behaviour is unchanged.
 */
function MarkdownImage({
  src,
  alt,
  title,
  resolveImageSrc,
}: {
  src?: string;
  alt?: string;
  title?: string;
  resolveImageSrc: (src: string) => Promise<string | null>;
}) {
  const isAbsolute = !!src && ABSOLUTE_IMAGE_SRC_RE.test(src);
  const [resolved, setResolved] = useState<string | null>(isAbsolute ? (src as string) : null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!src) {
      setResolved(null);
      setFailed(true);
      return undefined;
    }
    if (isAbsolute) {
      setResolved(src);
      setFailed(false);
      return undefined;
    }
    let cancelled = false;
    setResolved(null);
    setFailed(false);
    resolveImageSrc(src)
      .then((url) => {
        if (cancelled) return;
        if (url) setResolved(url);
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [src, isAbsolute, resolveImageSrc]);

  if (failed) {
    // Unresolvable relative ref → show the caption text instead of a broken icon.
    return <span className="text-xs text-gray-400">{alt || src}</span>;
  }
  if (!resolved) {
    // Resolving → small pulse placeholder to avoid a layout jump.
    return (
      <span
        className="my-1 inline-block h-4 w-28 animate-pulse rounded bg-gray-100 align-middle"
        aria-hidden
      />
    );
  }
  return <img src={resolved} alt={alt} title={title} className="max-w-full rounded" loading="lazy" />;
}

const Markdown = memo(({
  content = '',
  showCursor,
  isLatestMessage,
  webContent,
  citations,
  messageId,
  onOpenCitationPanel,
  resolveImageSrc,
  resolveArtifactLink,
  onArtifactPreview,
}: ContentProps & {
  webContent?: Record<number, unknown> | false;
  /**
   * Optional async resolver for relative image refs inside the markdown. When
   * provided, a custom <img> renderer resolves `![](charts/x.png)` to a real URL
   * (Linsight artifact preview); when absent, images fall back to react-markdown's
   * default <img> (chat bubbles — unchanged).
   */
  resolveImageSrc?: (src: string) => Promise<string | null>;
  /** Map markdown file links (e.g. output/report.md) to a workspace artifact. */
  resolveArtifactLink?: ArtifactLinkResolver;
  /** Open the matched artifact in the Linsight preview panel. */
  onArtifactPreview?: (file: unknown) => void;
}) => {
  const LaTeXParsing = useRecoilValue<boolean>(store.LaTeXParsing);
  const isMobileLayout = usePrefersMobileLayout();
  /**
   * Use hover previews for fine pointers and tap-to-toggle for touch input.
   * Input capability, rather than viewport width, determines this interaction.
   */
  const citationPreviewUsesHover = useMediaQuery(
    '(hover: hover) and (pointer: fine)',
  );
  const isInitializing = content === '';
  const [documentPreview, setDocumentPreview] = useState<CitationDocumentPreviewState | null>(null);
  const [activeCitationPopoverKey, setActiveCitationPopoverKey] = useState<string | null>(null);
  const handleCloseCitationPopover = useCallback((popoverKey: string) => {
    setActiveCitationPopoverKey((currentKey) => currentKey === popoverKey ? null : currentKey);
  }, []);

  function filterMermaidBlocks(input: string) {
    const closedMermaidPattern = /```mermaid[\s\S]*?```/g;
    const openMermaidPattern = /```mermaid[\s\S]*$/g;

    // Hide unfinished Mermaid blocks until streaming closes them.
    if (!closedMermaidPattern.test(input)) {
      input = input.replace(openMermaidPattern, "");
    }

    return input;
  }

  const { currentContent, citationMap } = useMemo(() => {
    if (isInitializing) {
      return { currentContent: '', citationMap: {} as Record<string, CitationDisplayData> };
    }
    const message = LaTeXParsing ? preprocessLaTeX(content) : content;
    const normalizedContent = filterMermaidBlocks(message)
      .replace(/(?<![\n\|])\n(?!\n)/g, '\n\n') // Preserve single line breaks in rendered messages.
    const { transformedContent, citationMap } = transformPrivateCitations(normalizedContent);

    return {
      currentContent: transformedContent,
      citationMap,
    };
  }, [content, LaTeXParsing, isInitializing]);

  const rehypePlugins = useMemo(
    () => [
      // Add stable `id`s to headings so generated table-of-contents `#anchor`
      // links have a target to scroll to (github-slugger convention matches the
      // anchors LLMs emit).
      rehypeSlug,
      // Turn literal <br> into real line breaks (e.g. inside table cells).
      rehypeBr,
      [rehypeKatex, { output: 'mathml' }],
      [
        rehypeHighlight,
        {
          detect: true,
          ignoreMissing: true,
          subset: langSubset,
        },
      ],
    ],
    [],
  );

  const remarkPlugins: Pluggable[] = useMemo(
    () => [
      supersub,
      remarkGfm,
      remarkDirective,
      artifactPlugin,
      [remarkMath, { singleDollarTextMath: true }],
      remarkCitationPlugin
    ],
    [],
  );

  const initialCitationDetailMap = useMemo(() => createCitationDetailMap(citations), [citations]);
  const [citationDetailMap, setCitationDetailMap] = useState<Record<string, ChatCitation>>(() => initialCitationDetailMap);
  // Citations the batch /citations/resolve was asked for but did NOT return =
  // the viewer has no permission (the endpoint omits forbidden ones). Markers in
  // this set render "no permission" + un-clickable from the start.
  const [forbiddenCitationIds, setForbiddenCitationIds] = useState<Set<string>>(() => new Set());
  const citationDetailCacheRef = useRef<Record<string, ChatCitation>>({});
  const citationRequestCacheRef = useRef<Record<string, Promise<ChatCitation | null>>>({});
  const citationBatchRequestKeyRef = useRef<string>('');

  const shouldResolveCitationDetail = useCallback((citationId?: string, detail?: ChatCitation | null) => {
    if (!citationId || citationId.startsWith('citation:')) {
      return false;
    }
    if (!detail) {
      return true;
    }
    return isRagCitation(detail) && !getCitationDocumentUrl(detail);
  }, []);

  useEffect(() => {
    Object.entries(initialCitationDetailMap).forEach(([citationId, detail]) => {
      citationDetailCacheRef.current[citationId] = detail;
    });
    setCitationDetailMap((current) => ({
      ...current,
      ...initialCitationDetailMap,
    }));
  }, [initialCitationDetailMap]);

  useEffect(() => {
    const citationIdsFromContent = Object.values(citationMap).map((item) => item.citationId);
    const citationIdsFromDetails = (citations ?? []).map((item) => item?.citationId);
    const citationIds = Array.from(new Set(
      [...citationIdsFromContent, ...citationIdsFromDetails]
        .filter((citationId): citationId is string => !!citationId)
        .filter((citationId) => shouldResolveCitationDetail(citationId, citationDetailCacheRef.current[citationId])),
    ));

    if (!citationIds.length) {
      return;
    }

    const requestKey = citationIds.sort().join('|');
    if (citationBatchRequestKeyRef.current === requestKey) {
      return;
    }
    citationBatchRequestKeyRef.current = requestKey;

    void resolveCitationDetails(citationIds)
      .then((items) => {
        const nextMap: Record<string, ChatCitation> = {};
        items.forEach((detail) => {
          if (detail?.citationId) {
            citationDetailCacheRef.current[detail.citationId] = detail;
            nextMap[detail.citationId] = detail;
          }
        });
        if (Object.keys(nextMap).length) {
          setCitationDetailMap((current) => ({
            ...current,
            ...nextMap,
          }));
        }
        // Requested but unresolved = the backend omitted them (no permission).
        const forbidden = citationIds.filter((id) => !citationDetailCacheRef.current[id]);
        if (forbidden.length) {
          setForbiddenCitationIds((prev) => {
            const next = new Set(prev);
            forbidden.forEach((id) => next.add(id));
            return next;
          });
        }
      })
      .catch((error) => {
        console.error('Failed to resolve citation details:', error);
        citationBatchRequestKeyRef.current = '';
      });
  }, [citationMap, citations, shouldResolveCitationDetail]);

  const loadCitationDetail = useCallback<CitationDetailLoader>(async (citationId) => {
    const cachedDetail = citationDetailCacheRef.current[citationId];
    if (cachedDetail && !shouldResolveCitationDetail(citationId, cachedDetail)) {
      return cachedDetail;
    }

    const pendingRequest = citationRequestCacheRef.current[citationId];
    if (pendingRequest) {
      return pendingRequest;
    }

    const request = getCitationDetail(citationId)
      .then((detail) => {
        if (detail?.citationId) {
          citationDetailCacheRef.current[detail.citationId] = detail;
        }
        citationDetailCacheRef.current[citationId] = detail;
        return detail;
      })
      .finally(() => {
        delete citationRequestCacheRef.current[citationId];
      });

    citationRequestCacheRef.current[citationId] = request;
    return request;
  }, [shouldResolveCitationDetail]);

  const handleOpenDocumentPreview = useCallback((detail: ChatCitation, itemId?: string, locateChunk = true) => {
    const nextPreview = {
      detail,
      itemId,
      locateChunk,
    };

    if (!isMobileLayout && onOpenCitationPanel) {
      onOpenCitationPanel({
        messageId,
        content,
        webContent,
        citations,
        referenceItems: [],
        initialDocumentPreview: nextPreview,
      });
      return;
    }

    setDocumentPreview({
      detail,
      itemId,
      locateChunk,
    });
  }, [citations, content, isMobileLayout, messageId, onOpenCitationPanel, webContent]);

  useEffect(() => {
    if (!documentPreview || isMobileLayout || !onOpenCitationPanel) {
      return;
    }

    onOpenCitationPanel({
      messageId,
      content,
      webContent,
      citations,
      referenceItems: [],
      initialDocumentPreview: documentPreview,
    });
    setDocumentPreview(null);
  }, [citations, content, documentPreview, isMobileLayout, messageId, onOpenCitationPanel, webContent]);

  // Cursor
  if (isInitializing) {
    return (
      <div className="absolute top-10">
        <p className="relative">
          <span className={isLatestMessage ? 'result-thinking' : ''} />
        </p>
      </div>
    );
  }

  // The same chunk ref is reused across markers, and matchIndex is only unique
  // within a single text node — so two markers can collide on the same
  // popoverKey. A render-scoped sequence guarantees a globally-unique key per
  // marker (the single activeCitationPopoverKey can then track each one).
  let citationKeySeq = 0;

  return (
    <ArtifactProvider>
      <CodeBlockProvider>
        <ReactMarkdown
          /** @ts-ignore */
          remarkPlugins={remarkPlugins}
          /* @ts-ignore */
          rehypePlugins={rehypePlugins}
          components={
            {
              code,
              a: resolveArtifactLink && onArtifactPreview
                ? ({ href, children }: AnchorProps) => (
                    <ArtifactLinkAnchor
                      href={href}
                      fallback={a}
                      resolveArtifactLink={resolveArtifactLink}
                      onArtifactPreview={onArtifactPreview}
                    >
                      {children}
                    </ArtifactLinkAnchor>
                  )
                : a,
              p,
              artifact: Artifact,
              // Resolve relative image refs (Linsight deliverable preview) only when
              // a resolver is injected; chat bubbles keep the default <img>.
              ...(resolveImageSrc
                ? {
                    img: ({ src, alt, title }: { src?: string; alt?: string; title?: string }) => (
                      <MarkdownImage src={src} alt={alt} title={title} resolveImageSrc={resolveImageSrc} />
                    ),
                  }
                : {}),
              citation: ({ children }: { children: React.ReactNode }) => {
                if (typeof children === 'string') {
                  const citationPattern = /\[citation:(\d+)\]|\[citationref:([^\]]+)\]/g;
                  const nodes: React.ReactNode[] = [];
                  let lastIndex = 0;

                  for (const match of children.matchAll(citationPattern)) {
                    const matchText = match[0];
                    const matchIndex = match.index ?? 0;
                    const citationKeyId = citationKeySeq++;

                    if (matchIndex > lastIndex) {
                      nodes.push(children.slice(lastIndex, matchIndex));
                    }

                    const legacyIndexValue = match[1];
                    const privateRef = match[2];

                    if (legacyIndexValue) {
                      const legacyIndex = Number(legacyIndexValue);
                      if (webContent && webContent[legacyIndex - 1]) {
                        nodes.push(
                          <Citation
                            key={`legacy-${legacyIndexValue}-${matchIndex}-${citationKeyId}`}
                            webContent={webContent}
                            loadCitationDetail={loadCitationDetail}
                            popoverKey={`legacy-${legacyIndexValue}-${matchIndex}-${citationKeyId}`}
                            activePopoverKey={activeCitationPopoverKey}
                            onActivePopoverKeyChange={setActiveCitationPopoverKey}
                            onClosePopover={handleCloseCitationPopover}
                            onOpenDocumentPreview={handleOpenDocumentPreview}
                            citationPreviewUsesHover={citationPreviewUsesHover}
                            data={{
                              label: legacyIndex,
                              ref: `citation:${legacyIndexValue}`,
                              type: 'web',
                              groupKey: legacyIndexValue,
                              chunkId: legacyIndexValue,
                              citationId: `citation:${legacyIndexValue}`,
                              itemId: legacyIndexValue,
                            }}
                          >
                            {legacyIndexValue}
                          </Citation>
                        );
                      } else {
                        const citationDetail = citations?.[legacyIndex - 1] ?? null;
                        const citationData = citationDetail
                          ? {
                            label: legacyIndex,
                            ref: `citation:${legacyIndexValue}`,
                            type: citationDetail.type || 'knowledgeSearch',
                            groupKey: citationDetail.citationId,
                            chunkId: String(citationDetail.itemId || citationDetail.sourcePayload?.items?.[0]?.itemId || legacyIndexValue),
                            citationId: citationDetail.citationId,
                            itemId: String(citationDetail.itemId || citationDetail.sourcePayload?.items?.[0]?.itemId || legacyIndexValue),
                          }
                          : null;
                        if (citationData) {
                          nodes.push(
                            <Citation
                              key={`rag-legacy-${citationData.ref}-${matchIndex}-${citationKeyId}`}
                              data={citationData}
                              initialDetail={citationDetailMap[citationData.citationId] ?? citationDetail}
                              initialNotPermitted={forbiddenCitationIds.has(citationData.citationId)}
                              loadCitationDetail={loadCitationDetail}
                              popoverKey={`rag-legacy-${citationData.ref}-${matchIndex}-${citationKeyId}`}
                              activePopoverKey={activeCitationPopoverKey}
                              onActivePopoverKeyChange={setActiveCitationPopoverKey}
                              onClosePopover={handleCloseCitationPopover}
                              onOpenDocumentPreview={handleOpenDocumentPreview}
                              citationPreviewUsesHover={citationPreviewUsesHover}
                            >
                              {legacyIndexValue}
                            </Citation>
                          );
                        }
                      }
                    } else if (privateRef) {
                      const citationData = citationMap[privateRef];
                      if (citationData) {
                        nodes.push(
                          <Citation
                            key={`private-${privateRef}-${matchIndex}-${citationKeyId}`}
                            data={citationData}
                            initialDetail={citationDetailMap[citationData.citationId]}
                            initialNotPermitted={forbiddenCitationIds.has(citationData.citationId)}
                            loadCitationDetail={loadCitationDetail}
                            popoverKey={`private-${privateRef}-${matchIndex}-${citationKeyId}`}
                            activePopoverKey={activeCitationPopoverKey}
                            onActivePopoverKeyChange={setActiveCitationPopoverKey}
                            onClosePopover={handleCloseCitationPopover}
                            onOpenDocumentPreview={handleOpenDocumentPreview}
                            citationPreviewUsesHover={citationPreviewUsesHover}
                          >
                            {citationData.label}
                          </Citation>
                        );
                      }
                    }

                    lastIndex = matchIndex + matchText.length;
                  }

                  if (lastIndex < children.length) {
                    nodes.push(children.slice(lastIndex));
                  }

                  return (
                    <>
                      {nodes}
                    </>
                  );
                }

                return <>{children}</>;
              }
            } as {
              [nodeType: string]: React.ElementType;
            }
          }
        >
          {isLatestMessage && (showCursor ?? false) ? currentContent + cursor : currentContent}
        </ReactMarkdown>
        <CitationDocumentPreviewDrawer
          preview={documentPreview}
          onClose={() => setDocumentPreview(null)}
        />
      </CodeBlockProvider>
    </ArtifactProvider>
  );
});

export default Markdown;
