/**
 * AmmaWallet answers a prompt=login sign-in with authTime, and the LMS refuses a result without a
 * recent one. A verifyAssertion mock that returns this identity "with the password just entered".
 * The time is read when the mock is called, so tests that move the clock stay fresh.
 */
export const freshAuth = <T extends object>(identity: T) =>
  async (): Promise<T & { authTime: number }> => ({ ...identity, authTime: Math.floor(Date.now() / 1000) });
