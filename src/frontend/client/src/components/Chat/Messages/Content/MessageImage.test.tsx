import { act, render, screen } from '@testing-library/react';
import { getAttachmentUrl } from '~/api/chatApi';
import { MessageImage } from './MessageImage';

jest.mock('~/api/chatApi', () => ({ getAttachmentUrl: jest.fn() }));
jest.mock('./DialogImage', () => ({ __esModule: true, default: () => null }));
jest.mock('./InvalidImagePlaceholder', () => ({
  InvalidImagePlaceholder: () => <span data-testid="invalid-image" />,
}));

const mockedGetAttachmentUrl = jest.mocked(getAttachmentUrl);
const signature = '?X-Amz-Credential=user%2F20261104%2Fs3&X-Amz-Signature=abc';
const temporaryPath = `/tmp-dir/image.png${signature}`;
const permanentPath = `/bisheng/chat/1/image.png${signature}`;
const appGlobal = globalThis as typeof globalThis & { __APP_ENV__: typeof __APP_ENV__ };

describe('MessageImage storage URLs', () => {
  const originalEnv = appGlobal.__APP_ENV__;

  beforeEach(() => {
    appGlobal.__APP_ENV__ = { ...originalEnv, BASE_URL: '/mo-agent/workspace' };
    mockedGetAttachmentUrl.mockReset();
  });

  afterEach(() => {
    appGlobal.__APP_ENV__ = originalEnv;
  });

  it.each([
    [temporaryPath, `/mo-agent/workspace${temporaryPath}`],
    [permanentPath, `/mo-agent/workspace${permanentPath}`],
    [`http://minio:9000${temporaryPath}`, `/mo-agent/workspace${temporaryPath}`],
    [`/mo-agent/workspace${temporaryPath}`, `/mo-agent/workspace${temporaryPath}`],
    ['blob:http://localhost/upload', 'blob:http://localhost/upload'],
  ])('renders %s through the deployment prefix when needed', (initialUrl, expectedUrl) => {
    render(<MessageImage initialUrl={initialUrl} altText="Attachment" />);

    expect(screen.getByRole('img', { name: 'Attachment' })).toHaveAttribute('src', expectedUrl);
    expect(mockedGetAttachmentUrl).not.toHaveBeenCalled();
  });

  it('keeps the temporary preview reachable when the permanent URL is not ready', async () => {
    mockedGetAttachmentUrl.mockResolvedValue(null);
    render(<MessageImage conversationId="chat-1" fileId="file-1" initialUrl={temporaryPath} altText="Attachment" />);

    await act(async () => {});

    expect(mockedGetAttachmentUrl).toHaveBeenCalledWith('chat-1', 'file-1');
    expect(screen.getByRole('img', { name: 'Attachment' })).toHaveAttribute(
      'src', `/mo-agent/workspace${temporaryPath}`,
    );
    expect(screen.queryByTestId('invalid-image')).not.toBeInTheDocument();
  });

  it('replaces the temporary preview when the permanent URL arrives', async () => {
    let resolveUrl!: (url: string | null) => void;
    mockedGetAttachmentUrl.mockReturnValue(new Promise((resolve) => { resolveUrl = resolve; }));
    render(<MessageImage conversationId="chat-1" fileId="file-1" initialUrl={temporaryPath} altText="Attachment" />);

    expect(screen.getByRole('img', { name: 'Attachment' })).toHaveAttribute(
      'src', `/mo-agent/workspace${temporaryPath}`,
    );

    await act(async () => { resolveUrl(permanentPath); });

    expect(screen.getByRole('img', { name: 'Attachment' })).toHaveAttribute(
      'src', `/mo-agent/workspace${permanentPath}`,
    );
  });
});
