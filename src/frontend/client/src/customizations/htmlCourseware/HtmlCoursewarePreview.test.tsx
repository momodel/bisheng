import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HtmlCoursewarePreview } from './HtmlCoursewarePreview';
import { saveCoursewareSource } from './coursewareSource';
import { coursewarePreviewLink } from './coursewareUtils';

jest.mock('~/api/request', () => ({ __esModule: true, default: {} }));
jest.mock('~/Providers', () => ({ useToastContext: () => ({ showToast: jest.fn() }) }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

function renderPreview(url: string) {
  const path = coursewarePreviewLink('/custom-app/html-preview', { url, name: 'lesson.html' });
  render(<MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true }}>
    <HtmlCoursewarePreview />
  </MemoryRouter>);
  return screen.getByTitle('htmlCourseware.previewTitle');
}

afterEach(() => window.sessionStorage.clear());

it('runs same-origin courseware in isolation with storage compatibility when source is cached', () => {
  const url = `${window.location.origin}/minio/lesson.html`;
  saveCoursewareSource(window, url, '<html><body>Lesson</body></html>');

  const iframe = renderPreview(url);
  expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-popups');
  expect(iframe).toHaveAttribute('srcdoc', expect.stringContaining('__bs_probe__'));
  expect(iframe).toHaveAttribute('srcdoc', expect.stringContaining('<body>Lesson</body>'));
});

it('loads an uncached same-origin courseware URL in isolation', () => {
  const url = `${window.location.origin}/minio/lesson.html`;
  const iframe = renderPreview(url);
  expect(iframe).toHaveAttribute('src', url);
  expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-popups');
  expect(iframe).not.toHaveAttribute('srcdoc');
});

it('loads an external courseware URL with access to its own origin', () => {
  const url = 'https://cdn.example/lesson.html';
  const iframe = renderPreview(url);
  expect(iframe).toHaveAttribute('src', url);
  expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-popups allow-same-origin');
});
