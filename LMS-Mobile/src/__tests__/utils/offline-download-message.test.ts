jest.mock('expo-crypto', () => ({digestStringAsync: jest.fn(), CryptoDigestAlgorithm: {SHA256: 'SHA-256'}}));
jest.mock('expo-file-system/legacy', () => ({}));
import {downloadRefusedMessage} from '@/services/offlineMedia';
import {questionCount} from '@/utils/format';

describe('downloadRefusedMessage', () => {
  it('says the host refused, not to try Wi-Fi, when the site blocks app downloads', () => {
    for (const status of [401, 403]) {
      const message = downloadRefusedMessage('Intro audio', status);
      expect(message).toContain('does not allow app downloads');
      expect(message).not.toMatch(/wi-?fi/i);
    }
  });
  it('names a missing file and a busy host', () => {
    expect(downloadRefusedMessage('Clip', 404)).toContain('no longer at its link');
    expect(downloadRefusedMessage('Clip', 503)).toContain('busy or unavailable (error 503)');
    expect(downloadRefusedMessage('Clip', 429)).toContain('busy or unavailable');
    expect(downloadRefusedMessage('Clip', 418)).toContain('(error 418)');
  });
});

describe('questionCount', () => {
  it('uses the singular for one question', () => {
    expect(questionCount(1)).toBe('1 question');
    expect(questionCount(0)).toBe('0 questions');
    expect(questionCount(2)).toBe('2 questions');
  });
});
