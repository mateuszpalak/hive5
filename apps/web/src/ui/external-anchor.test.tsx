import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ExternalAnchor } from './ExternalAnchor';

afterEach(cleanup);

describe('ExternalAnchor', () => {
  it('opens a web address in a new tab and shows where it leads', () => {
    render(<ExternalAnchor href="https://example.com/pull/1">PR #1</ExternalAnchor>);
    const link = screen.getByRole('link', { name: 'PR #1' });
    expect(link.getAttribute('href')).toBe('https://example.com/pull/1');
    expect(link.getAttribute('title')).toBe('https://example.com/pull/1');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it.each(['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'hive5://join?server=x', '//example.com', ''])('shows %j as plain text', (href) => {
    const { container } = render(<ExternalAnchor href={href}>report</ExternalAnchor>);
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toBe('report');
  });
});
