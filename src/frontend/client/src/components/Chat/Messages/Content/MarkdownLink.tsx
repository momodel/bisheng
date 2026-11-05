import React, { useEffect, useMemo } from 'react';
import { useToastContext } from '~/Providers';
import { NotificationSeverity } from '~/common';
import { useFileDownload } from '~/hooks/queries/data-provider';
import useLocalize from '~/hooks/useLocalize';
import { isDeliverableLinkHref } from '~/components/Linsight/Artifacts/artifactUtils';

export interface AnchorProps {
  href: string;
  children: React.ReactNode;
}

interface MarkdownLinkProps extends AnchorProps {
  userId: string;
}

export function MarkdownLink({ href, children, userId }: MarkdownLinkProps) {
  const { showToast } = useToastContext();
  const localize = useLocalize();

  const {
    file_id = '',
    filename = '',
    filepath,
  } = useMemo(() => {
    const pattern = new RegExp(`(?:files|outputs)/${userId}/([^\\s]+)`);
    const match = href.match(pattern);
    if (match && match[0]) {
      const path = match[0];
      const parts = path.split('/');
      const name = parts.pop();
      const file_id = parts.pop();
      return { file_id, filename: name, filepath: path };
    }
    return { file_id: '', filename: '', filepath: '' };
  }, [userId, href]);

  const { refetch: downloadFile } = useFileDownload(userId, file_id);
  const props: React.AnchorHTMLAttributes<HTMLAnchorElement> = {
    target: '_blank',
    rel: 'noopener noreferrer',
  };

  // In-page anchor (e.g. a generated table-of-contents `#heading`, or a gfm
  // footnote ref). Opening a new tab would leave the current markdown panel; instead
  // scroll the matching element into view within the current markdown panel.
  if (href?.startsWith('#')) {
    const handleAnchorClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      const raw = href.slice(1);
      // href may arrive percent-encoded or as raw CJK; tolerate malformed `%`.
      let id = raw;
      try {
        id = decodeURIComponent(raw);
      } catch {
        id = raw;
      }
      if (!id) {
        return;
      }
      const scope = event.currentTarget.closest('.bs-mkdown') ?? document;
      const target =
        (scope.querySelector(`[id="${CSS.escape(id)}"]`) as HTMLElement | null) ??
        document.getElementById(id);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    return (
      <a href={href} onClick={handleAnchorClick}>
        {children}
      </a>
    );
  }

  if (!file_id || !filename) {
    return (
      <a href={href} {...props}>
        {children}
      </a>
    );
  }

  const handleDownload = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    try {
      const stream = await downloadFile();
      if (stream.data == null || stream.data === '') {
        console.error('Error downloading file: No data found');
        showToast({
          severity: NotificationSeverity.ERROR,
          message: localize('com_ui_download_error'),
        });
        return;
      }
      const link = document.createElement('a');
      link.href = stream.data;
      link.setAttribute('download', filename);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(stream.data);
    } catch (error) {
      console.error('Error downloading file:', error);
    }
  };

  props.onClick = handleDownload;
  props.target = '_blank';

  return (
    <a
      href={filepath.startsWith('files/') ? `/api/${filepath}` : `/api/files/${filepath}`}
      {...props}
    >
      {children}
    </a>
  );
}

export type ArtifactLinkResolver = (href: string) => unknown | undefined;

interface ArtifactLinkAnchorProps extends AnchorProps {
  resolveArtifactLink: ArtifactLinkResolver;
  onArtifactPreview: (file: unknown) => void;
  fallback: React.ElementType<AnchorProps>;
}

/** Linsight deliverable preview: map markdown file links to workspace artifacts. */
export function ArtifactLinkAnchor({
  href,
  children,
  resolveArtifactLink,
  onArtifactPreview,
  fallback,
}: ArtifactLinkAnchorProps) {
  const localize = useLocalize();
  const matched = useMemo(() => resolveArtifactLink(href), [href, resolveArtifactLink]);
  const isPhantom = !matched && typeof href === 'string' && isDeliverableLinkHref(href);
  // Once per link rather than per render (the component is memo'd but still
  // re-renders with its parent): support needs to tell "the model claimed a file
  // it never wrote" from "our resolver failed to match a real one".
  useEffect(() => {
    if (isPhantom) {
      console.warn('[Linsight] deliverable link matches no artifact of this run:', href);
    }
  }, [isPhantom, href]);

  if (matched) {
    return (
      <button
        type="button"
        className="text-blue-600 underline transition-colors hover:text-blue-700"
        onClick={() => onArtifactPreview(matched)}
      >
        {children}
      </button>
    );
  }
  // The model named a deliverable this run never produced. Don't navigate (the
  // relative output/ path is not a route), and don't keep it blue either — a blue
  // span that does nothing reads as a broken app rather than as a model that
  // overstated itself. Muted + an explicit badge, the same treatment an
  // unresolvable image ref gets below.
  if (isPhantom) {
    return (
      <span className="text-text-4" title={localize('com_linsight_deliverable_not_generated_hint')}>
        {children}
        <span className="ml-1 text-caption">{localize('com_linsight_deliverable_not_generated')}</span>
      </span>
    );
  }
  return React.createElement(fallback, { href, children });
}
