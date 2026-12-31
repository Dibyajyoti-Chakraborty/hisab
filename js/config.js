/**
 * Hisab — Default Multi-Device Cloud Configuration (GitHub Pages Ready)
 *
 * HOW TO ENABLE AUTOMATIC LIVE SYNC FOR ALL FRIENDS ON GITHUB PAGES:
 * 1. Create a free project at https://supabase.com
 * 2. Run `supabase-schema.sql` once in the Supabase SQL Editor.
 * 3. Paste your Project URL and `anon` public key below before pushing to GitHub.
 *
 * Once set here, anyone who opens your GitHub Pages URL on any phone is
 * automatically connected — no manual key pasting required!
 * (Users can also still connect or override this via "Cloud Sync" in the UI,
 * or share a one-tap `#sync=...` invite link.)
 */

export const DEFAULT_CLOUD_CONFIG = {
  // Example: 'https://abcdefghijklm.supabase.co'
  supabaseUrl: '',

  // Example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...'
  supabaseAnonKey: '',

  // How often (in milliseconds) open tabs check for friends' updates while visible
  pollIntervalMs: 5000
};
