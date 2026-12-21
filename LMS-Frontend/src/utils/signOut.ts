/**
 * Sign out of the LMS on this browser and load the sign-in page fresh.
 *
 * Sign-out is local only: the API revokes this browser's LMS session and clears its cookie. It never
 * sends the browser to AmmaWallet, so the wallet (and the LMS on other devices) stays signed in.
 * A full page load (replace, not push) drops everything the signed-in pages held in memory, so Back
 * cannot show LMS data; main.tsx also reloads a page that the browser restores from its back/forward cache.
 */
export async function signOutToLogin(logout: () => Promise<void>): Promise<void> {
  await logout();
  window.location.replace('/login?signed_out=1');
}
