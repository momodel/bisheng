import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useFileDownload } from '~/hooks/queries/data-provider';
import { MarkdownLink } from './MarkdownLink';

jest.mock('~/Providers', () => ({ useToastContext: () => ({ showToast: jest.fn() }) }));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('~/hooks/queries/data-provider', () => ({ useFileDownload: jest.fn() }));
jest.mock('~/components/Linsight/Artifacts/artifactUtils', () => ({ isDeliverableLinkHref: () => false }));

const mockDownloadFile = jest.fn();

beforeEach(() => {
  mockDownloadFile.mockReset();
  jest.mocked(useFileDownload).mockReturnValue({ refetch: mockDownloadFile } as unknown as ReturnType<typeof useFileDownload>);
});

it.each([
  '/mo-agent/workspace/bisheng/knowledge/videos/workflow-generated/task/video.mp4',
  '/mo-agent/workspace/bisheng/knowledge/videos/workflow-generated/task/video.mp4?X-Amz-Signature=test%2Fvalue',
  'https://example.com/video.mp4',
])('opens %s in a fresh tab without changing its address', (href) => {
  render(<MarkdownLink href={href} userId="1">Video</MarkdownLink>);
  const link = screen.getByRole('link', { name: 'Video' });
  expect(link).toHaveAttribute('href', href);
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect(mockDownloadFile).not.toHaveBeenCalled();
});

it('keeps heading links within the current markdown panel', () => {
  const scrollIntoView = jest.fn();
  const originalCss = window.CSS;
  Object.defineProperty(window, 'CSS', { configurable: true, value: { escape: (value: string) => value } });
  try {
    render(
      <div className="bs-mkdown">
        <h2 id="heading">Heading</h2>
        <MarkdownLink href="#heading" userId="1">Contents</MarkdownLink>
      </div>,
    );
    screen.getByRole('heading').scrollIntoView = scrollIntoView;
    const link = screen.getByRole('link', { name: 'Contents' });
    expect(link).not.toHaveAttribute('target');
    expect(fireEvent.click(link)).toBe(false);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(mockDownloadFile).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(window, 'CSS', { configurable: true, value: originalCss });
  }
});

it('preserves the authenticated file-download behavior', async () => {
  mockDownloadFile.mockResolvedValue({ data: 'blob:http://localhost/download' });
  const anchorClick = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const originalRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = jest.fn();
  try {
    render(<MarkdownLink href="files/1/file-id/report.pdf" userId="1">Report</MarkdownLink>);
    expect(fireEvent.click(screen.getByRole('link', { name: 'Report' }))).toBe(false);
    await waitFor(() => expect(anchorClick).toHaveBeenCalledTimes(1));
    expect(useFileDownload).toHaveBeenCalledWith('1', 'file-id');
    expect(mockDownloadFile).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/download');
  } finally {
    anchorClick.mockRestore();
    URL.revokeObjectURL = originalRevoke;
  }
});
