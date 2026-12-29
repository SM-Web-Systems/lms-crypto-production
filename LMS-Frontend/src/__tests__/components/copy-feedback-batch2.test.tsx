/**
 * Web UX batch 2 (WL-84): a failed copy says so instead of failing silently.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import SocialShare from '../../components/SocialShare';

describe('copy feedback', () => {
  it('SocialShare announces a failed copy', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    render(<SocialShare url="https://example.test/verify/x" title="T" compact />);
    fireEvent.click(screen.getByLabelText('Copy link'));
    expect(await screen.findByText("Couldn't copy the link.")).toBeTruthy();
  });

  it('SocialShare announces a successful copy', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    render(<SocialShare url="https://example.test/verify/x" title="T" compact />);
    fireEvent.click(screen.getByLabelText('Copy link'));
    expect(await screen.findByText('Copied!')).toBeTruthy();
  });
});
